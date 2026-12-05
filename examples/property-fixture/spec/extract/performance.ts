// Reader (extract/) for the speed rules (spec/properties/performance.ts): how
// much of the page changed and how much the grid redrew between two states.
// It imports the render-key format from packages/grid/testing/bridge-contract.ts,
// which the debug bridge also writes with: shared test code, not product
// logic (a format bug would show as keys that match no row, which makes
// `perfArrowKeyRendersOnlyChangedCells` stricter, not looser).
//
// Counts things, never times them, so results do not depend on the machine. One page-side object on `window`
// (`__nuagridPerf`), created lazily by the first call in a document, holds:
// - a MutationObserver on `document.body` whose callback records, between
//   two captures, the distinct mutated elements inside and outside grid
//   roots, the rows whose own DOM changed, and the row elements added and
//   removed (the observer lives here, so the test page needs no counting
//   code);
// - a WeakMap of row-element tags and the previous state's `rowId -> tag`
//   map, to see rows rebuilt from scratch (remounts);
// - the previous state's copy of the bridge's cumulative `renders()`, to
//   report redraws per state without calling `resetRenders()`, which
//   would disturb any other reader of the bridge;
// - capture-phase listeners for input events, so a state reports what kind
//   of input reached the page since the previous capture;
// - a call counter (the extractor must run exactly once per state).
//
// Bombadil captures one state per action, so "since the previous capture"
// is the cost of `lastAction`.
//
// Output is small numbers plus at most a few sample ids. The first call in a
// document reports `baseline: false` and null deltas: properties skip it.
// When the root level's root element changes (mount toggle) the tags and
// the render baseline restart, and the state reports `baseline: false`.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, cellsOfRow, levelRoots, rootOf } from "../lib/dom.ts";
import { cellRenderKey, parseCellRenderKey } from "../../../../packages/grid/testing/bridge-contract.ts";
import { levelRows } from "./core.ts";

const KEY = "__nuagridPerf";
const SAMPLE = 3;
/** Above this many distinct mutated elements, stop collecting (the count is then a floor). */
const MAX_TRACKED = 50000;

/**
 * The user-visible interaction state of a row and its cells: what a cursor
 * move, a range or a row selection changes. A row "changed state" between
 * two captures when any of these differs; the locality rules allow writes
 * and re-renders only there. Read from the rendered DOM (documented
 * attributes), never from the grid's internals.
 */
const ROW_STATE_ATTRS = ["data-row-active", "data-row-selected", "data-row-interaction-status"];
const CELL_STATE_ATTR = "data-cell-status";

type Renders = { rows: Record<string, number>; cells: Record<string, number> };

type PerfPage = {
  calls: number;
  observer: MutationObserver | null;
  /** Distinct mutated elements since the previous capture. */
  inside: Set<Node>;
  outside: Set<Node>;
  /** Row elements whose own DOM changed (attribute other than cell status, text, children). */
  touchedRows: Set<Element>;
  /** Row ids of rows whose cells flipped status only. */
  statusRows: Set<Element>;
  rowsAdded: number;
  rowsRemoved: number;
  /** `part:attribute` pairs seen on mutated elements inside rows, a few. */
  attrs: Set<string>;
  overflow: boolean;
  /** `data-cell-write` attribute records (a write going pending, confirmed or rejected). */
  writeFlips: number;
  tags: WeakMap<Element, number>;
  nextTag: number;
  /** Previous state's `rowId -> tag`; null before the first capture or after a reset. */
  prevRows: Map<string, number> | null;
  prevRootEl: Element | null;
  prevRenders: Renders | null;
  /** Previous state's `rowId -> state signature` (see `rowState`); null when there is no baseline. */
  prevState: Map<string, string> | null;
  /** Input events since the previous capture. */
  inputs: string[];
  inputCount: number;
  /**
   * Row ids whose element left the DOM in an earlier observer delivery and
   * has not come back. `away`: row ids, since the previous capture, that
   * came back in a later delivery than the one that took them out: a row
   * window moved away from them, and a later task (a frame, a key, a REST
   * answer) brought them back. The observer delivers once per task (React
   * renders a layout effect's update before the task ends), so a row taken
   * out and put back within one task is not away.
   */
  absent: Set<string>;
  away: Set<string>;
  /** Previous capture: busy, cells with a pending write, and the rows holding them. */
  prevBusy: boolean | null;
  prevPendingWrites: number | null;
  prevPendingRows: Set<string> | null;
  /** Rows whose pending write settled at the previous capture (see `settledRows`). */
  prevSettled: Set<string>;
};

