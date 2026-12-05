// Reader (extract/; runs inside the page after every action) for the
// virtualization and viewport rules: one cell, `virt`. Per level it compares
// the mounted rows and cells with the debug bridge's displayed order and
// column order and returns only the offenders (gaps, out-of-order, unmounted
// pinned rows and columns, misplaced or misaligned cells, frozen cells out of
// place, wrong aria indexes, body height off). It also reports the scroll
// position and viewport box, focus, whether the cursor cell is visible, where
// an open editor sits, the first fully visible row before and after the step,
// each new copy checked against stored values, and which levels' rows
// changed. Page-side memory across states lives on `window.__nuagridVirtSpec`.
// Also exports `scrollElement` / `viewportRect` for the action handlers.
//
// Independent of the grid's window and frozen-set code: no rule works out
// which rows the window should hold from the offset or overscan (only
// structure is judged). Three pieces restate documented contract: the frozen
// set (`frozenOf`: the row-header column and the next N columns, as
// `frozenColumns: N` is documented), the ARIA numbering (`ariaIndexes`: the
// ARIA convention, header rows first), and the strict pins (cursor, editing
// and anchor rows and columns, README "Virtualization"). What a window may keep beyond
// them comes from lib/pinned.ts, a consistency check (see its header).
//
// Readers for the virtualization rules (properties/virtualization.ts,
// README, "Virtualization", and the frozen-column part of problem
// statement item 6).
//
// They read what the grid renders and what the debug bridge reports: the
// displayed rows of each level and their order, the cursor, the range and
// the editor, the level's column order and row-header column, and the
// column widths (`columnGeometry`, from the page until the runtime holds
// widths). The test page's own parameters come from the URL: `vh` and `vw`
// (the scroll element), `frozen`, `virtualize` and `presentation`.
//
// Words used below:
// - mounted: a row or cell element that is in the DOM and has a layout box.
//   A row with `display: none` is not mounted for the user, so it counts as
//   unmounted; a `content-visibility` row still has a box and counts as
//   mounted.
// - the viewport: the scroll element's visible client box: the fixture's
//   scroller when `vh` and `vw` are set, else the browser window.
// - pinned rows of a level: the cursor row, the editing row and the
//   selection-anchor row. Pinned columns: those three columns, the
//   row-header column and the frozen columns.
// - frozen columns of a level: with `frozen=N` (N > 0), the row-header
//   column and the next N columns in column order.
//
// As in extract/core.ts, every reader never throws, is bound to a
// top-level const and returns short digests and offender lists. Checks over
// many rows are done here and only their offenders are returned.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import columnsJson from "../../shared/columns.json";
import type { DebugLevelStatus } from "../../../../packages/grid/testing/debug-bridge.ts";
import wideJson from "../../shared/wide.json";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, describeFocus, levelRoots, ownedBy, pathOf, rowsOfLevel } from "../lib/dom.ts";
import { COLUMN_KIND, numberIn } from "../lib/values.ts";
import { focusHoldOf, pinnedRowsOf, type PinLevel } from "../lib/pinned.ts";

const MAX_LIST = 12;
const TOL = 1;
const VIRT_KEY = "__nuagridVirtSpec";
export const SCROLLER = '[data-testid="viewport-scroller"]';

type Rect = { left: number; top: number; right: number; bottom: number };

type Geometry = { source: string; widths: number[]; offsets: number[] } | null;
type BridgeLevel = {
  path: string;
  status: DebugLevelStatus;
  rows: Array<{ id: string; kind: string; expanded: boolean | null; raw: Record<string, unknown> }>;
  /** The parent level and row of a child level, null for the root. */
  parent?: { path: string; rowId: string } | null;
  shown?: boolean;
  columns?: string[];
  rowHeaderColumn?: string;
  columnGeometry?: Geometry;
  /** The level's requested sort and filter. */
  sort?: unknown;
  filter?: unknown;
  /** With `source=rest`: the sort and filter of the answer on screen (null while one is in flight). */
  appliedQuery?: { sort: unknown; filter: unknown } | null;
};
type Coord = { rowId: string; colId: string };
type BridgeInteraction = {
  cellCursor: { path: string; rowId: string; colId: string } | null;
  rowCursor: { path: string; rowId: string } | null;
  perLevel: Record<string, { cellSelection: { anchor: Coord; head: Coord } | null; editing: Coord | null }>;
};
type Bridge = {
  runtime(): string;
  levels(): BridgeLevel[];
  interaction(): BridgeInteraction;
  lastCopy(): string | null;
  windowing?(): { rows: boolean; columns: boolean; pinnedRows?: Record<string, string[]>; pinnedColumns?: Record<string, string[]> };
};

/** Page-side memory across states (per document). */
type VirtPage = {
  rowHeights: Map<string, number>;
  /**
   * Per parent row id, its child-level block's height when last mounted,
   * with the block's content then (`blockContent`).
   */
  wrapHeights: Map<string, { height: number; content: string }>;
  /** The first fully visible row of the previous state, and its top in the viewport. */
  anchor: { rowId: string; top: number } | null;
  copies: number;
  scrollSeq: number;
  /**
   * Per level path at the previous state: its status, a digest of its
   * displayed row ids with their expansion, and a digest of their values.
   */
  orders: Map<string, { status: DebugLevelStatus; rows: string; values: string }>;
  /** `performance.now()` at the last scroll event, and at the last wheel event, anywhere in the page. */
  lastScrollAt: number;
  lastWheelAt: number;
  /** The root query (sort and filter) the root's displayed rows were last drawn under. */
  rootQuery: string | null;
};

function page(window: Window): VirtPage {
  const w = window as unknown as Record<string, VirtPage | undefined>;
  let s = w[VIRT_KEY];
  if (!s) {
    const mem: VirtPage = { rowHeights: new Map(), wrapHeights: new Map(), anchor: null, copies: -1, scrollSeq: 0, orders: new Map(), lastScrollAt: -Infinity, lastWheelAt: -Infinity, rootQuery: null };
    s = mem;
    w[VIRT_KEY] = s;
    // Scroll events do not bubble; a capturing listener sees every one.
    window.document.addEventListener("scroll", () => {
      mem.lastScrollAt = window.performance.now();
    }, { capture: true, passive: true });
    window.addEventListener("wheel", () => {
      mem.lastWheelAt = window.performance.now();
    }, { capture: true, passive: true });
  }
  return s;
}

