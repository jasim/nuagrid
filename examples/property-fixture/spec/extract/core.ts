// The shared readers, used by every runnable spec: rows per level, cursor,
// selection, open editor, keyboard focus, column headers, loading and error
// bands, the last action, the custom-action log, and the click targets the
// action generators offer. They read only the DOM the grid renders.
//
// Rules every reader (here and in the other extract files) follows:
// - it never throws: a throw ends the run with exit code 1, not a violation;
//   each returns a valid "not ready" value when the grid or `document.body`
//   is missing, including on the first state, which can come before the
//   fixture's first load;
// - it is bound to a top-level `const`, so the cell has a name in traces;
// - it touches the DOM and `window` only inside its function, and its
//   page-side setup is idempotent (Bombadil may evaluate the bundle twice in
//   one document);
// - it returns digests, because every value sent back slows the run: row
//   ids in order for every row, full detail only for the cursor row, its
//   neighbours, selected rows and rows with a non-default state; checks over
//   all rows are computed here and returned as short offender lists.
//
// Cells are created in this order; `setup` must stay first.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { windowOffence } from "../lib/window.ts";
import { EXPAND_TOGGLE, FIXTURE_TESTID_PREFIX, TREE_TOGGLE } from "../lib/control-names.ts";
import { focusHoldOf, pinnedRowsOf, type PinLevel } from "../lib/pinned.ts";
import {
  SEL,
  cellsOfRow,
  clickablePoint,
  visibleCentre,
  colIdOf,
  describeFocus,
  editorInputKind,
  levelRoots,
  ownedBy,
  pathOf,
  rootOf,
  rowIdOf,
  rowsOfLevel,
} from "../lib/dom.ts";

const SPEC_KEY = "__nuagridSpec";
const MAX_MUTATIONS = 200;
const MAX_LIST = 50;

type PageSpecState = {
  epoch: string;
  /** Incremented by `setup` once per captured state. */
  tick: number;
  rowsCache: { tick: number; byRoot: Map<Element, HTMLElement[]> } | null;
  observer: MutationObserver | null;
  buffer: Array<[string, string | null, string | null]>;
  bufferDropped: number;
  /** The mutations seen between the previous capture and this one. */
  lastMutations: { count: number; records: Array<[string, string | null, string | null]> };
};

/** Page-side state shared by the extractors of one document. */
export function pageSpecState(window: Window): PageSpecState {
  const w = window as unknown as Record<string, PageSpecState | undefined>;
  let s = w[SPEC_KEY];
  if (!s) {
    s = {
      epoch: Math.random().toString(36).slice(2, 10),
      tick: 0,
      rowsCache: null,
      observer: null,
      buffer: [],
      bufferDropped: 0,
      lastMutations: { count: 0, records: [] },
    };
    w[SPEC_KEY] = s;
  }
  return s;
}

/**
 * Wraps a reader so it never throws: an error is recorded in the action log
 * (which `noActionErrors` checks) and `fallback` is returned. Used by this
 * module's readers and by `gates` (lib/09-extra.ts).
 */
export function guard<T extends JSON>(name: string, fallback: T, run: (state: State) => T): (state: State) => T {
  return (state) => {
    try {
      return run(state);
    } catch (e) {
      // Recorded, never thrown: a throw would end the run with exit 1.
      try {
        pageActionLog(state.window).errors.push("extractor " + name + ": " + String(e));
      } catch {
        // nothing left to do
      }
      return fallback;
    }
  };
}

// ---------------------------------------------------------------------------

/**
 * First in creation order. Creates the MutationObserver once per document,
 * once `document.body` exists. Its callback buffers records between states
 * (the callback has already run by capture time, so `takeRecords()` then
 * returns nothing); this
 * extractor moves the buffer to `lastMutations` for later extractors and
 * resets it.
 */