function rowOf(node: Node): Element | null {
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return el ? el.closest(SEL.row) : null;
}

function countRows(node: Node): number {
  if (node.nodeType !== 1) return 0;
  const el = node as Element;
  return (el.matches(SEL.row) ? 1 : 0) + el.querySelectorAll(SEL.row).length;
}

function install(window: Window, document: Document): PerfPage {
  const p: PerfPage = {
    calls: 0,
    observer: null,
    inside: new Set(),
    outside: new Set(),
    touchedRows: new Set(),
    statusRows: new Set(),
    rowsAdded: 0,
    rowsRemoved: 0,
    attrs: new Set(),
    overflow: false,
    writeFlips: 0,
    tags: new WeakMap(),
    nextTag: 1,
    prevRows: null,
    prevRootEl: null,
    prevRenders: null,
    prevState: null,
    inputs: [],
    inputCount: 0,
    absent: new Set(),
    away: new Set(),
    prevBusy: null,
    prevPendingWrites: null,
    prevPendingRows: null,
    prevSettled: new Set(),
  };
  const eachRow = (n: Node, f: (id: string) => void) => {
    if (n.nodeType !== 1) return;
    const el = n as Element;
    if (el.matches(SEL.row)) f(el.getAttribute("data-row-id") ?? "");
    for (const r of Array.from(el.querySelectorAll(SEL.row))) f(r.getAttribute("data-row-id") ?? "");
  };
  const MO = (window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver;
  p.observer = new MO((records) => {
    // Rows taken out in this delivery and not put back in it.
    const removedNow = new Set<string>();
    try {
      track(records, removedNow);
    } finally {
      for (const id of removedNow) p.absent.add(id);
    }
  });
  function track(records: MutationRecord[], removedNow: Set<string>): void {
    for (const r of records) {
      if (p.inside.size + p.outside.size > MAX_TRACKED) {
        p.overflow = true;
        return;
      }
      const target = r.target;
      const el = target.nodeType === 1 ? (target as Element) : target.parentElement;
      const inGrid = !!el && !!rootOf(el);
      (inGrid ? p.inside : p.outside).add(el ?? target);
      const row = rowOf(target);
      if (r.type === "attributes") {
        if (r.attributeName === "data-cell-write") p.writeFlips += 1;
        const part = el ? el.getAttribute("data-grid-part") ?? el.tagName.toLowerCase() : "?";
        if (row) {
          if (p.attrs.size < 12) p.attrs.add(part + ":" + r.attributeName);
          const statusOnly = part === "cell" && r.attributeName === CELL_STATE_ATTR;
          (statusOnly ? p.statusRows : p.touchedRows).add(row);
        }
      } else if (r.type === "characterData") {
        if (row) p.touchedRows.add(row);
      } else {
        // childList: the target once; added and removed rows counted apart.
        if (row) p.touchedRows.add(row);
        r.removedNodes.forEach((n) => {
          p.rowsRemoved += countRows(n);
          eachRow(n, (id) => removedNow.add(id));
        });
        r.addedNodes.forEach((n) => {
          p.rowsAdded += countRows(n);
          eachRow(n, (id) => {
            if (p.absent.has(id) && !removedNow.has(id)) p.away.add(id);
            p.absent.delete(id);
            removedNow.delete(id);
          });
        });
      }
    }
  }
  p.observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  const kinds = ["keydown", "mousedown", "beforeinput", "paste", "copy", "wheel", "resize"];
  for (const kind of kinds) {
    window.addEventListener(
      kind,
      (e: Event) => {
        p.inputCount += 1;
        if (p.inputs.length < 6) {
          const k = e as KeyboardEvent;
          let label = kind;
          if (kind === "keydown") {
            const mods = (k.ctrlKey ? "Ctrl+" : "") + (k.metaKey ? "Meta+" : "") + (k.altKey ? "Alt+" : "") + (k.shiftKey ? "Shift+" : "");
            label = "key:" + mods + k.key + (e.isTrusted ? "" : "~");
          }
          p.inputs.push(label);
        }
      },
      { capture: true },
    );
  }
  (window as unknown as Record<string, PerfPage>)[KEY] = p;
  return p;
}

function bridgeRenders(window: Window): Renders | null {
  const bridge = (window as unknown as { __nuagridDebug?: { renders?: () => Renders } }).__nuagridDebug;
  if (!bridge || typeof bridge.renders !== "function") return null;
  return bridge.renders();
}

const CELL_SEP = "\u0001";
const PART_SEP = "\u0002";

/**
 * A row's interaction state: its `ROW_STATE_ATTRS`, then `colId=status` for
 * every element of the row (not of a nested row) carrying `data-cell-status`
 * (data cells and the row header).
 */
function rowState(row: Element): string {
  const own = ROW_STATE_ATTRS.map((a) => row.getAttribute(a) ?? "").join(",");
  const cells: string[] = [];
  for (const c of Array.from(row.querySelectorAll("[" + CELL_STATE_ATTR + "]"))) {
    if (c.closest(SEL.row) !== row) continue;
    const col = c.getAttribute("data-col-id") ?? c.getAttribute("role") ?? "";
    cells.push(col + "=" + (c.getAttribute(CELL_STATE_ATTR) ?? ""));
  }
  return own + PART_SEP + cells.join(CELL_SEP);
}

/** Column ids whose status differs between two `rowState` signatures. */
function changedCols(before: string, after: string): string[] {
  const parse = (sig: string) => {
    const m = new Map<string, string>();
    const cells = sig.split(PART_SEP)[1] ?? "";
    if (cells) for (const pair of cells.split(CELL_SEP)) {
      const i = pair.lastIndexOf("=");
      m.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return m;
  };
  const a = parse(before);
  const b = parse(after);
  const out: string[] = [];
  for (const [col, v] of b) if (a.get(col) !== v) out.push(col);
  for (const col of a.keys()) if (!b.has(col)) out.push(col);
  return out;
}

export type PerfSnapshot = {
  /** Extractor calls in this document, including this one. */
  calls: number;
  /** False on the first state of a document and after a mount toggle: no deltas. */
  baseline: boolean;
  /** The fixture's preset name (`interaction` query parameter, or the fixture default). */
  preset: string;
  source: string;
  /** A level was loading (status band) or busy (`aria-busy`) in this state. */
  busy: boolean;
  /** Cells per row, the largest over every rendered row of any kind, all mounted levels (from the DOM). */
  cols: number;
  /** Rows on screen, all levels. */
  rowCount: number;
  /** Row ids with `data-row-active="true"`, joined, for "the active row changed". */
  active: string;
  /** Rows with `data-row-phantom-state` (drafts). */
  drafts: number;
  /** An open popup (listbox, menu, dialog, cell popover). */
  popup: boolean;
  /** Cells with `data-cell-write="pending"` now. */
  pendingWrites: number;
  /** `data-cell-write` changes since the previous capture: a write settled or started (late REST work). */
  writeFlips: number | null;
  /**
   * Since the previous capture a level went from busy to idle, or the count
   * of pending writes dropped: work that ends here can re-render its rows
   * once more in the next state. False without a baseline.
   */
  settled: boolean;
  /**
   * The rows that settled, when the reader can name them: rows that held a
   * pending write at the previous capture and hold none now (at most a few
   * listed; the count is in the next state's `settledElsewhere`). Null when
   * a level went from busy to idle, whose rows it cannot name.
   */
  settledRows: string[] | null;
  /**
   * The part of `rowsWrittenElsewhere`, `rowsRenderedElsewhere` and
   * `cellRendersElsewhere` that falls on rows named in the previous state's
   * `settledRows` (null without a baseline).
   */
  settledElsewhere: { written: number; rendered: number; cells: number } | null;
  mutInside: number | null;
  mutOutside: number | null;
  /** Rows whose own DOM changed, and rows that only had a cell status flip. */
  rowsTouched: number | null;
  /**
   * The part of `rowsTouched` displayed in both states with the same element
   * (`rowRendersKept`'s rows). A row the step mounted is not counted, so the
   * grid's own index write on it (`aria-rowindex`) does not count as a change.
   */
  keptRowsTouched: number | null;
  rowsStatusOnly: number | null;
  rowsAdded: number | null;
  rowsRemoved: number | null;
  attrs: string;
  overflow: boolean;
  /** Row ids displayed in both states whose element changed, and a few of them. */
  remounted: number | null;
  /** Under a declared row window: rows rebuilt after a later task ran without them (not counted in `remounted`). */
  remountedAway: number | null;
  remountedIds: string[];
  /** Render deltas since the previous state, null without the bridge or a baseline. */
  rowRenders: number | null;
  cellRenders: number | null;
  /** The same, counting only rows (and cells of rows) displayed in both states with the same element. */
  rowRendersKept: number | null;
  rowsRenderedKept: number | null;
  cellRendersKept: number | null;
  renderedIds: string[];
  /**
   * Locality (null without a baseline): rows displayed in both states with
   * the same element whose interaction state (`rowState`) did not change,
   * but that had a DOM mutation (`rowsWrittenElsewhere`), re-rendered
   * (`rowsRenderedElsewhere`), or had a cell re-render
   * (`cellRendersElsewhere`, render-count fields null without the bridge).
   * `cellRendersUnchanged`: kept cells that re-rendered although their own
   * status did not change, in any row. `stateRows`: rows whose state changed.
   */
  stateRows: number | null;
  rowsWrittenElsewhere: number | null;
  rowsRenderedElsewhere: number | null;
  cellRendersElsewhere: number | null;
  cellRendersUnchanged: number | null;
  /** A few offenders for the locality fields: row ids, and cell keys. */
  elsewhereIds: string[];
  unchangedCells: string[];
  /** Input events since the previous capture: count and up to 6 labels (`key:Shift+ArrowDown`, `~` = untrusted). */
  inputCount: number | null;
  inputs: string;
  /** Cumulative Bombadil resource numbers, for trends only: no rule checks times. */
  scriptDuration: number;
  taskDuration: number;
};

const EMPTY: PerfSnapshot = {
  calls: 0, baseline: false, preset: "", source: "", busy: false, cols: 0, rowCount: 0, active: "", drafts: 0, popup: false, pendingWrites: 0, writeFlips: null,
  settled: false, settledRows: [], settledElsewhere: null,
  mutInside: null, mutOutside: null, rowsTouched: null, keptRowsTouched: null, rowsStatusOnly: null, rowsAdded: null, rowsRemoved: null, attrs: "", overflow: false,
  remounted: null, remountedAway: null, remountedIds: [], rowRenders: null, cellRenders: null, rowRendersKept: null, rowsRenderedKept: null, cellRendersKept: null,
  renderedIds: [], stateRows: null, rowsWrittenElsewhere: null, rowsRenderedElsewhere: null, cellRendersElsewhere: null,
  cellRendersUnchanged: null, elsewhereIds: [], unchangedCells: [], inputCount: null, inputs: "", scriptDuration: 0, taskDuration: 0,
};

function compute(state: State): PerfSnapshot {
  const { document, window } = state;
  if (!document.body) return EMPTY;
  const existing = (window as unknown as Record<string, PerfPage | undefined>)[KEY];
  const p = existing ?? install(window, document);
  p.calls += 1;
  const params = new URLSearchParams(window.location.search);
  const roots = levelRoots(document);
  const rootEl = roots[0] ?? null;

  // Rows on screen now, with their tags.
  const now = new Map<string, number>();
  const stateNow = new Map<string, string>();
  let cols = 0;
  for (const root of roots) {
    const list = levelRows(window, root);
    for (const row of list) {
      const id = row.getAttribute("data-row-id") ?? "";
      let tag = p.tags.get(row);
      if (tag === undefined) {
        tag = p.nextTag++;
        p.tags.set(row, tag);
      }
      now.set(id, tag);
      stateNow.set(id, rowState(row));
      // Every row kind the cursor can stand on (data, opening, closing,
      // subtotal, rollup, footer, draft) renders the level's columns, so
      // any row counts: a filter can leave no data row on screen.
      const n = cellsOfRow(row).length;
      if (n > cols) cols = n;
    }
  }

  let busy = false;
  for (const band of Array.from(document.querySelectorAll(SEL.levelStatus))) {
    if (band.getAttribute("data-grid-status") === "loading") busy = true;
  }
  for (const root of roots) {
    if (root.getAttribute("aria-busy") === "true" || root.getAttribute("data-grid-status") === "refreshing") busy = true;
  }
  const active = Array.from(document.querySelectorAll(SEL.row + '[data-row-active="true"]'))
    .map((r) => r.getAttribute("data-row-id") ?? "")
    .join(" ");
  const drafts = document.querySelectorAll(SEL.row + "[data-row-phantom-state]").length;
  const popup = document.querySelectorAll(SEL.popover).length > 0;
  const pendingCells = Array.from(document.querySelectorAll('[data-cell-write="pending"]'));
  const pendingWrites = pendingCells.length;
  const pendingRows = new Set<string>();
  for (const c of pendingCells) {
    const r = c.closest(SEL.row);
    if (r) pendingRows.add(r.getAttribute("data-row-id") ?? "");
  }

  // A baseline needs a previous capture in this document and the same root element.
  const remountedRoot = p.prevRootEl !== null && rootEl !== p.prevRootEl;
  const baseline = p.prevRows !== null && !remountedRoot && rootEl !== null;

  // Under a declared row window a row may leave the window and come back
  // within one step (a jump, then data landing that scrolls the anchor
  // back). That is a new element legitimately when a later task ran while
  // the row was out of the DOM (`away`). A row rebuilt within one task (a
  // window drawn wrong and corrected in the same update) is still a
  // remount.
  let rowsWindowed = false;
  try {
    const b = (window as unknown as { __nuagridDebug?: { windowing?: () => { rows?: boolean } } }).__nuagridDebug;
    rowsWindowed = !!b && typeof b.windowing === "function" && b.windowing().rows === true;
  } catch {
    rowsWindowed = false;
  }
  let remounted: number | null = null;
  let remountedAway: number | null = null;
  const remountedIds: string[] = [];
  const kept = new Set<string>();
  if (baseline && p.prevRows) {
    remounted = 0;
    remountedAway = 0;
    for (const [id, tag] of now) {
      const before = p.prevRows.get(id);
      if (before === undefined) continue;
      if (before === tag) {
        kept.add(id);
        continue;
      }
      if (rowsWindowed && p.away.has(id)) {
        remountedAway += 1;
        continue;
      }
      remounted += 1;
      if (remountedIds.length < SAMPLE) remountedIds.push(id);
    }
  }

  // Rows (displayed in both states) whose interaction state changed, and
  // their cells whose status changed, as `cellRenderKey`s.
  const changedRows = new Set<string>();
  const changedCells = new Set<string>();
  if (baseline && p.prevState) {
    for (const id of kept) {
      const was = p.prevState.get(id) ?? "";
      const is = stateNow.get(id) ?? "";
      if (was === is) continue;
      changedRows.add(id);
      for (const col of changedCols(was, is)) changedCells.add(cellRenderKey(id, col));
    }
  }
  const elsewhereIds: string[] = [];
  const unchangedCells: string[] = [];
  const noteElsewhere = (id: string) => {
    if (elsewhereIds.length < SAMPLE && elsewhereIds.indexOf(id) < 0) elsewhereIds.push(id);
  };
  // Settles: a level went from busy to idle (rows not named), or a row's
  // pending write settled (named). The next state counts the elsewhere work
  // that falls on the rows named at the previous capture (`p.prevSettled`).
  const levelSettled = baseline && p.prevBusy === true && !busy;
  const settledRowIds = new Set<string>();
  if (baseline && p.prevPendingRows) for (const id of p.prevPendingRows) if (!pendingRows.has(id)) settledRowIds.add(id);
  const settled = baseline && (levelSettled || settledRowIds.size > 0 || (p.prevPendingWrites ?? 0) > pendingWrites);
  const onSettled = { written: 0, rendered: 0, cells: 0 };
  let rowsWrittenElsewhere: number | null = null;
  if (baseline) {
    const written = new Set<string>();
    for (const r of Array.from(p.touchedRows).concat(Array.from(p.statusRows))) {
      if (!r.isConnected) continue;
      const id = r.getAttribute("data-row-id") ?? "";
      if (kept.has(id) && p.tags.get(r) === now.get(id) && !changedRows.has(id)) written.add(id);
    }
    rowsWrittenElsewhere = written.size;
    for (const id of written) {
      noteElsewhere(id);
      if (p.prevSettled.has(id)) onSettled.written += 1;
    }
  }

  // Render deltas from the bridge's cumulative maps.
  let renders: Renders | null = null;
  try {
    renders = bridgeRenders(window);
  } catch (e) {
    pageActionLog(window).errors.push("extractor perf (renders): " + String(e));
  }
  if (remountedRoot || !rootEl) p.prevRenders = null;
  let rowRenders: number | null = null;
  let cellRenders: number | null = null;
  let rowRendersKept: number | null = null;
  let rowsRenderedKept: number | null = null;
  let cellRendersKept: number | null = null;
  let rowsRenderedElsewhere: number | null = null;
  let cellRendersElsewhere: number | null = null;
  let cellRendersUnchanged: number | null = null;
  const renderedIds: string[] = [];
  if (renders && p.prevRenders && baseline) {
    rowRenders = 0;
    cellRenders = 0;
    rowRendersKept = 0;
    rowsRenderedKept = 0;
    cellRendersKept = 0;
    rowsRenderedElsewhere = 0;
    cellRendersElsewhere = 0;
    cellRendersUnchanged = 0;
    const prev = p.prevRenders;
    for (const id of Object.keys(renders.rows)) {
      const d = renders.rows[id] - (prev.rows[id] ?? 0);
      if (d <= 0) continue;
      rowRenders += d;
      if (kept.has(id)) {
        rowRendersKept += d;
        rowsRenderedKept += 1;
        if (renderedIds.length < SAMPLE) renderedIds.push(id);
        if (!changedRows.has(id)) {
          rowsRenderedElsewhere += 1;
          noteElsewhere(id);
          if (p.prevSettled.has(id)) onSettled.rendered += 1;
        }
      }
    }
    for (const key of Object.keys(renders.cells)) {
      const d = renders.cells[key] - (prev.cells[key] ?? 0);
      if (d <= 0) continue;
      cellRenders += d;
      const parsed = parseCellRenderKey(key);
      if (parsed === null || !kept.has(parsed.rowId)) continue;
      cellRendersKept += d;
      if (!changedRows.has(parsed.rowId)) {
        cellRendersElsewhere += d;
        noteElsewhere(parsed.rowId);
        if (p.prevSettled.has(parsed.rowId)) onSettled.cells += d;
      }
      if (!changedCells.has(key)) {
        cellRendersUnchanged += d;
        if (unchangedCells.length < SAMPLE) unchangedCells.push(key);
      }
    }
  }

  const touchedNow = Array.from(p.touchedRows).filter((r) => r.isConnected);
  const touched = touchedNow.length;
  const keptTouched = touchedNow.filter((r) => kept.has(r.getAttribute("data-row-id") ?? "")).length;
  const statusOnly = Array.from(p.statusRows).filter((r) => r.isConnected && !p.touchedRows.has(r)).length;
  const out: PerfSnapshot = {
    calls: p.calls,
    baseline,
    preset: params.get("interaction") || "CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION",
    source: params.get("source") === "rest" ? "rest" : "memory",
    busy,
    cols,
    rowCount: now.size,
    active,
    drafts,
    popup,
    pendingWrites,
    writeFlips: baseline ? p.writeFlips : null,
    settled,
    settledRows: levelSettled ? null : Array.from(settledRowIds).slice(0, SAMPLE),
    settledElsewhere: baseline ? onSettled : null,
    mutInside: baseline ? p.inside.size : null,
    mutOutside: baseline ? p.outside.size : null,
    rowsTouched: baseline ? touched : null,
    keptRowsTouched: baseline ? keptTouched : null,
    rowsStatusOnly: baseline ? statusOnly : null,
    rowsAdded: baseline ? p.rowsAdded : null,
    rowsRemoved: baseline ? p.rowsRemoved : null,
    attrs: Array.from(p.attrs).join(" "),
    overflow: p.overflow,
    remounted,
    remountedAway,
    remountedIds,
    rowRenders,
    cellRenders,
    rowRendersKept,
    rowsRenderedKept,
    cellRendersKept,
    renderedIds,
    stateRows: baseline ? changedRows.size : null,
    rowsWrittenElsewhere,
    rowsRenderedElsewhere,
    cellRendersElsewhere,
    cellRendersUnchanged,
    elsewhereIds,
    unchangedCells,
    inputCount: baseline ? p.inputCount : null,
    inputs: p.inputs.join(" "),
    scriptDuration: state.resources ? state.resources.script_duration : 0,
    taskDuration: state.resources ? state.resources.task_duration : 0,
  };

  // Reset the per-capture buffers and keep this state as the baseline.
  p.inside = new Set();
  p.outside = new Set();
  p.touchedRows = new Set();
  p.statusRows = new Set();
  p.rowsAdded = 0;
  p.rowsRemoved = 0;
  p.attrs = new Set();
  p.overflow = false;
  p.writeFlips = 0;
  p.inputs = [];
  p.inputCount = 0;
  p.away = new Set();
  p.prevRows = rootEl ? now : null;
  p.prevRootEl = rootEl;
  p.prevRenders = renders;
  p.prevState = rootEl ? stateNow : null;
  p.prevBusy = busy;
  p.prevPendingWrites = pendingWrites;
  p.prevPendingRows = pendingRows;
  p.prevSettled = settledRowIds;
  return out;
}

export const perf = extract((state: State): JSON => {
  try {
    return compute(state) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor perf: " + String(e));
    } catch {
      // nothing left to do
    }
    return EMPTY as unknown as JSON;
  }
});