/**
 * Whether the root level's displayed rows now stand for another sort or
 * filter than at the previous state. The query they were drawn under: with
 * `source=rest`, the fake server's echo of the answer on screen (the
 * bridge's `appliedQuery`; null while the latest fetch is in flight, which
 * keeps the last one); otherwise the requested query, which names the rows
 * once the root is neither `initialLoading` nor `refreshing` (null until
 * then, which keeps the last one). Updates `mem.rootQuery`.
 */
function rootQueryLandedNow(
  window: Window,
  mem: VirtPage,
  levels: readonly BridgeLevel[],
  rootPath: string | null,
): boolean {
  const root = rootPath === null ? undefined : levels.find((l) => l.path === rootPath);
  if (!root) return false;
  const rest = !!(window as unknown as { __nuagridFixtureServer?: unknown }).__nuagridFixtureServer;
  const query = rest
    ? root.appliedQuery
      ? JSON.stringify({ sort: root.appliedQuery.sort, filter: root.appliedQuery.filter })
      : null
    : root.status === "initialLoading" || root.status === "refreshing"
      ? null
      : JSON.stringify({ sort: root.sort ?? [], filter: root.filter ?? null });
  if (query === null) return false;
  const landed = mem.rootQuery !== null && mem.rootQuery !== query;
  mem.rootQuery = query;
  return landed;
}

function guard<T extends JSON>(name: string, fallback: T, run: (state: State) => T): (state: State) => T {
  return (state) => {
    try {
      return run(state);
    } catch (e) {
      try {
        pageActionLog(state.window).errors.push("extractor " + name + ": " + String(e));
      } catch {
        // nothing left to do
      }
      return fallback;
    }
  };
}

export type VirtParams = {
  viewport: boolean;
  frozen: number;
  virtualize: boolean;
  cards: boolean;
  wide: number;
};

export function virtParams(window: Window): VirtParams {
  const q = new URLSearchParams(window.location.search);
  const int = (name: string) => {
    const v = Number.parseInt(q.get(name) ?? "", 10);
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  return {
    viewport: int("vh") > 0 && int("vw") > 0,
    frozen: Math.min(50, int("frozen")),
    // On unless `virtualize=0`, as on the page (src/params.ts).
    virtualize: q.get("virtualize") !== "0",
    cards: q.get("presentation") === "cards",
    wide: int("wide"),
  };
}

/** The scroll element: the fixture's scroller box, or the page. */
export function scrollElement(document: Document): { el: Element; box: boolean } {
  const s = document.querySelector(SCROLLER);
  if (s && s.getAttribute("data-viewport") === "box") return { el: s, box: true };
  return { el: document.scrollingElement ?? document.documentElement, box: false };
}

/** The viewport's visible client box, in viewport coordinates. */
export function viewportRect(document: Document, window: Window): Rect {
  const { el, box } = scrollElement(document);
  if (!box) {
    const de = document.documentElement;
    return { left: 0, top: 0, right: de.clientWidth || window.innerWidth, bottom: de.clientHeight || window.innerHeight };
  }
  const r = el.getBoundingClientRect();
  const left = r.left + el.clientLeft;
  const top = r.top + el.clientTop;
  return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight };
}

function bridgeOf(window: Window): Bridge | null {
  const b = (window as unknown as { __nuagridDebug?: Bridge }).__nuagridDebug;
  if (!b) return null;
  try {
    return b.runtime() === "live" ? b : null;
  } catch {
    return null;
  }
}

function mounted(el: Element): boolean {
  return el.getClientRects().length > 0;
}

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

function push(list: string[], item: string): void {
  if (list.length < MAX_LIST) list.push(item);
}

/** Cells of a row by column id, mounted only, in DOM order. */
function cellsOf(row: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const c of Array.from(row.children)) {
    if (c.getAttribute("data-grid-part") === "cell" && mounted(c)) out.push(c as HTMLElement);
  }
  return out;
}

function headerCellsOf(root: Element): HTMLElement[] {
  const hr = ownedBy(root, '[data-grid-part="header-row"]')[0];
  if (!hr) return [];
  const out: HTMLElement[] = [];
  for (const c of Array.from(hr.children)) {
    if (c.getAttribute("data-grid-part") === "header-cell" && mounted(c)) out.push(c as HTMLElement);
  }
  return out;
}

function frozenOf(params: VirtParams, columns: string[], rowHeader: string | undefined): Set<string> {
  const out = new Set<string>();
  // Under virtualization the row-header column is always frozen,
  // even with no `frozen=N`.
  if (params.frozen <= 0) {
    if (params.virtualize && rowHeader && rowHeader !== "none" && rowHeader !== "empty-selectable-cell") {
      out.add(rowHeader);
    }
    return out;
  }
  let start = 0;
  if (rowHeader && rowHeader !== "none" && rowHeader !== "empty-selectable-cell") {
    out.add(rowHeader);
    start = columns.indexOf(rowHeader) === 0 ? 1 : 0;
  }
  for (let i = start; i < columns.length && i < start + params.frozen; i++) out.add(columns[i]!);
  return out;
}

/** Column kind for the copy rule: shared/columns.json, then the `wide` kinds. */
function kindOf(colId: string): string | null {
  const k = COLUMN_KIND[colId];
  if (k) return k;
  const m = /^w(\d+)$/.exec(colId);
  if (m) {
    const i = Number(m[1]) - wideJson.baseColumns;
    if (i >= 0) return wideJson.kinds[i % wideJson.kinds.length] ?? null;
  }
  return null;
}

const OPTIONS = columnsJson.selectOptions as Array<{ value: unknown; label: string }>;

/**
 * Whether a copied field stands for a stored value. The relations are the
 * ones a reader uses (values.ts): a number read back from text, a select's
 * label; anything else as stored, nothing as an empty field. Null: no
 * claim for this column (row-selection and lookup columns).
 */
function copyAgrees(kind: string | null, raw: unknown, field: string): boolean | null {
  if (kind === null || kind === "row-selection") return null;
  if (raw === null || raw === undefined || raw === "") return field === "";
  if (kind === "number" || kind === "currency") {
    const n = numberIn(field);
    return typeof raw === "number" && n !== null && Math.abs(n - raw) < 1e-9 + Math.abs(raw) * 1e-12;
  }
  if (kind === "select") {
    const o = OPTIONS.find((x) => x.value === raw);
    return o ? field === o.label : null;
  }
  return field === String(raw);
}

// ---------------------------------------------------------------------------