export const setup = extract(guard("setup", { ready: false, mutations: 0 }, (state) => {
  const { document, window } = state;
  const s = pageSpecState(window);
  s.tick += 1;
  if (!s.observer && document.body) {
    const MO = (window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver;
    s.observer = new MO((records) => {
      for (const r of records) {
        if (s.buffer.length >= MAX_MUTATIONS) {
          s.bufferDropped += 1;
          continue;
        }
        const target = r.target as Element;
        const part = target.nodeType === 1 ? target.getAttribute("data-grid-part") : null;
        s.buffer.push([r.type, part, r.attributeName]);
      }
    });
    s.observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  const count = s.buffer.length + s.bufferDropped;
  s.lastMutations = { count, records: s.buffer };
  s.buffer = [];
  s.bufferDropped = 0;
  return { ready: !!document.body && levelRoots(document).length > 0, mutations: count };
}));

/**
 * `rowsOfLevel(root)`, computed once per captured state and shared by the
 * extractors of that state (they run back to back, with the page paused).
 */
export function levelRows(window: Window, root: Element): HTMLElement[] {
  const s = pageSpecState(window);
  if (!s.rowsCache || s.rowsCache.tick !== s.tick) s.rowsCache = { tick: s.tick, byRoot: new Map() };
  let list = s.rowsCache.byRoot.get(root);
  if (!list) {
    list = rowsOfLevel(root);
    s.rowsCache.byRoot.set(root, list);
  }
  return list;
}

/**
 * A level's displayed order and column order, for readers that place a
 * mounted row or cell in the whole level (README, "Windowed rules").
 *
 * - `rowsWindowed`, `colsWindowed`: the page declared a window
 *   (`windowing()`, lib/window.ts).
 * - `sync`: the level's mounted rows are a window of the bridge's displayed
 *   rows (the whole list, with no row window declared). Only then are
 *   bridge indices used: while the DOM lags the bridge by a state, readers
 *   fall back to DOM indices, as before.
 * - `rowIndex(row)`: the row's index in the displayed order: its index in
 *   the bridge's displayed list when `sync`, else its DOM index among the
 *   level's mounted rows. With no row window, `sync` means the DOM is that
 *   whole list in order, so both are the document order. Under a row window
 *   the bridge's list is the one place that says where the mounted rows sit
 *   (a consistency reading, not an independent one: the DOM has no index of
 *   the unmounted rows).
 * - `colIndex(cell)`: the cell's index in the level's schema column order
 *   when the bridge reports it, else its DOM index in its row (equal with
 *   every column mounted: the DOM renders cells in schema order).
 * - `total`: the displayed row count (the bridge's, else the DOM's).
 * - `cols`: the schema column order, or null without the bridge.
 *
 * Bridge reads are shared by every reader of one state.
 */
export type LevelOrder = {
  rowsWindowed: boolean;
  colsWindowed: boolean;
  sync: boolean;
  total: number;
  cols: string[] | null;
  rowIndex(row: Element): number;
  colIndex(cell: Element): number;
};

type BridgeOrder = {
  windowed: { rows: boolean; columns: boolean };
  ids: Map<string, string[]>;
  cols: Record<string, string[]>;
  pinned: Record<string, string[]>;
};

type OrderBridge = {
  levels(): PinLevel[];
  interaction(): Parameters<typeof pinnedRowsOf>[1];
  columns?(): Record<string, string[]>;
  windowing?(): { rows: boolean; columns: boolean; pinnedRows?: Record<string, string[]> };
};

const ORDER_KEY = "__nuagridSpecOrder";

function bridgeOrder(window: Window): BridgeOrder | null {
  const w = window as unknown as Record<string, { tick: number; order: BridgeOrder | null } | undefined> & { __nuagridDebug?: OrderBridge };
  const tick = pageSpecState(window).tick;
  const cached = w[ORDER_KEY];
  if (cached && cached.tick === tick) return cached.order;
  let order: BridgeOrder | null = null;
  const bridge = w.__nuagridDebug;
  if (bridge) {
    const levels = bridge.levels();
    const declared = bridge.windowing ? bridge.windowing() : { rows: false, columns: false };
    const ids = new Map<string, string[]>();
    for (const l of levels) ids.set(l.path, (l.rows ?? []).map((r) => r.id));
    order = {
      windowed: { rows: declared.rows === true, columns: declared.columns === true },
      ids,
      cols: bridge.columns ? bridge.columns() : {},
      pinned: pinnedRowsOf(levels, bridge.interaction(), declared, focusHoldOf(window)),
    };
  }
  w[ORDER_KEY] = { tick, order };
  return order;
}

/**
 * A level's whole displayed row ids and schema column order from the bridge
 * (shared per state), and whether a row or column window is declared; null
 * without the bridge or the level.
 */
export function levelFull(window: Window, path: string): { ids: string[]; cols: string[] | null; rowsWindowed: boolean; colsWindowed: boolean } | null {
  const order = bridgeOrder(window);
  const ids = order ? order.ids.get(path) : undefined;
  if (!order || !ids) return null;
  return { ids, cols: order.cols[path] ?? null, rowsWindowed: order.windowed.rows, colsWindowed: order.windowed.columns };
}

export function levelOrder(window: Window, root: Element): LevelOrder {
  const mounted = levelRows(window, root);
  const path = pathOf(root);
  const order = bridgeOrder(window);
  const full = order ? order.ids.get(path) : undefined;
  // Schema order only for a level with a header (tabular): cards render a
  // title field first and are never column-windowed.
  const tabular = ownedBy(root, SEL.headerCell).length > 0;
  const cols = order && tabular ? order.cols[path] ?? null : null;
  const domIds = mounted.map((r) => r.getAttribute("data-row-id") ?? "");
  const sync = !!full && windowOffence(domIds, full, order!.pinned[path] ?? [], order!.windowed.rows) === null;
  const at = new Map<string, number>();
  (sync ? full! : domIds).forEach((id, i) => {
    if (!at.has(id)) at.set(id, i);
  });
  const colAt = new Map<string, number>();
  if (cols) cols.forEach((id, i) => colAt.set(id, i));
  return {
    rowsWindowed: !!order && order.windowed.rows,
    colsWindowed: !!order && order.windowed.columns,
    sync,
    total: full ? full.length : mounted.length,
    cols,
    rowIndex: (row) => at.get(row.getAttribute("data-row-id") ?? "") ?? -1,
    colIndex: (cell) => {
      const id = cell.getAttribute("data-col-id") ?? "";
      if (cols) return colAt.get(id) ?? -1;
      const row = cell.closest(SEL.row);
      return row ? cellsOfRow(row).indexOf(cell as HTMLElement) : -1;
    },
  };
}

/**
 * The client area of the test page's scroll box (`vh` and `vw` set,
 * `data-viewport="box"`), in viewport coordinates, or null when the page
 * scrolls.
 */
export function scrollBoxRect(document: Document): { left: number; top: number; right: number; bottom: number } | null {
  const box = document.querySelector('[data-testid="viewport-scroller"][data-viewport="box"]');
  if (!box) return null;
  const b = box.getBoundingClientRect();
  const left = b.left + box.clientLeft;
  const top = b.top + box.clientTop;
  return { left, top, right: left + box.clientWidth, bottom: top + box.clientHeight };
}

/** The mutations of this state, for readers in the other extract files. */
export function stateMutations(window: Window): PageSpecState["lastMutations"] {
  return pageSpecState(window).lastMutations;
}

/**
 * An id created at the first extraction in a document. It changes on every
 * new document (reload, navigation); counter properties reset when it does
 * (`sameEpoch` in formulas.ts).
 */
export const epoch = extract(guard("epoch", "", (state) => pageSpecState(state.window).epoch));

/** Read only through `actionOf` (formulas.ts): its runtime shape differs from its type. */
export const lastAction = extract((state: State) => (state.lastAction ?? null) as unknown as JSON);

/**
 * Custom-action errors since the previous state (drained), and per-name
 * counts of dispatches that found or missed their target in this document.
 */
export const actionLog = extract(guard("actionLog", { errors: [] as string[], dropped: 0, hits: {}, misses: {} }, (state) => {
  const log = pageActionLog(state.window);
  const errors = log.errors.splice(0);
  const dropped = log.droppedErrors;
  log.droppedErrors = 0;
  return { errors, dropped, hits: { ...log.hits }, misses: { ...log.misses } };
}));

// ---------------------------------------------------------------------------

type RowDetail = {
  id: string;
  index: number;
  kind: string | null;
  depth: number | null;
  expanded: boolean | null;
  setSize: number | null;
  position: number | null;
  context: boolean;
  selected: boolean;
  active: boolean;
  phantom: string | null;
  write: string | null;
};

function num(el: Element, attr: string): number | null {
  const v = el.getAttribute(attr);
  return v === null ? null : Number(v);
}

function rowDetail(row: Element, index: number): RowDetail {
  const expanded = row.getAttribute("aria-expanded");
  const write = row.querySelector('[data-cell-write]')?.getAttribute("data-cell-write") ?? null;
  return {
    id: row.getAttribute("data-row-id") ?? "",
    index,
    kind: row.getAttribute("data-row-kind"),
    depth: num(row, "data-tree-depth"),
    expanded: expanded === null ? null : expanded === "true",
    setSize: num(row, "aria-setsize"),
    position: num(row, "aria-posinset"),
    context: row.getAttribute("data-tree-context") === "true",
    selected: row.getAttribute("aria-selected") === "true",
    active: row.getAttribute("data-row-active") === "true",
    phantom: row.getAttribute("data-row-phantom-state"),
    write,
  };
}

const ROW = '[data-grid-part="row"]';
const SPECIAL_ROWS = [
  ROW + '[aria-selected="true"]',
  ROW + '[data-row-active="true"]',
  ROW + "[data-row-phantom-state]",
  ROW + '[data-tree-context="true"]',
].join(",");
const SPECIAL_CELLS = "[data-cell-write]," + SEL.cursorCell;

/**
 * Per level path: row ids in DOM order; full detail for the cursor row, its
 * neighbours, selected rows and rows in a non-default state; counts of
 * pending and rejected writes; and offenders: duplicate row ids.
 */
export const rows = extract(guard("rows", {} as Record<string, JSON>, (state) => {
  const { document, window } = state;
  // Rows in a non-default state, found with two document-wide queries
  // instead of one query per row; `centre` rows also keep their neighbours.
  const special = new Set<Element>();
  const centre = new Set<Element>();
  for (const r of Array.from(document.querySelectorAll(SPECIAL_ROWS))) {
    special.add(r);
    if (r.getAttribute("data-row-active") === "true") centre.add(r);
  }
  for (const c of Array.from(document.querySelectorAll(SPECIAL_CELLS))) {
    const r = c.closest(ROW);
    if (!r) continue;
    special.add(r);
    if (c.hasAttribute("data-cell-status")) centre.add(r);
  }
  const out: Record<string, JSON> = {};
  for (const root of levelRoots(document)) {
    const list = levelRows(window, root);
    const ids: string[] = [];
    const keep = new Set<number>();
    list.forEach((r, i) => {
      ids.push(r.getAttribute("data-row-id") ?? "");
      if (!special.has(r)) return;
      keep.add(i);
      if (centre.has(r)) {
        keep.add(i - 1);
        keep.add(i + 1);
      }
    });
    const detail = Array.from(keep)
      .filter((i) => i >= 0 && i < list.length)
      .sort((a, b) => a - b)
      .slice(0, MAX_LIST)
      .map((i) => rowDetail(list[i], i));
    const seen = new Set<string>();
    const duplicates: string[] = [];
    for (const id of ids) {
      if (seen.has(id) && duplicates.length < MAX_LIST) duplicates.push(id);
      seen.add(id);
    }
    let pendingWrites = 0;
    let rejectedWrites = 0;
    for (const c of Array.from(root.querySelectorAll("[data-cell-write]"))) {
      if (rootOf(c) !== root) continue;
      const w = c.getAttribute("data-cell-write");
      if (w === "pending") pendingWrites += 1;
      else if (w === "rejected") rejectedWrites += 1;
    }
    // Ids are `<path>#<kind>#<key>`. They are sent as one string, joined
    // with newlines and without the shared prefix: Bombadil converts every
    // JSON value of every snapshot into its engine, and that cost grows with
    // the number of values, not bytes. Rebuild the
    // list with `rowIdsOf` in lib/formulas.ts.
    const path = pathOf(root);
    const idPrefix = path + "#";
    const short = ids.map((id) => (id.startsWith(idPrefix) ? id.slice(idPrefix.length) : "=" + id));
    out[path] = { count: ids.length, idPrefix, ids: short.join("\n"), detail, pendingWrites, rejectedWrites, duplicates };
  }
  return out;
}));

/**
 * Cells with status `focus` or `editing`, per level and in total; and the
 * rows marked as the row cursor (`rows`, `SEL.cursorRow`: a row list, or the
 * active row), capped.
 */
export const cursor = extract(guard("cursor", { total: 0, perLevel: {}, cells: [], rows: [] }, (state) => {
  const cells: Array<{ path: string; rowId: string | null; colId: string | null; status: string | null }> = [];
  const perLevel: Record<string, number> = {};
  const found = state.document.querySelectorAll(SEL.cursorCell);
  for (const c of Array.from(found)) {
    const root = rootOf(c);
    const path = root ? pathOf(root) : "";
    perLevel[path] = (perLevel[path] ?? 0) + 1;
    if (cells.length < MAX_LIST) {
      cells.push({ path, rowId: rowIdOf(c), colId: colIdOf(c), status: c.getAttribute("data-cell-status") });
    }
  }
  const rows: Array<{ path: string; rowId: string | null }> = [];
  for (const r of Array.from(state.document.querySelectorAll(SEL.cursorRow))) {
    if (rows.length >= MAX_LIST) break;
    const root = rootOf(r);
    rows.push({ path: root ? pathOf(root) : "", rowId: r.getAttribute("data-row-id") });
  }
  return { total: found.length, perLevel, cells, rows };
}));

/** Cells with status `in-selection` (capped) and selected row ids per level. */
export const selection = extract(guard("selection", { count: 0, cells: [], rows: {} }, (state) => {
  const found = Array.from(state.document.querySelectorAll('[data-grid-part="cell"][data-cell-status="in-selection"]'));
  const cells = found.slice(0, MAX_LIST).map((c) => {
    const root = rootOf(c);
    return { path: root ? pathOf(root) : "", rowId: rowIdOf(c), colId: colIdOf(c) };
  });
  const rowsOut: Record<string, string[]> = {};
  for (const r of Array.from(state.document.querySelectorAll(ROW + '[aria-selected="true"]'))) {
    const root = rootOf(r);
    const path = root ? pathOf(root) : "";
    (rowsOut[path] ??= []).push(r.getAttribute("data-row-id") ?? "");
  }
  return { count: found.length, cells, rows: rowsOut };
}));

/**
 * Editor overlays and inputs on screen, whether focus is inside an overlay,
 * and what the focused editor input is (to choose a typing generator).
 */
export const editor = extract(guard("editor", { overlays: 0, inputs: 0, focusInside: false, path: null, colId: null, kind: null, value: null, choice: null }, (state) => {
  const { document } = state;
  const overlays = document.querySelectorAll(SEL.editorOverlay);
  const inputs = document.querySelectorAll(SEL.editorInput);
  const a = document.activeElement;
  const overlay = a?.closest(SEL.editorOverlay) ?? null;
  let kind: string | null = null;
  let value: string | null = null;
  let choice: boolean | null = null;
  if (overlay && a) {
    kind = editorInputKind(a);
    if ("value" in a) value = String((a as HTMLInputElement).value).slice(0, 200);
    // A combobox's pending choice: the option it highlights (ARIA), which
    // select and lookup editors report as their value; its text is a search.
    if (kind === "combobox") choice = !!a.getAttribute("aria-activedescendant");
  }
  const root = overlay ? rootOf(overlay) : null;
  // The column being edited: the cell with status `editing` in that level.
  // The number editor is a plain text input, so a property that needs the
  // column kind looks it up by this id.
  const editing = root ? ownedBy(root, '[data-grid-part="cell"][data-cell-status="editing"]')[0] : undefined;
  return {
    overlays: overlays.length,
    inputs: inputs.length,
    focusInside: !!overlay,
    path: root ? pathOf(root) : null,
    colId: editing ? colIdOf(editing) : null,
    kind,
    value,
    choice,
  };
}));

/** Where `document.activeElement` is. */
export const focus = extract(guard("focus", { kind: "body", path: null, testId: null, tag: null }, (state) =>
  describeFocus(state.document),
));

/**
 * Per level path, tabular presentation only (cards have no header): per
 * column, `aria-sort`, `data-sortable`, and the sort rank from the
 * indicator's text (shown only when two or more columns are sorted).
 */
export const headers = extract(guard("headers", {} as Record<string, JSON>, (state) => {
  const out: Record<string, JSON> = {};
  for (const root of levelRoots(state.document)) {
    const cells = ownedBy(root, SEL.headerCell);
    if (!cells.length) continue;
    out[pathOf(root)] = cells.map((h) => {
      const rankText = h.querySelector(SEL.sortIndicator)?.textContent?.trim() ?? "";
      return {
        colId: colIdOf(h),
        sort: h.getAttribute("aria-sort"),
        sortable: h.getAttribute("data-sortable") === null ? null : h.getAttribute("data-sortable") === "true",
        rank: rankText === "" ? null : Number(rankText),
      };
    });
  }
  return out;
}));

/**
 * Per path: the status band (`loading` or `error`), whether the root is
 * refreshing and busy, whether the empty state shows, and
 * `data-grid-filtered` if the grid ever renders it (else null). A nested
 * level shows only its band until its first load succeeds.
 */
export const levelStatus = extract(guard("levelStatus", {} as Record<string, JSON>, (state) => {
  const out: Record<string, { band: string | null; refreshing: boolean; busy: boolean; empty: boolean; filtered: string | null; mounted: boolean }> = {};
  const entry = (path: string) =>
    (out[path] ??= { band: null, refreshing: false, busy: false, empty: false, filtered: null, mounted: false });
  for (const root of levelRoots(state.document)) {
    const e = entry(pathOf(root));
    e.mounted = true;
    e.refreshing = root.getAttribute("data-grid-status") === "refreshing";
    e.busy = root.getAttribute("aria-busy") === "true";
    e.filtered = root.getAttribute("data-grid-filtered");
  }
  for (const band of Array.from(state.document.querySelectorAll(SEL.levelStatus))) {
    entry(band.getAttribute("data-grid-path") ?? "").band = band.getAttribute("data-grid-status");
  }
  for (const empty of Array.from(state.document.querySelectorAll(SEL.levelEmpty))) {
    entry(empty.getAttribute("data-grid-path") ?? "").empty = true;
  }
  return out;
}));

/** Paths of the levels whose grid root is busy (`aria-busy`) in this state. */
export function busyLevels(): string[] {
  const s = (levelStatus.current as Record<string, { busy?: boolean }> | null) || {};
  return Object.keys(s).filter((p) => s[p] && s[p].busy === true);
}

/**
 * Of `busyBefore` (from `busyLevels` in an earlier state), the levels that
 * are not busy now, or have left the page: a load landed on them since. A
 * rule that judges an action's effect lets off what such a load did first.
 */
export function landedLevels(busyBefore: readonly string[]): string[] {
  const now = (levelStatus.current as Record<string, { busy?: boolean }> | null) || {};
  return busyBefore.filter((p) => !now[p] || now[p].busy !== true);
}

// ---------------------------------------------------------------------------

const CELL_SAMPLE = 20;
const MAX_CONTROLS = 8;

type Target = { testId: string; x: number; y: number; path: string; rowId: string | null; colId: string | null };

/**
 * Click targets for the generators in lib/actions.ts: the
 * cursor cell and its four neighbours plus every k-th visible data cell
 * (at most 24), the body rectangle for one area click, grid controls by
 * gesture, resize handles, sortable headers and fixture controls. Points
 * are clickable centres inside the viewport.
 */
export const targets = extract(guard("targets", { cells: [], area: null, controls: [], resize: [], headers: [], fixture: [], box: null }, (state) => {
  const { document, window } = state;
  const point = (el: Element) => clickablePoint(document, window, el);

  // Data cells: grid of visible cells per level, keyed by row index.
  // Cells as strings "x\ty\tpath\trowId\tcolId", to keep the number of JSON
  // values small (see `rows`); lib/actions.ts turns them back into targets
  // with testId `cell:<path>:<colId>`.
  const sampled: string[] = [];
  const picked = new Set<Element>();
  const pick = (cell: Element | null | undefined) => {
    if (!cell || picked.has(cell)) return;
    const p = visibleCentre(window, cell);
    if (!p) return;
    picked.add(cell);
    const root = rootOf(cell);
    const path = root ? pathOf(root) : "";
    const colId = colIdOf(cell);
    sampled.push([p.x, p.y, path, rowIdOf(cell) ?? "", colId ?? ""].join("\t"));
  };
  // The cursor (focus or editing) cell and its four neighbours.
  for (const c of Array.from(document.querySelectorAll<HTMLElement>(SEL.cursorCell))) {
    const row = c.closest<HTMLElement>(SEL.row);
    const root = rootOf(c);
    if (!row || !root) continue;
    const cells = cellsOfRow(row);
    const j = cells.indexOf(c);
    const list = levelRows(window, root);
    const i = list.indexOf(row);
    pick(c);
    pick(cells[j - 1]);
    pick(cells[j + 1]);
    if (list[i - 1]) pick(cellsOfRow(list[i - 1])[j]);
    if (list[i + 1]) pick(cellsOfRow(list[i + 1])[j]);
  }
  // Every k-th data cell of the rows that intersect the viewport: the
  // window, or the test page's scroll box when it has one (`vh`, `vw`).
  const inBox = scrollBoxRect(document);
  const clip = inBox ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  const visible: HTMLElement[] = [];
  for (const root of levelRoots(document)) {
    for (const row of levelRows(window, root)) {
      const r = row.getBoundingClientRect();
      if (r.bottom <= clip.top || r.top >= clip.bottom || r.height === 0) continue;
      for (const c of cellsOfRow(row)) {
        if (inBox) {
          const cr = c.getBoundingClientRect();
          if (cr.right <= clip.left || cr.left >= clip.right) continue;
        }
        visible.push(c);
      }
    }
  }
  const k = Math.max(1, Math.ceil(visible.length / CELL_SAMPLE));
  for (let i = 0; i < visible.length && sampled.length < CELL_SAMPLE + 5; i += k) pick(visible[i]);
  // One area over the first root's body, clipped to the viewport.
  let area: { x: [number, number]; y: [number, number] } | null = null;
  const firstRoot = levelRoots(document)[0];
  const body = firstRoot ? ownedBy(firstRoot, SEL.body)[0] : undefined;
  if (body) {
    const r = body.getBoundingClientRect();
    // Below the sticky header, which can lie over the body when scrolled.
    let top = clip.top;
    if (firstRoot) {
      for (const h of ownedBy(firstRoot, SEL.headerCell)) top = Math.max(top, h.getBoundingClientRect().bottom);
    }
    const x0 = Math.ceil(Math.max(r.left, clip.left, 0)), x1 = Math.floor(Math.min(r.right, clip.right, window.innerWidth) - 1);
    const y0 = Math.ceil(Math.max(r.top, top, 0)), y1 = Math.floor(Math.min(r.bottom, clip.bottom, window.innerHeight) - 1);
    if (x1 > x0 && y1 > y0) area = { x: [x0, x1], y: [y0, y1] };
  }

  // Grid controls, by gesture.
  const controls: Target[] = [];
  const addControls = (selector: string, gesture: string) => {
    let n = 0;
    for (const el of Array.from(document.querySelectorAll(selector))) {
      if (n >= MAX_CONTROLS) break;
      const p = point(el);
      if (!p) continue;
      const root = rootOf(el);
      controls.push({ testId: gesture, x: p.x, y: p.y, path: root ? pathOf(root) : "", rowId: rowIdOf(el), colId: null });
      n += 1;
    }
  };
  addControls(SEL.treeChevron, TREE_TOGGLE);
  addControls(SEL.expandChevron, EXPAND_TOGGLE);
  addControls(SEL.rowHeaderControl, "row-header");
  addControls(SEL.retry, "retry");
  addControls('[data-grid-part="cell"] input[type="checkbox"]', "row-select");

  const resize: Target[] = [];
  const headersOut: Array<Target & { sortable: boolean }> = [];
  for (const h of Array.from(document.querySelectorAll(SEL.headerCell))) {
    const root = rootOf(h);
    const path = root ? pathOf(root) : "";
    const colId = colIdOf(h);
    const label = h.querySelector('[data-grid-part="header-label"]') ?? h;
    const p = point(label);
    if (p) headersOut.push({ testId: "header:" + colId, x: p.x, y: p.y, path, rowId: null, colId, sortable: h.getAttribute("data-sortable") === "true" });
    const handle = h.querySelector(SEL.resizeHandle);
    const hp = handle ? point(handle) : null;
    if (hp) resize.push({ testId: "resize:" + colId, x: hp.x, y: hp.y, path, rowId: null, colId });
  }

  const fixture: Array<{ testId: string; x: number; y: number }> = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="' + FIXTURE_TESTID_PREFIX + '"]'))) {
    if ((el as HTMLButtonElement).disabled) continue;
    const p = point(el);
    if (p) fixture.push({ testId: el.getAttribute("data-testid") ?? "", x: p.x, y: p.y });
  }

  // The scroll box's client area, for the scroll actions (lib/box-scroll.ts);
  // null when the page scrolls.
  const boxOut = scrollBoxRect(document);
  return { cells: sampled, area, controls, resize, headers: headersOut, fixture, box: boxOut };
}));