type LevelOut = {
  displayed: number;
  mounted: number;
  /** windowContiguous offenders. */
  window: string[];
  /** columnWindowContiguous offenders. */
  columns: string[];
  pinnedRows: string[];
  pinnedColumns: string[];
  header: string[];
  frozenInView: string[];
  frozenRows: string[];
  aria: string[];
  /** Column widths joined with spaces, for the stability rule; "" when unknown. */
  widths: string;
  widthSource: string | null;
  totalHeight: { body: number; predicted: number; tolerance: number; unmeasured: number; unknownBlocks: number } | null;
  /** Mounted rows that are outside the viewport (evidence a window is or is not in use). */
  offscreenMounted: number;
};

export type Out = {
  ready: boolean;
  params: VirtParams;
  /**
   * `idleMs` and `wheelMs`: time since the last scroll event and since the
   * last wheel event at capture, rounded (1e6 when none yet). A wheel
   * scroll animates over several frames, so a small `wheelMs` means the
   * offset may still be moving.
   */
  scroll: { top: number; left: number; maxTop: number; maxLeft: number; idleMs: number; wheelMs: number };
  /** The viewport box, rounded, for the click generators. */
  view: { left: number; top: number; right: number; bottom: number };
  levels: Record<string, LevelOut>;
  /** Focus: kind and level from describeFocus, plus the level's cursor cell. */
  focus: { kind: string; path: string | null; rowId: string | null; colId: string | null };
  /** The cursor cell (or row, for a row cursor). */
  cursor: {
    path: string;
    rowId: string;
    colId: string | null;
    mounted: boolean;
    /** null when visible; else why not: `unmounted`, `outside`, `under-frozen`. */
    hidden: string | null;
    frozen: boolean;
    detail: string;
  } | null;
  editor: {
    open: boolean;
    path: string | null;
    rowId: string | null;
    colId: string | null;
    value: string | null;
    /** null when the overlay sits on its cell within 1 px; else the offsets. */
    misaligned: string | null;
    cellMounted: boolean;
    /** The open editor sits on a frozen column of its level (`frozenOf`). */
    frozenColumn: boolean;
  };
  /** The previous state's anchor row, where it is now. */
  anchor: {
    prevRowId: string | null;
    prevTop: number | null;
    nowTop: number | null;
    stillDisplayed: boolean;
    /** The anchor row's level changed its displayed rows in this step (a load, sort or filter landed). */
    levelChanged: boolean;
    rowId: string | null;
  };
  /** Paths of levels whose displayed rows changed since the previous state. */
  changedLevels: string[];
  /** Like `changedLevels`, but only a change of a level's displayed rows or their expansion counts, not a status flip. */
  rowsChangedLevels: string[];
  /** Paths of levels whose displayed rows' values changed since the previous state (a write, a revert, a refetch). */
  valuesChangedLevels: string[];
  /**
   * Per level path, from the bridge: its data status (`ready`,
   * `refreshing`, ...), a digest of its displayed row ids in order, and its
   * requested sort and filter as JSON. `changedLevels` folds status and
   * expansion into its digest; a rule that needs the order alone (a refetch
   * that lands with the same rows) reads `order`.
   */
  levelFacts: Record<string, { status: DebugLevelStatus; order: string; query: string }>;
  /**
   * The root's displayed rows landed under a new sort or filter in this
   * step. With the memory source that is the step of the request; with
   * `source=rest`, the step in which the answer to the latest request
   * arrived, often two or three steps later.
   */
  rootQueryLanded: boolean;
  /** Set on the state where a new copy arrived. */
  copy: { seq: number; checked: boolean; offscreenRows: number; mismatches: string[] } | null;
  /** Range marks in the cursor's level against the bridge's range, when it crosses the frozen edge. */
  rangeMarks: { crossesFrozenEdge: boolean; offenders: string[] } | null;
  /** Frozen edge facts for the frozen keyboard rule. */
  frozenEdge: { path: string; lastFrozen: string | null; firstScrolling: string | null; columns: string[] } | null;
};

/** An empty cell with lists and records of its own, so no read shares one with another. */
function emptyVirt(): Out {
  return {
    ready: false,
    params: { viewport: false, frozen: 0, virtualize: false, cards: false, wide: 0 },
    scroll: { top: 0, left: 0, maxTop: 0, maxLeft: 0, idleMs: 1e6, wheelMs: 1e6 },
    view: { left: 0, top: 0, right: 0, bottom: 0 },
    levels: {},
    focus: { kind: "body", path: null, rowId: null, colId: null },
    cursor: null,
    editor: { open: false, path: null, rowId: null, colId: null, value: null, misaligned: null, cellMounted: false, frozenColumn: false },
    anchor: { prevRowId: null, prevTop: null, nowTop: null, stillDisplayed: false, levelChanged: false, rowId: null },
    changedLevels: [],
    rowsChangedLevels: [],
    valuesChangedLevels: [],
    levelFacts: {},
    rootQueryLanded: false,
    copy: null,
    rangeMarks: null,
    frozenEdge: null,
  };
}

function findRow(root: Element, rowId: string): HTMLElement | null {
  for (const r of rowsOfLevel(root)) if (r.getAttribute("data-row-id") === rowId) return r;
  return null;
}

/**
 * The cell of `colId` in `row`: a direct child in tabular rows; in cards a
 * field sits deeper in the card, so any descendant with that column id
 * whose own row is `row`.
 */
function findCell(row: Element, colId: string): HTMLElement | null {
  for (const c of Array.from(row.children)) {
    if (c.getAttribute("data-grid-part") === "cell" && c.getAttribute("data-col-id") === colId) return c as HTMLElement;
  }
  for (const c of Array.from(row.querySelectorAll<HTMLElement>('[data-grid-part="cell"]'))) {
    if (c.getAttribute("data-col-id") === colId && c.closest(SEL.row) === row) return c;
  }
  return null;
}

/**
 * How much of `r` is inside `view`, on one axis: true when the visible part
 * is at least the smaller of its own size and the view's (1 px slack), so a
 * cell wider than the viewport counts as visible once it fills it.
 */
function axisVisible(lo: number, hi: number, vlo: number, vhi: number): boolean {
  const seen = Math.min(hi, vhi) - Math.max(lo, vlo);
  return seen >= Math.min(hi - lo, vhi - vlo) - TOL;
}

export const virt = extract(guard("virt", emptyVirt() as unknown as JSON, (state) => {
  const { document, window } = state;
  const params = virtParams(window);
  const bridge = bridgeOf(window);
  const roots = levelRoots(document);
  if (!document.body || !bridge || roots.length === 0) return { ...emptyVirt(), params } as unknown as JSON;
  const mem = page(window);
  const { el: scroller } = scrollElement(document);
  const view = viewportRect(document, window);
  const levels = bridge.levels();
  // Which levels' displayed rows changed since the previous state: rules
  // about scrolling excuse a step in which data also landed.
  const changedLevels: string[] = [];
  const rowsChangedLevels: string[] = [];
  const valuesChangedLevels: string[] = [];
  const levelFacts: Out["levelFacts"] = {};
  const seenPaths = new Set<string>();
  const digests = new Map<string, string>();
  for (const l of levels) {
    seenPaths.add(l.path);
    levelFacts[l.path] = {
      status: l.status,
      order: digestOf(l.rows.map((r) => r.id).join("\n")),
      query: JSON.stringify({ sort: l.sort ?? [], filter: l.filter ?? null }),
    };
    const rows = digestOf(l.rows.map((r) => r.id + (r.expanded ? "+" : "")).join("\n"));
    digests.set(l.path, l.status + ":" + rows);
    const before = mem.orders.get(l.path);
    if (before !== undefined && before.rows !== rows) rowsChangedLevels.push(l.path);
    if (before !== undefined && (before.rows !== rows || before.status !== l.status)) changedLevels.push(l.path);
    const values = digestOf(JSON.stringify(l.rows.map((r) => r.raw)));
    if (before !== undefined && before.values !== values) valuesChangedLevels.push(l.path);
    mem.orders.set(l.path, { status: l.status, rows, values });
  }
  for (const p of Array.from(mem.orders.keys())) {
    if (!seenPaths.has(p)) {
      changedLevels.push(p);
      rowsChangedLevels.push(p);
      mem.orders.delete(p);
    }
  }
  // What each child-level block stands for: per parent row id, the status,
  // displayed rows and expansion of every level under that row. A block's
  // remembered height holds only while this is unchanged.
  const blockParts = new Map<string, string[]>();
  const parentOf = new Map<string, { path: string; rowId: string } | null>();
  for (const l of levels) parentOf.set(l.path, l.parent ?? null);
  for (const l of levels) {
    let p = l.parent ?? null;
    for (let guard = 0; p && guard < 100; guard++) {
      let parts = blockParts.get(p.rowId);
      if (!parts) blockParts.set(p.rowId, (parts = []));
      parts.push(l.path + "=" + digests.get(l.path));
      p = parentOf.get(p.path) ?? null;
    }
  }
  const blockContent = (rowId: string) => (blockParts.get(rowId) ?? []).sort().join(";");
  const rootQueryLanded = rootQueryLandedNow(window, mem, levels, roots[0] ? pathOf(roots[0]) : null);
  const ix = bridge.interaction();
  // Rows the grid also keeps mounted, beyond the strict pins below: the row
  // that holds DOM focus, the parent rows of a level that holds focus, an
  // editor or a range, and tree ancestors. They may sit outside the window
  // run; pinnedRowsMounted does not require them.
  const declared = bridge.windowing ? bridge.windowing() : {};
  const allowedOutside = pinnedRowsOf(levels as unknown as PinLevel[], ix, declared, focusHoldOf(window));
  const byPath = new Map<string, BridgeLevel>();
  for (const l of levels) byPath.set(l.path, l);
  const rootByPath = new Map<string, HTMLElement>();
  for (const r of roots) rootByPath.set(pathOf(r), r);

  const out: Out = {
    ...emptyVirt(),
    ready: true,
    params,
    scroll: {
      top: Math.round(scroller.scrollTop),
      left: Math.round(scroller.scrollLeft),
      maxTop: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
      maxLeft: Math.max(0, scroller.scrollWidth - scroller.clientWidth),
      idleMs: Math.min(1e6, Math.round(window.performance.now() - mem.lastScrollAt)),
      wheelMs: Math.min(1e6, Math.round(window.performance.now() - mem.lastWheelAt)),
    },
    view: {
      left: Math.ceil(view.left), top: Math.ceil(view.top),
      right: Math.floor(view.right), bottom: Math.floor(view.bottom),
    },
  };

  const cursorPath = ix.cellCursor?.path ?? ix.rowCursor?.path ?? null;
  const frozenRightOfRow = (row: Element, frozen: Set<string>): number => {
    let right = -Infinity;
    for (const c of cellsOf(row)) {
      if (frozen.has(c.getAttribute("data-col-id") ?? "")) right = Math.max(right, c.getBoundingClientRect().right);
    }
    return right;
  };

  for (const root of roots) {
    const path = pathOf(root);
    const level = byPath.get(path);
    if (!level) continue;
    const lv: LevelOut = {
      displayed: level.rows.length, mounted: 0, window: [], columns: [], pinnedRows: [], pinnedColumns: [], header: [],
      frozenInView: [], frozenRows: [], aria: [], widths: "", widthSource: null, totalHeight: null, offscreenMounted: 0,
    };
    out.levels[path] = lv;
    const displayedIndex = new Map<string, number>();
    level.rows.forEach((r, i) => displayedIndex.set(r.id, i));
    const per = ix.perLevel[path];
    const pinnedRowIds = new Set<string>();
    const pinnedColIds = new Set<string>();
    if (cursorPath === path) {
      // The row cursor is the cursor only in a row list (`data-grid-interaction`
      // on the root, as the grid documents it); in a cell grid it is the row a
      // row-selection gesture last touched, and the grid does not pin it.
      const rowListMode = root.getAttribute("data-grid-interaction") === "row-list";
      const rid = ix.cellCursor?.rowId ?? (rowListMode ? ix.rowCursor?.rowId : undefined);
      if (rid) pinnedRowIds.add(rid);
      if (ix.cellCursor) pinnedColIds.add(ix.cellCursor.colId);
    }
    if (per?.editing) {
      pinnedRowIds.add(per.editing.rowId);
      pinnedColIds.add(per.editing.colId);
    }
    if (per?.cellSelection) {
      pinnedRowIds.add(per.cellSelection.anchor.rowId);
      pinnedColIds.add(per.cellSelection.anchor.colId);
    }
    const columns = level.columns ?? [];
    const colIndex = new Map<string, number>();
    columns.forEach((c, i) => colIndex.set(c, i));
    const rowHeader = level.rowHeaderColumn;
    if (rowHeader && colIndex.has(rowHeader)) pinnedColIds.add(rowHeader);
    const frozen = frozenOf(params, columns, rowHeader);
    for (const f of frozen) pinnedColIds.add(f);

    // --- rows: windowContiguous, pinnedRowsMounted ---------------------
    const allowed = new Set(allowedOutside[path] ?? []);
    const domRows = rowsOfLevel(root).filter(mounted);
    lv.mounted = domRows.length;
    const mountedIds = new Set<string>();
    let lastIndex = -1;
    const nonPinned: number[] = [];
    const mountedIdx = new Set<number>();
    for (const r of domRows) {
      const id = r.getAttribute("data-row-id") ?? "";
      if (mountedIds.has(id)) push(lv.window, "twice:" + id);
      mountedIds.add(id);
      const i = displayedIndex.get(id);
      if (i === undefined) {
        push(lv.window, "not-displayed:" + id);
        continue;
      }
      if (i <= lastIndex) push(lv.window, "out-of-order:" + id);
      lastIndex = i;
      mountedIdx.add(i);
      if (!pinnedRowIds.has(id) && !allowed.has(id)) nonPinned.push(i);
      const rr = r.getBoundingClientRect();
      if (rr.bottom <= view.top || rr.top >= view.bottom) lv.offscreenMounted += 1;
    }
    if (nonPinned.length > 0) {
      const lo = Math.min(...nonPinned);
      const hi = Math.max(...nonPinned);
      for (let i = lo; i <= hi; i++) {
        if (!mountedIdx.has(i)) {
          push(lv.window, "gap:" + level.rows[i]!.id + "@" + i);
        }
      }
    }
    for (const id of pinnedRowIds) {
      if (displayedIndex.has(id) && !mountedIds.has(id)) push(lv.pinnedRows, id);
    }

    // --- columns (tabular only; cards have no columns, so these rules are
    // vacuous under `presentation=cards`) -------------------------------
    const tabular = root.getAttribute("data-grid-presentation") !== "cards";
    const geometry = level.columnGeometry ?? null;
    if (geometry && geometry.widths.length === columns.length) {
      lv.widths = geometry.widths.map((w) => String(Math.round(w * 10) / 10)).join(" ");
      lv.widthSource = geometry.source;
    }
    if (tabular && columns.length > 0) {
      const rootRect = root.getBoundingClientRect();
      const cs = window.getComputedStyle(root);
      const contentLeft = rootRect.left + root.clientLeft + (Number.parseFloat(cs.paddingLeft) || 0);
      const headerCells = headerCellsOf(root);
      const headerById = new Map<string, HTMLElement>();
      for (const h of headerCells) headerById.set(h.getAttribute("data-col-id") ?? "", h);
      const checkRun = (label: string, ids: string[]) => {
        // In column order, and contiguous apart from pinned columns.
        let last = -1;
        const idx: number[] = [];
        const present = new Set<number>();
        for (const id of ids) {
          const i = colIndex.get(id);
          if (i === undefined) {
            push(lv.columns, label + ":unknown-column:" + id);
            continue;
          }
          if (i <= last) push(lv.columns, label + ":out-of-order:" + id);
          last = i;
          present.add(i);
          if (!pinnedColIds.has(id)) idx.push(i);
        }
        if (idx.length > 0) {
          const lo = Math.min(...idx);
          const hi = Math.max(...idx);
          for (let i = lo; i <= hi; i++) {
            if (!present.has(i)) {
              push(lv.columns, label + ":gap:" + columns[i]);
              break;
            }
          }
        }
        for (const p of pinnedColIds) {
          if (colIndex.has(p) && !present.has(colIndex.get(p)!)) push(lv.pinnedColumns, label + ":" + p);
        }
      };
      checkRun("header", headerCells.map((h) => h.getAttribute("data-col-id") ?? ""));
      const visibleRows: HTMLElement[] = [];
      for (const r of domRows) {
        const cells = cellsOf(r);
        // A structural row may draw fewer cells (a level-label row has one);
        // rows the grid draws cell by cell are checked.
        if (cells.length === 0) continue;
        const rid = r.getAttribute("data-row-id") ?? "";
        checkRun(rid, cells.map((c) => c.getAttribute("data-col-id") ?? ""));
        const rr = r.getBoundingClientRect();
        if (rr.bottom > view.top && rr.top < view.bottom) visibleRows.push(r);
      }
      // Track placement and header alignment, on rows in the viewport.
      const offsets = geometry && geometry.offsets.length === columns.length ? geometry.offsets : null;
      for (const r of visibleRows) {
        const rid = r.getAttribute("data-row-id") ?? "";
        const rr = r.getBoundingClientRect();
        for (const c of cellsOf(r)) {
          const id = c.getAttribute("data-col-id") ?? "";
          const cr = c.getBoundingClientRect();
          const i = colIndex.get(id);
          if (offsets && i !== undefined && !frozen.has(id)) {
            const expect = contentLeft + offsets[i]!;
            if (Math.abs(cr.left - expect) > TOL) {
              push(lv.columns, rid + ":wrong-track:" + id + ":" + Math.round(cr.left - expect));
            }
          }
          const h = headerById.get(id);
          if (h) {
            const hr = h.getBoundingClientRect();
            if (Math.abs(hr.left - cr.left) > TOL || Math.abs(hr.width - cr.width) > TOL) {
              push(lv.header, rid + ":" + id + ":dx=" + Math.round(cr.left - hr.left) + ",dw=" + Math.round(cr.width - hr.width));
            }
          }
          if (frozen.has(id) && i !== undefined && offsets) {
            // A frozen cell's x does not depend on the horizontal scroll: it
            // stays where it is at scroll 0.
            const atZero = contentLeft + scroller.scrollLeft + offsets[i]!;
            if (Math.abs(cr.left - atZero) > TOL) {
              push(lv.frozenInView, rid + ":" + id + ":" + Math.round(cr.left - atZero));
            }
            if (Math.abs(cr.top - rr.top) > TOL || Math.abs(cr.bottom - rr.bottom) > TOL) {
              push(lv.frozenRows, rid + ":" + id + ":dt=" + Math.round(cr.top - rr.top) + ",db=" + Math.round(cr.bottom - rr.bottom));
            }
          }
        }
      }
      if (offsets) {
        for (const h of headerCells) {
          const id = h.getAttribute("data-col-id") ?? "";
          const i = colIndex.get(id);
          if (!frozen.has(id) || i === undefined) continue;
          const atZero = contentLeft + scroller.scrollLeft + offsets[i]!;
          const hr = h.getBoundingClientRect();
          if (Math.abs(hr.left - atZero) > TOL) push(lv.frozenInView, "header:" + id + ":" + Math.round(hr.left - atZero));
        }
      }

      // --- ariaIndexes: written by the grid only while it virtualizes rows (`data-grid-virtualized`);
      // a grid that mounts everything sets none of them (aria-rows.ts, README `virtualize`).
      if (root.getAttribute("data-grid-virtualized") === "rows") {
        const headerRows = ownedBy(root, '[data-grid-part="header"] [role="row"]').filter(mounted);
        const h = headerRows.length;
        const colCount = columns.length + (rowHeader === "empty-selectable-cell" ? 1 : 0);
        const colShift = rowHeader === "empty-selectable-cell" ? 1 : 0;
        const rc = root.getAttribute("aria-rowcount");
        if (rc !== String(level.rows.length + h)) push(lv.aria, "aria-rowcount=" + rc + " want " + (level.rows.length + h));
        const cc = root.getAttribute("aria-colcount");
        if (cc !== String(colCount)) push(lv.aria, "aria-colcount=" + cc + " want " + colCount);
        headerRows.forEach((r, i) => {
          const v = r.getAttribute("aria-rowindex");
          if (v !== String(i + 1)) push(lv.aria, "header-row " + i + " aria-rowindex=" + v);
        });
        for (const r of domRows) {
          const id = r.getAttribute("data-row-id") ?? "";
          const i = displayedIndex.get(id);
          if (i === undefined) continue;
          const v = r.getAttribute("aria-rowindex");
          if (v !== String(h + i + 1)) push(lv.aria, id + " aria-rowindex=" + v + " want " + (h + i + 1));
          for (const c of cellsOf(r)) {
            const cid = c.getAttribute("data-col-id") ?? "";
            const j = colIndex.get(cid);
            if (j === undefined) continue;
            const cv = c.getAttribute("aria-colindex");
            if (cv !== String(j + 1 + colShift)) push(lv.aria, id + ":" + cid + " aria-colindex=" + cv + " want " + (j + 1 + colShift));
          }
        }
        for (const hc of headerCells) {
          const j = colIndex.get(hc.getAttribute("data-col-id") ?? "");
          if (j === undefined) continue;
          const cv = hc.getAttribute("aria-colindex");
          if (cv !== String(j + 1 + colShift)) push(lv.aria, "header:" + hc.getAttribute("data-col-id") + " aria-colindex=" + cv);
        }
      }
    }

    // --- totalHeightTrue: the body's height against the rows it stands for.
    const body = ownedBy(root, SEL.body)[0];
    if (body && tabular) {
      const childWraps = new Map<string, HTMLElement>();
      for (const r of domRows) {
        const id = r.getAttribute("data-row-id") ?? "";
        const isInBody = r.parentElement === body;
        if (isInBody) mem.rowHeights.set(id, r.getBoundingClientRect().height);
        let wrapH = 0;
        let found = false;
        for (let el = r.nextElementSibling; el; el = el.nextElementSibling) {
          if (el.matches(SEL.row)) break;
          if (el.matches(SEL.childLevel)) {
            found = true;
            childWraps.set(id, el as HTMLElement);
            wrapH += el.getBoundingClientRect().height;
          }
        }
        if (found) mem.wrapHeights.set(id, { height: wrapH, content: blockContent(id) });
      }
      // Rows of one kind (data, group, footer, ...) share a height far more
      // than rows of different kinds: a row never mounted counts at the
      // median of the measured rows of its own kind, and adds that kind's
      // spread to the tolerance.
      const measuredBy = new Map<string, number[]>();
      const unmeasuredBy = new Map<string, number>();
      let predicted = 0;
      let unmeasured = 0;
      let unknownBlocks = 0;
      const inBody = (rid: string) => {
        const el = findRowFast(domRows, rid);
        return el ? el.parentElement === body : true;
      };
      for (const r of level.rows) {
        if (r.kind === "footer" && !inBody(r.id)) continue;
        const hgt = mem.rowHeights.get(r.id);
        if (hgt === undefined) {
          unmeasured += 1;
          unmeasuredBy.set(r.kind, (unmeasuredBy.get(r.kind) ?? 0) + 1);
        } else {
          predicted += hgt;
          const list = measuredBy.get(r.kind);
          if (list) list.push(hgt);
          else measuredBy.set(r.kind, [hgt]);
        }
        if (r.expanded === true) {
          // A block never measured, or whose levels changed since it was
          // last mounted (a reload, a status band, rows added or removed),
          // has no known height: the level is not claimed.
          const w = mem.wrapHeights.get(r.id);
          if (w === undefined || w.content !== blockContent(r.id)) unknownBlocks += 1;
          else predicted += w.height;
        } else if (childWraps.has(r.id)) {
          predicted += mem.wrapHeights.get(r.id)?.height ?? 0;
        }
      }
      const all = Array.from(measuredBy.values()).reduce((a, l) => a.concat(l), [] as number[]).sort((a, b) => a - b);
      const estOf = (list: number[] | undefined): { est: number; spread: number } => {
        const l = list && list.length ? list.slice().sort((a, b) => a - b) : all;
        return {
          est: l.length ? l[Math.floor(l.length / 2)]! : 32,
          spread: l.length ? l[l.length - 1]! - l[0]! : 32,
        };
      };
      let unmeasuredSpread = 0;
      for (const [kind, n] of unmeasuredBy) {
        const k = estOf(measuredBy.get(kind));
        predicted += n * k.est;
        unmeasuredSpread += n * k.spread;
      }
      const bs = window.getComputedStyle(body);
      // Padding is kept: a design may use it as the spacer for rows it
      // leaves out, so it is part of the height that stands for rows.
      const bodyH =
        body.getBoundingClientRect().height -
        (Number.parseFloat(bs.borderTopWidth) || 0) - (Number.parseFloat(bs.borderBottomWidth) || 0);
      // Other things the grid puts in a body (an empty state, a status band)
      // are added as measured.
      let other = 0;
      for (const ch of Array.from(body.children)) {
        if (ch.matches(SEL.row) || ch.matches(SEL.childLevel)) continue;
        if (mounted(ch) && !isSpacerLike(ch)) other += ch.getBoundingClientRect().height;
      }
      lv.totalHeight = {
        body: Math.round(bodyH * 10) / 10,
        predicted: Math.round((predicted + other) * 10) / 10,
        tolerance: Math.round((2 + unmeasuredSpread) * 10) / 10,
        unmeasured,
        unknownBlocks,
      };
    }
  }

  // --- focus -----------------------------------------------------------
  const f = describeFocus(document);
  let fRow: string | null = null;
  let fCol: string | null = null;
  if (f.kind === "grid" && f.path !== null) {
    const r = rootByPath.get(f.path);
    const c = r ? ownedBy(r, SEL.cursorCell)[0] : undefined;
    if (c) {
      fRow = c.closest(SEL.row)?.getAttribute("data-row-id") ?? null;
      fCol = c.getAttribute("data-col-id");
    }
  }
  out.focus = { kind: f.kind, path: f.path, rowId: fRow, colId: fCol };

  // --- cursor ------------------------------------------------------------
  const cc = ix.cellCursor;
  const rcur = ix.rowCursor;
  const cpath = cc?.path ?? rcur?.path ?? null;
  const crow = cc?.rowId ?? rcur?.rowId ?? null;
  if (cpath && crow) {
    const root = rootByPath.get(cpath);
    const level = byPath.get(cpath);
    const row = root ? findRow(root, crow) : null;
    const el = row && cc ? findCell(row, cc.colId) : row;
    const frozen = level ? frozenOf(params, level.columns ?? [], level.rowHeaderColumn) : new Set<string>();
    const isFrozen = !!cc && frozen.has(cc.colId);
    let hidden: string | null = null;
    let detail = "";
    if (!el || !mounted(el)) hidden = "unmounted";
    else {
      const r = rectOf(el);
      let vleft = view.left;
      if (!isFrozen && frozen.size > 0 && row) vleft = Math.max(vleft, frozenRightOfRow(row, frozen));
      // A cell wider than the scrolling area (the box right of the frozen
      // columns) cannot be shown whole; the grid aligns its left edge to the
      // frozen edge, and that counts as in view (lane P6).
      // Such a cell then fills the scrolling area but not the viewport, so
      // the whole-viewport test below must not call it outside either.
      const alignedWide = !isFrozen && r.right - r.left > view.right - vleft + TOL && Math.abs(r.left - vleft) <= TOL;
      const okX = alignedWide || axisVisible(r.left, r.right, vleft, view.right);
      const okY = axisVisible(r.top, r.bottom, view.top, view.bottom);
      if (!okY || (!alignedWide && !axisVisible(r.left, r.right, view.left, view.right))) hidden = "outside";
      else if (!okX) hidden = "under-frozen";
      detail = [r.left, r.top, r.right, r.bottom].map(Math.round).join(",") + " in " + [vleft, view.top, view.right, view.bottom].map(Math.round).join(",");
    }
    out.cursor = {
      path: cpath, rowId: crow, colId: cc?.colId ?? null,
      mounted: !!el && mounted(el), hidden, frozen: isFrozen, detail,
    };
    if (level) {
      const columns = level.columns ?? [];
      const order = columns;
      const frozenList = columns.filter((c) => frozen.has(c));
      const lastFrozen = frozenList.length ? frozenList[frozenList.length - 1]! : null;
      const firstScrolling = lastFrozen ? (columns[columns.indexOf(lastFrozen) + 1] ?? null) : null;
      out.frozenEdge = frozen.size ? { path: cpath, lastFrozen, firstScrolling, columns: order } : null;
    }
  }

  // --- editor --------------------------------------------------------------
  const overlays = Array.from(document.querySelectorAll<HTMLElement>(SEL.editorOverlay));
  if (overlays.length > 0) {
    const ov = overlays[0]!;
    const root = ov.closest(SEL.root);
    const path = root ? pathOf(root) : null;
    const ed = path ? ix.perLevel[path]?.editing ?? null : null;
    const editorLevel = path ? byPath.get(path) : undefined;
    const input = ov.querySelector<HTMLInputElement>("input,textarea,[contenteditable]");
    let misaligned: string | null = null;
    let cellMounted = false;
    if (root && ed) {
      const row = findRow(root, ed.rowId);
      const cell = row ? findCell(row, ed.colId) : null;
      cellMounted = !!cell && mounted(cell);
      if (cell && cellMounted) {
        const a = ov.getBoundingClientRect();
        const b = cell.getBoundingClientRect();
        const d = [a.left - b.left, a.top - b.top, a.width - b.width, a.height - b.height];
        if (d.some((x) => Math.abs(x) > TOL)) misaligned = d.map(Math.round).join(",");
      }
    }
    out.editor = {
      open: true, path, rowId: ed?.rowId ?? null, colId: ed?.colId ?? null,
      value: input && "value" in input ? String(input.value).slice(0, 100) : null,
      misaligned, cellMounted,
      frozenColumn: !!ed && !!editorLevel &&
        frozenOf(params, editorLevel.columns ?? [], editorLevel.rowHeaderColumn).has(ed.colId),
    };
  }

  // --- anchor ------------------------------------------------------------
  let anchor: { rowId: string; top: number } | null = null;
  for (const root of roots) {
    for (const r of rowsOfLevel(root)) {
      if (!mounted(r)) continue;
      const rr = r.getBoundingClientRect();
      if (rr.top >= view.top - 0.5 && rr.bottom <= view.bottom + 0.5 && rr.height > 0) {
        if (!anchor || rr.top < anchor.top) anchor = { rowId: r.getAttribute("data-row-id") ?? "", top: rr.top };
        break;
      }
    }
  }
  const prev = mem.anchor;
  let nowTop: number | null = null;
  let stillDisplayed = false;
  if (prev) {
    for (const root of roots) {
      for (const r of rowsOfLevel(root)) {
        if (r.getAttribute("data-row-id") === prev.rowId && mounted(r)) nowTop = r.getBoundingClientRect().top;
      }
    }
    for (const l of levels) if (l.shown !== false && l.rows.some((r) => r.id === prev.rowId)) stillDisplayed = true;
  }
  out.anchor = {
    prevRowId: prev?.rowId ?? null,
    prevTop: prev ? Math.round(prev.top * 10) / 10 : null,
    nowTop: nowTop === null ? null : Math.round(nowTop * 10) / 10,
    stillDisplayed,
    levelChanged: !!prev && changedLevels.indexOf(prev.rowId.split("#")[0] ?? "") >= 0,
    rowId: anchor?.rowId ?? null,
  };
  mem.anchor = anchor;
  out.changedLevels = changedLevels;
  out.rowsChangedLevels = rowsChangedLevels;
  out.valuesChangedLevels = valuesChangedLevels;
  out.levelFacts = levelFacts;
  out.rootQueryLanded = rootQueryLanded;

  // --- copy ----------------------------------------------------------------
  const copies = (window as unknown as { __nuagridCopies?: number }).__nuagridCopies ?? 0;
  if (mem.copies >= 0 && copies > mem.copies) {
    // Judge the copy against the selection and the row order it was made
    // from (the fixture records them at copy time): with a REST source, a
    // sort can land after the copy and before this state.
    const at = (window as unknown as { __nuagridCopyContext?: { interaction: BridgeInteraction; levels: BridgeLevel[] } }).__nuagridCopyContext;
    const copyLevels = at ? new Map(at.levels.map((l) => [l.path, l] as [string, BridgeLevel])) : byPath;
    const copyIx = at ? at.interaction : ix;
    const copyPath = at ? (copyIx.cellCursor?.path ?? copyIx.rowCursor?.path ?? null) : cursorPath;
    out.copy = checkCopy(bridge, copyLevels, copyPath, copyIx, rootByPath, view, copies);
  }
  mem.copies = copies;

  // --- range marks across the frozen edge ------------------------------------
  if (cursorPath && params.frozen > 0) {
    const level = byPath.get(cursorPath);
    const sel = ix.perLevel[cursorPath]?.cellSelection;
    const root = rootByPath.get(cursorPath);
    if (level && sel && root) {
      const columns = level.columns ?? [];
      const frozen = frozenOf(params, columns, level.rowHeaderColumn);
      const ci = [columns.indexOf(sel.anchor.colId), columns.indexOf(sel.head.colId)];
      const ids = level.rows.map((r) => r.id);
      const ri = [ids.indexOf(sel.anchor.rowId), ids.indexOf(sel.head.rowId)];
      if (ci.every((x) => x >= 0) && ri.every((x) => x >= 0)) {
        const [c0, c1] = [Math.min(ci[0]!, ci[1]!), Math.max(ci[0]!, ci[1]!)];
        const [r0, r1] = [Math.min(ri[0]!, ri[1]!), Math.max(ri[0]!, ri[1]!)];
        const span = columns.slice(c0, c1 + 1);
        const crosses = span.some((c) => frozen.has(c)) && span.some((c) => !frozen.has(c));
        const offenders: string[] = [];
        if (crosses && !(r0 === r1 && c0 === c1)) {
          for (let i = r0; i <= r1; i++) {
            const row = findRow(root, ids[i]!);
            if (!row) continue;
            for (const cid of span) {
              const cell = findCell(row, cid);
              if (!cell) continue;
              const st = cell.getAttribute("data-cell-status");
              if (st !== "in-selection" && st !== "focus" && st !== "editing") push(offenders, ids[i] + ":" + cid + ":" + st);
            }
          }
        }
        out.rangeMarks = { crossesFrozenEdge: crosses, offenders };
      }
    }
  }

  return out as unknown as JSON;
}));

/** A short string hash (FNV-1a), for digests of row id lists. */
function digestOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + ":" + text.length;
}

function isSpacerLike(el: Element): boolean {
  // A designed window may add spacer elements to the body; they stand for
  // rows, so they are not "other" content.
  return !el.hasAttribute("data-grid-part") || el.getAttribute("data-grid-part") === "spacer";
}

function findRowFast(rows: HTMLElement[], rowId: string): HTMLElement | null {
  for (const r of rows) if (r.getAttribute("data-row-id") === rowId) return r;
  return null;
}

function checkCopy(
  bridge: Bridge,
  byPath: Map<string, BridgeLevel>,
  cursorPath: string | null,
  ix: BridgeInteraction,
  rootByPath: Map<string, HTMLElement>,
  view: Rect,
  seq: number,
): Out["copy"] {
  const text = bridge.lastCopy();
  if (!cursorPath || text === null) return { seq, checked: false, offscreenRows: 0, mismatches: [] };
  const level = byPath.get(cursorPath);
  if (!level) return { seq, checked: false, offscreenRows: 0, mismatches: [] };
  const sel = ix.perLevel[cursorPath]?.cellSelection;
  const cur = ix.cellCursor;
  const a = sel?.anchor ?? (cur ? { rowId: cur.rowId, colId: cur.colId } : null);
  const b = sel?.head ?? a;
  if (!a || !b) return { seq, checked: false, offscreenRows: 0, mismatches: [] };
  const columns = level.columns ?? [];
  const ids = level.rows.map((r) => r.id);
  const ri = [ids.indexOf(a.rowId), ids.indexOf(b.rowId)];
  const ci = [columns.indexOf(a.colId), columns.indexOf(b.colId)];
  if (ri.some((x) => x < 0) || ci.some((x) => x < 0)) return { seq, checked: false, offscreenRows: 0, mismatches: [] };
  const [r0, r1] = [Math.min(ri[0]!, ri[1]!), Math.max(ri[0]!, ri[1]!)];
  const [c0, c1] = [Math.min(ci[0]!, ci[1]!), Math.max(ci[0]!, ci[1]!)];
  if (text.indexOf('"') >= 0) return { seq, checked: false, offscreenRows: 0, mismatches: ["quoted copy: no claim"] };
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/).map((l) => l.split("\t"));
  const mismatches: string[] = [];
  if (lines.length !== r1 - r0 + 1) push(mismatches, "lines=" + lines.length + " want " + (r1 - r0 + 1));
  const root = rootByPath.get(cursorPath);
  let offscreenRows = 0;
  for (let i = r0; i <= r1; i++) {
    const row = level.rows[i]!;
    const el = root ? findRow(root, row.id) : null;
    const rr = el && mounted(el) ? el.getBoundingClientRect() : null;
    if (!rr || rr.bottom <= view.top || rr.top >= view.bottom) offscreenRows += 1;
    const line = lines[i - r0];
    if (!line) continue;
    if (line.length !== c1 - c0 + 1) {
      push(mismatches, row.id + ":fields=" + line.length + " want " + (c1 - c0 + 1));
      continue;
    }
    // Only data rows hold the values the copy stands for; structural rows
    // (opening, subtotal, closing, footer) are copied as the grid shows them.
    if (row.kind !== "data") continue;
    for (let j = c0; j <= c1; j++) {
      const cid = columns[j]!;
      const ok = copyAgrees(kindOf(cid), row.raw[cid], line[j - c0]!);
      if (ok === false) push(mismatches, row.id + ":" + cid + ":" + JSON.stringify(line[j - c0]) + " vs " + JSON.stringify(row.raw[cid]));
    }
  }
  return { seq, checked: true, offscreenRows, mismatches };
}

// ---------------------------------------------------------------------------

/**
 * Scroll actions since the previous state: the page counts `scroll` events
 * on the scroll element (`virtScrollWatch`), so a property can tell a state
 * reached by scrolling alone from one where something else also happened.
 */
export const scrollEvents = extract(guard("scrollEvents", 0, (state) => {
  const { document, window } = state;
  const w = window as unknown as { __nuagridVirtScrolls?: number; __nuagridVirtScrollWatch?: EventTarget };
  const { el, box } = scrollElement(document);
  const target: EventTarget = box ? el : window;
  if (w.__nuagridVirtScrollWatch !== target) {
    target.addEventListener("scroll", () => {
      w.__nuagridVirtScrolls = (w.__nuagridVirtScrolls ?? 0) + 1;
    }, { passive: true, capture: true });
    w.__nuagridVirtScrollWatch = target;
  }
  return w.__nuagridVirtScrolls ?? 0;
}));
