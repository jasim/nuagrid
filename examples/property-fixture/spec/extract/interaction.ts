// Extractor (readers; runs in the page): the `ix` cell for the interaction
// and cards rules (spec/properties/interaction.ts, properties/cards.ts). One
// JSON digest per state: the cursor cell and its text, focus, the rows in DOM
// order, each level's column order as drawn (`cols`) and in schema order
// (`schemaCols`), the test page's column plan (`plannedCols`), selected
// ranges and rows, a hash window of cells around the
// cursor (for paste bounds), the current edit with the value the source holds,
// pending cells and the cells the server refused but the screen does not mark
// (`refusedUnmarked`), saving inserts and the copy counters.
//
// Same rules as extract/core.ts: never throws (errors go to the action log
// and the "not ready" value is returned), digests not dumps (lists are sent
// as newline-joined strings, because every JSON value costs speed),
// page-side state is idempotent.
//
// Sources: the DOM the grid renders, the test page's URL (the scenario),
// shared/columns.json (column kinds), the test page's column plan
// (`__nuagridFixtureColumns`), the fixture's own ledgers (the insert
// log `__nuagridFixtureInserts`, the fake server `__nuagridFixtureServer`:
// its answer bound and its ledger, read once per state), the host handle
// `__nuagridHost` (the data source's values for a cell, the writes it
// received, and the runtime's identity) and the
// debug bridge (`__nuagridDebug`: level status, full ranges, `lastCopy`).
// The properties read the rest of the bridge through the `debug` cell; the
// copy counters below (`copies`, `copyText`, `roundTrip`) are read here
// because they must be read in the same state as each other.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, cellsOfRow, colIdOf, levelRoots, ownedBy, pathOf, rootOf } from "../lib/dom.ts";
import { levelFull, levelOrder, levelRows, type LevelOrder } from "./core.ts";
import { currentRuntimeId } from "./lifecycle.ts";
import { fixtureColumnsOf } from "./structure.ts";
import columnsJson from "../../shared/columns.json";
import extendedJson from "../../shared/extended-columns.json";
import { WIDE_COLUMNS } from "../lib/values.ts";
import { same } from "../lib/formulas.ts";
import { callsAnswerAtOnce } from "../../shared/scenario.ts";

const KEY = "__nuagridSpec07";
const MAX_RANGE_CELLS = 120;
const WINDOW_BEFORE = 2;
const WINDOW_AFTER = 16;

export type RangeDigest = {
  /** The `in-selection` cells plus the level's `focus`/`editing` cell form a full rectangle. */
  ok: boolean;
  /**
   * Rectangle in level row index and column index: the displayed order and
   * the schema column order (`levelOrder` in core.ts), which equal the DOM
   * indices when every row and column is mounted.
   */
  top: number;
  left: number;
  h: number;
  w: number;
  /** Column ids of the rectangle, comma-joined, left to right. */
  cols: string;
  /** Whether the level's cursor cell is inside the rectangle. */
  hasCursor: boolean;
  /** "rowId\tcolId\ttext" per cell of the rectangle (capped), newline-joined. */
  cells: string;
};

export type Ix = {
  ready: boolean;
  tick: number;
  /** An uncaught error happened in this document (after it the grid state is undefined; noUncaughtExceptions reports it). */
  crashed: boolean;
  /** "cell" or "row", from the `interaction` URL parameter. */
  mode: "cell" | "row";
  preset: string;
  presentation: "tabular" | "cards";
  shape: string;
  drafts: boolean;
  source: string;
  latency: number;
  /**
   * With `source=rest`, the longest a call can wait for its answer (the
   * server view's `worstAnswerDelay`, src/sources/rest.ts): null when a call
   * can hang for ever. 0 without the server view.
   */
  worstAnswerDelay: number | null;
  /** Every source call answers within its step (shared/scenario.ts `callsAnswerAtOnce`). */
  answersAtOnce: boolean;
  /** DOM focus: "grid" (a root), "editor" (inside an editor overlay), or "other". */
  focusKind: "grid" | "editor" | "other";
  focusPath: string | null;
  /**
   * The focused root has `data-active="true"` and holds the cursor: in
   * cell mode a cell with status `focus` (not `editing`) owned by that root;
   * in row mode a row with `data-row-active="true"` owned by it.
   */
  focusOk: boolean;
  editorKind: string | null;
  editorValue: string | null;
  /** The first `focus`/`editing` cell: "path\trowId\tcolId\tstatus", or null. */
  cur: string | null;
  curText: string | null;
  curKind: string | null;
  /** Number of cells with status `focus` or `editing` on the page. */
  curCount: number;
  /** Row-list cursor: the row id with `data-row-active="true"` in the focused level. */
  rowCur: string | null;
  /** Every row across the page in DOM order, all kinds, newline-joined. */
  seq: string;
  /** Per level path: column ids in rendered order (cards: title field first), comma-joined. */
  cols: Record<string, string>;
  /**
   * Per level path: column ids in schema order, comma-joined: the bridge's,
   * or in tabular without it the rendered order (tabular renders schema
   * order). Unset for a cards level without the bridge.
   */
  schemaCols: Record<string, string>;
  /**
   * Per level path: the column ids the test page built the level with
   * (its column plan, `__nuagridFixtureColumns`, src/schema.ts), comma-joined;
   * unset where the page has no plan. The fixture's input, not the grid's report.
   */
  plannedCols: Record<string, string>;
  /** Per level path: mounted rows. */
  rowCounts: Record<string, number>;
  /** Per level path: displayed rows, mounted or not (the bridge's count; the DOM's without it). */
  rowTotals: Record<string, number>;
  /**
   * Per level path: the bridge's status (`ready`, `loading`, `refreshing`,
   * ...); empty without the bridge. A level not `ready` may take a refetch
   * that changes its rows in any step.
   */
  levelStatus: Record<string, string>;
  ranges: Record<string, RangeDigest>;
  /** A row or column window is declared (lib/window.ts). */
  windowed: boolean;
  /**
   * Per level path with a range, the bridge's range (anchor to head) in
   * level row index and schema column index, mounted or not: what a copy
   * or paste covers when the screen shows only part of it. Null fields
   * when the bridge cannot place it.
   */
  fullRanges: Record<string, { top: number; left: number; h: number; w: number; cols: string; cursorInside: boolean }>;
  /**
   * Text hashes of the cursor level's mounted rows around the cursor (and
   * around a range's top), for the paste bounds: "rowId\tindex\tcol:h,col:h"
   * per row, newline-joined, where `index` is the row's level index and
   * each mounted cell is keyed by its column id; `start` is the level index
   * of the first row.
   */
  win: { path: string; start: number; rows: string } | null;
  /**
   * The last editor session: cell key "path\trowId\tcolId", the cell text
   * when it opened, and now. `sourceAtOpen` and `sourceNow` are what the data
   * source held for the cell then and now, read from the source through the
   * test page's bridge (`sourceValue`, src/host.ts), not from the grid; null
   * when the page has no bridge or the source has no such row.
   */
  edit: {
    key: string;
    textAtOpen: string;
    textNow: string | null;
    open: boolean;
    kind: string | null;
    sourceAtOpen: { v: JSON } | null;
    sourceNow: { v: JSON } | null;
    /** The source's value changed while the editor was open (both sides read, and different). */
    movedUnder: boolean;
  } | null;
  /** Cells with `data-cell-write="pending"`: "path\trowId\tcolId", newline-joined. */
  pending: string;
  /**
   * Per pending cell, the arrival tick of the latest grid write to it in the
   * fake server's ledger (0: none arrived yet); null off REST. A larger
   * value than before means the cell was written again.
   */
  writeArrival: Record<string, number> | null;
  /**
   * Per pending cell, the arrival tick of the latest grid commit (a write,
   * insert or remove; fetches go their own way) that went out ahead of the
   * cell's latest write: it arrived after that write was made (the data
   * source received it, src/host.ts's recorder) and before that write
   * arrived. 0 when none has. It grows each time a commit goes out ahead,
   * and stands still once the cell's own write has arrived. The design
   * keeps one commit in flight per data source, so a cell may wait one
   * answer per commit ahead of it; `writesSettle` restarts its window when
   * this changes. Null off REST.
   */
  writeAhead: Record<string, number> | null;
  /**
   * Root-level cells whose latest grid write the fake server refused and answered (its ledger),
   * that are on screen and show neither `data-cell-write="rejected"` (with `aria-invalid`) nor `pending`:
   * "path\trowId\tcolId". Empty off REST, under `reorder`, and for child levels (a child level's source,
   * and its marks, can be rebuilt by a collapse).
   */
  refusedUnmarked: string[];
  /** Editing cells in row mode, or on a column the fixture does not define (DOM facts). */
  editingBad: string[];
  /** Every editing cell, "path\trowId\tcolId"; the rules check row and column editability against the column files and the row kind. */
  editingCells: string[];
  /** How many times the grid has written to the clipboard on this page (the fixture's `__nuagridCopies`); -1 without it. */
  copies: number;
  /** The bridge's `lastCopy()`, read in the same state as `copies`; null without the bridge. */
  copyText: string | null;
  /** The `roundtrip` handler's last run (lib/07-extra.ts): runs so far, and whether the last one pasted. */
  roundTrip: { n: number; pasted: boolean };
  /** Per level path: row ids with `aria-selected="true"`, newline-joined. */
  selectedDom: Record<string, string>;
  /**
   * Draft rows whose insert the data source holds right now
   * (`window.__nuagridFixtureInserts`, status pending, this runtime only):
   * "path\tkey", newline-joined. The source's side of "saving", not the grid's.
   */
  sourceSaving: string;
};

// ---------------------------------------------------------------------------
// Parsers of the digests above, for the rules and action gates (pure, run in
// Bombadil's engine). Each format has its writer below and its parser here.

/** A cell position read from a digest; `status` is the cursor cell's `data-cell-status`. */
export type Coord = { path: string; rowId: string; colId: string; status: string };

/** `cur` ("path\trowId\tcolId\tstatus") parsed; null without a cursor cell. */
export function parseCur(s: string | null): Coord | null {
  if (!s) return null;
  const f = s.split("\t");
  return { path: f[0], rowId: f[1], colId: f[2], status: f[3] };
}

/** A newline-joined list digest as its items ("" is the empty list). */
export function lines(s: string): string[] {
  return s === "" ? [] : s.split("\n");
}

/**
 * `win` parsed: per mounted row its id, its level index and its cells' text
 * hashes by column id. Win lines are "rowId\tlevelIndex\tcol:hash,col:hash".
 */
export function winRows(win: NonNullable<Ix["win"]>): { id: string; idx: number; cells: Record<string, string> }[] {
  return lines(win.rows).map((l) => {
    const f = l.split("\t");
    const cells: Record<string, string> = {};
    const field = f[2] ?? "";
    for (const kv of field === "" ? [] : field.split(",")) {
      const k = kv.lastIndexOf(":");
      cells[kv.slice(0, k)] = kv.slice(k + 1);
    }
    return { id: f[0], idx: Number(f[1]), cells };
  });
}

type Page07 = {
  tick: number;
  crashed: boolean;
  listening: boolean;
  edit: { key: string; textAtOpen: string; kind: string | null; open: boolean; sourceAtOpen: { v: JSON } | null } | null;
  /**
   * For `writeAhead` (REST): the write recorder's position (`sourceWriteSeq`),
   * the fake server (`gen`) and its ledger tick at the previous read, and per
   * cell ("path\trowId\tcolId") the tick its latest write was made after.
   */
  made: { seq: number; gen: number; tick: number; after: Record<string, number>; from?: Record<string, number> };
};

type CellRead = (path: string, rowKey: string, colId: string) => { found: boolean; value: unknown };
type SourceBridge = { sourceValue?: CellRead; draftValue?: CellRead };

/** What the data source holds for the cell `key` ("path\trowId\tcolId"), through the test page's bridge. */
function sourceCell(window: Window, key: string): { v: JSON } | null {
  const h = (window as unknown as { __nuagridHost?: SourceBridge }).__nuagridHost;
  if (!h) return null;
  const [path, rowId, colId] = key.split("\t");
  // Row ids are `<path>#<kind>#<key>`. A data row lives in the data source;
  // a draft in the level's draft store until it is saved.
  const i = rowId.indexOf("#");
  const j = rowId.indexOf("#", i + 1);
  const kind = rowId.slice(i + 1, j);
  const read = kind === "data" ? h.sourceValue : kind === "phantom" ? h.draftValue : undefined;
  if (typeof read !== "function") return null;
  const r = read(path, rowId.slice(j + 1), colId);
  if (!r.found) return null;
  const v = r.value === undefined ? null : (JSON.parse(JSON.stringify(r.value)) as JSON);
  return { v };
}

/** Each level's bridge status by path; empty without the bridge. */
function bridgeStatus(window: Window): Record<string, string> {
  const out: Record<string, string> = {};
  const bridge = (window as unknown as { __nuagridDebug?: { levels(): Array<{ path: string; status: string }> } }).__nuagridDebug;
  if (!bridge) return out;
  for (const level of bridge.levels()) out[level.path] = String(level.status);
  return out;
}

function page07(window: Window): Page07 {
  const w = window as unknown as Record<string, Page07 | undefined>;
  let s = w[KEY];
  if (!s) {
    s = { tick: 0, edit: null, crashed: false, listening: false, made: { seq: 0, gen: 0, tick: 0, after: {} } };
    w[KEY] = s;
  }
  return s;
}

/** The current runtime's inserts the data source holds (`currentRuntimeId`, extract/lifecycle.ts). */
function sourceSaving(window: Window): string {
  const inserts = window.__nuagridFixtureInserts;
  if (!inserts) return "";
  const runtime = currentRuntimeId(window);
  return inserts.all().filter((r) => r.runtime === runtime && r.status === "pending").map((r) => r.path + "\t" + r.rowKey).join("\n");
}

const NOT_READY: Ix = {
  ready: false, tick: 0, crashed: false, mode: "cell", preset: "", presentation: "tabular", shape: "", drafts: false, source: "memory", latency: 0, worstAnswerDelay: 0, answersAtOnce: true,
  focusKind: "other", focusPath: null, focusOk: false, editorKind: null, editorValue: null,
  cur: null, curText: null, curKind: null, curCount: 0, rowCur: null, seq: "", cols: {}, schemaCols: {}, plannedCols: {}, rowCounts: {}, rowTotals: {}, levelStatus: {}, windowed: false, fullRanges: {}, ranges: {},
  win: null, edit: null, pending: "", writeArrival: null, writeAhead: null, refusedUnmarked: [], editingBad: [], editingCells: [], copies: -1, copyText: null,
  roundTrip: { n: 0, pasted: false }, selectedDom: {}, sourceSaving: "",
};

/** Column kind by column id (all levels share ids in the fixture). */
const KIND: Record<string, string> = (() => {
  const out: Record<string, string> = { [columnsJson.rowSelectionColumn]: "row-selection" };
  for (const level of Object.values(columnsJson.levels)) {
    for (const c of level.columns) out[c.id] = c.kind;
  }
  for (const c of extendedJson.columns) out[c.id] = c.kind;
  for (const [id, kind] of WIDE_COLUMNS) out[id] = kind;
  return out;
})();

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function text(el: Element | null | undefined): string {
  return el ? (el.textContent ?? "") : "";
}

function editorKindOf(a: Element): string {
  const tag = a.tagName.toLowerCase();
  const type = a.getAttribute("type");
  if (a.getAttribute("role") === "combobox") return "combobox";
  if (tag === "textarea") return "multiline";
  if (tag === "input" && type === "date") return "date";
  if (tag === "input") return "text";
  return tag;
}

export const ix = extract((state: State): JSON => {
  try {
    return compute(state) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor ix: " + String(e));
    } catch {
      // nothing left to do
    }
    return NOT_READY as unknown as JSON;
  }
});

type LedgerLite = {
  origin: string; kind: string; arrival: number; answer: number | null; outcome: string; levelKey: string; rowKey: string | null; colId: string | null;
};
type ServerLedgerView = {
  gen(): number;
  tick(): number;
  levelKey(path: string): string;
  ledger(since: number): LedgerLite[];
};
/** The test page's host handle (src/host.ts): its write recorder and row ids. */
type WriteRecorder = {
  sourceWriteSeq(): number;
  sourceWritesSince(seq: number): ReadonlyArray<{ op: string; path: string; rowKey: string; colId: string | null }>;
  makeRowId(path: string, rowKey: string): string;
};

/** The fake server's view on REST pages (src/sources/rest.ts), null on the in-memory source. */
function serverOf(window: Window, params: URLSearchParams): ServerLedgerView | null {
  if (params.get("source") !== "rest") return null;
  const server = (window as unknown as { __nuagridFixtureServer?: ServerLedgerView }).__nuagridFixtureServer;
  return server && typeof server.ledger === "function" ? server : null;
}

/**
 * Per cell ("levelKey\nrowKey\ncolId"), the grid's writes the server's
 * ledger (`ledger(0)`, src/sources/server-store.ts) holds: the latest
 * arrival, whether that write was refused and answered, and whether any
 * write to the cell is still unanswered. The ledger keeps only its latest
 * entries (`LEDGER_SIZE`): a refusal it has dropped is not judged, and a
 * pending cell whose latest write was dropped reads arrival 0, which
 * restarts `writesSettle`'s clock once.
 */
function gridWrites(ledger: readonly LedgerLite[]): Record<string, { arrival: number; refused: boolean; inFlight: boolean }> {
  const latest: Record<string, { arrival: number; refused: boolean; inFlight: boolean }> = {};
  for (const e of ledger) {
    if (e.origin !== "grid" || e.kind !== "write" || e.rowKey === null || e.colId === null) continue;
    const key = e.levelKey + "\n" + e.rowKey + "\n" + e.colId;
    const was = latest[key];
    latest[key] = { arrival: e.arrival, refused: e.outcome === "refused" && e.answer !== null, inFlight: e.outcome === "pending" || (!!was && was.inFlight) };
  }
  return latest;
}

/** The ledger key of a cell key "path\trowId\tcolId" (a data row), or null for another kind of row. */
function ledgerKeyOf(server: ServerLedgerView, cellKey: string): string | null {
  const [path, rowId, colId] = cellKey.split("\t");
  const i = rowId.indexOf("#");
  const j = rowId.indexOf("#", i + 1);
  if (i < 0 || j < 0 || rowId.slice(i + 1, j) !== "data") return null;
  return server.levelKey(path) + "\n" + rowId.slice(j + 1) + "\n" + colId;
}

/**
 * Per pending cell, the arrival tick of the latest grid write to it that the
 * server's ledger holds (0 when none has arrived yet). A
 * pending cell written again gets a later arrival: that is how
 * `writesSettle` knows the cell's clock restarts.
 */
function writeArrivals(server: ServerLedgerView, latest: ReturnType<typeof gridWrites>, pending: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of pending) {
    const k = ledgerKeyOf(server, key);
    out[key] = (k !== null && latest[k] ? latest[k].arrival : 0);
  }
  return out;
}

/**
 * Per pending cell, the `writeAhead` value (see `Ix`). The test page's
 * recorder (`sourceWritesSince`, src/host.ts) sees a write when its commit
 * reaches the data source's adapter, which is when it is made unless a
 * commit is out (one at a time per data source): then it waits its turn.
 * So per cell this keeps the server's tick at the read before the cell was
 * first seen pending in its current run of pending reads, or at the read
 * before its latest write reached the source when that is earlier, and
 * every commit that arrives after that tick and before the cell's first
 * write to arrive after it went out ahead of the cell's write. The ops of
 * one commit are separate ledger entries, so ops of the cell's own commit
 * that arrive before the cell's own count as ahead of it, and so do the
 * commits ahead of an earlier write to a cell still pending: that only
 * loosens the bound.
 */
function writeAheads(window: Window, p: Page07, server: ServerLedgerView, ledger: readonly LedgerLite[], pending: string[]): Record<string, number> {
  const host = (window as unknown as { __nuagridHost: WriteRecorder }).__nuagridHost;
  const gen = server.gen();
  const since = p.made.gen === gen ? p.made.tick : 0;
  for (const w of host.sourceWritesSince(p.made.seq)) {
    if (w.op === "set") p.made.after[w.path + "\t" + host.makeRowId(w.path, w.rowKey) + "\t" + w.colId] = since;
  }
  // Since when each cell has been pending (the read before it was first
  // seen pending), for a write made while a commit was out.
  const from: Record<string, number> = {};
  for (const key of pending) from[key] = p.made.from?.[key] ?? since;
  p.made.from = from;
  p.made.seq = host.sourceWriteSeq();
  p.made.gen = gen;
  p.made.tick = server.tick();
  const out: Record<string, number> = {};
  for (const key of pending) {
    const madeAfter = Math.min(p.made.after[key] ?? from[key]!, from[key]!);
    const own = ledgerKeyOf(server, key);
    let ahead = 0;
    for (const e of ledger) {
      if (e.arrival <= madeAfter || e.origin !== "grid" || e.kind === "fetch") continue;
      if (e.kind === "write" && e.levelKey + "\n" + e.rowKey + "\n" + e.colId === own) break;
      ahead = e.arrival;
    }
    out[key] = ahead;
  }
  return out;
}

/**
 * Independent oracle for `rejectedWritesMarked`: the fake server's ledger
 * says which cell writes it refused, and the data source's documented
 * contract (types.ts `CellWriteState`) says a rejected mark lasts until the
 * cell is written again. A root-level cell whose latest grid write (by
 * arrival) was refused and answered, with no write to it still in flight,
 * whose row is on screen and that shows neither a rejected nor a pending
 * mark, is listed. Not judged: off REST, with `reorder` (answers may
 * overtake), for child levels (a collapse rebuilds the level's source and
 * its marks), and the cell being edited.
 */
function refusedUnmarked(document: Document, params: URLSearchParams, server: ServerLedgerView, latest: ReturnType<typeof gridWrites>, rejected: string[], pending: string[]): string[] {
  if (Number(params.get("reorder") || 0) > 0) return [];
  const out: string[] = [];
  const marked = new Set(rejected.concat(pending));
  const editing = new Set(Array.from(document.querySelectorAll(SEL.cell + '[data-cell-status="editing"]')).map((c) => (c.closest(SEL.row)?.getAttribute("data-row-id") ?? "") + "\t" + (colIdOf(c) ?? "")));
  for (const root of levelRoots(document)) {
    const path = pathOf(root);
    if (path.indexOf(".") >= 0) continue;
    for (const row of ownedBy(root, SEL.row)) {
      const rowId = row.getAttribute("data-row-id") ?? "";
      for (const cell of cellsOfRow(row)) {
        const colId = colIdOf(cell) ?? "";
        const key = path + "\t" + rowId + "\t" + colId;
        const k = ledgerKeyOf(server, key);
        const w = k === null ? undefined : latest[k];
        if (!w || !w.refused || w.inFlight) continue;
        if (editing.has(rowId + "\t" + colId) || marked.has(key)) continue;
        if (out.length < 10) out.push(key);
      }
    }
  }
  return out;
}

function compute(state: State): Ix {
  const { document, window } = state;
  const p = page07(window);
  p.tick += 1;
  if (!p.listening) {
    p.listening = true;
    window.addEventListener("error", () => { p.crashed = true; });
  }
  if (!document.body) return { ...NOT_READY, tick: p.tick };
  const params = new URLSearchParams(window.location.search);
  const preset = params.get("interaction") || "CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION";
  const mode: "cell" | "row" = preset.indexOf("ROW_") === 0 ? "row" : "cell";
  const presentation = params.get("presentation") === "cards" ? "cards" : "tabular";

  const roots = levelRoots(document);
  const cols: Record<string, string> = {};
  const schemaCols: Record<string, string> = {};
  const plannedCols: Record<string, string> = {};
  const rowCounts: Record<string, number> = {};
  const rowTotals: Record<string, number> = {};
  const selectedDom: Record<string, string> = {};
  const orders = new Map<Element, LevelOrder>();
  for (const root of roots) {
    const path = pathOf(root);
    const list = levelRows(window, root);
    const order = levelOrder(window, root);
    orders.set(root, order);
    rowCounts[path] = list.length;
    rowTotals[path] = order.total;
    const planned = fixtureColumnsOf(window, path);
    if (planned) plannedCols[path] = planned.join(",");
    // Every row renders every column in the level's order, a footer too, so
    // the first row of any kind gives the rendered order. A tabular level
    // takes it from the bridge's schema order instead when it reports one:
    // under a column window a row mounts only some columns. The two are the
    // same list with every column mounted (`completeRows` checks the DOM
    // renders schema order). A card draws its fields in its own order (the
    // title first), so its schema order comes from the bridge alone.
    const first = list[0];
    if (order.cols && presentation === "tabular") {
      schemaCols[path] = order.cols.join(",");
      cols[path] = schemaCols[path];
    } else if (first) {
      cols[path] = cellsOfRow(first).map(colIdOf).join(",");
      if (presentation === "tabular") schemaCols[path] = cols[path];
      else {
        const full = levelFull(window, path);
        if (full && full.cols) schemaCols[path] = full.cols.join(",");
      }
    }
    const sel = list.filter((r) => r.getAttribute("aria-selected") === "true").map((r) => r.getAttribute("data-row-id") ?? "");
    if (sel.length) selectedDom[path] = sel.join("\n");
  }

  // Every row, page order. No kind is dropped: which kinds the keyboard
  // skips is the grid's rule (capabilities.ts), not something to restate.
  const seq: string[] = [];
  for (const r of Array.from(document.querySelectorAll(SEL.row))) {
    seq.push(r.getAttribute("data-row-id") ?? "");
  }

  // Cursor cells.
  const curCells = Array.from(document.querySelectorAll<HTMLElement>(SEL.cursorCell));
  const curCell = curCells[0] ?? null;
  const keyOf = (c: Element) => {
    const root = rootOf(c);
    return (root ? pathOf(root) : "") + "\t" + (c.closest(SEL.row)?.getAttribute("data-row-id") ?? "") + "\t" + (colIdOf(c) ?? "");
  };
  const cur = curCell ? keyOf(curCell) + "\t" + (curCell.getAttribute("data-cell-status") ?? "") : null;

  // Focus.
  const a = document.activeElement;
  let focusKind: Ix["focusKind"] = "other";
  let focusPath: string | null = null;
  let focusOk = false;
  let editorKind: string | null = null;
  let editorValue: string | null = null;
  let rowCur: string | null = null;
  if (a && a.closest(SEL.editorOverlay)) {
    focusKind = "editor";
    const r = rootOf(a);
    focusPath = r ? pathOf(r) : null;
    editorKind = editorKindOf(a);
    if ("value" in a) editorValue = String((a as HTMLInputElement).value).slice(0, 200);
  } else if (a && a.matches(SEL.root)) {
    focusKind = "grid";
    focusPath = pathOf(a);
    const active = a.getAttribute("data-active") === "true";
    if (mode === "cell") {
      focusOk = active && !!curCell && rootOf(curCell) === a && curCell.getAttribute("data-cell-status") === "focus";
    } else {
      const ar = ownedBy(a, SEL.row + '[data-row-active="true"]')[0];
      rowCur = ar ? ar.getAttribute("data-row-id") : null;
      focusOk = active && !!ar;
    }
  }

  // Ranges per level.
  const ranges: Record<string, RangeDigest> = {};
  const inSel = Array.from(document.querySelectorAll<HTMLElement>('[data-grid-part="cell"][data-cell-status="in-selection"]'));
  const byRoot = new Map<Element, HTMLElement[]>();
  for (const c of inSel) {
    const r = rootOf(c);
    if (!r) continue;
    let l = byRoot.get(r);
    if (!l) byRoot.set(r, (l = []));
    l.push(c);
  }
  for (const [root, list] of byRoot) {
    // Windowed (README, "Windowed rules"): rows and columns are placed by
    // their level index (`levelOrder`), and the rectangle is judged over the
    // mounted cells: the marked cells plus the cursor cell are exactly the
    // mounted cells inside their bounding rectangle. With every row and
    // column mounted that is the old claim (all h x w cells marked), and the
    // indices are the DOM's.
    const rowsL = levelRows(window, root);
    const order = orders.get(root) ?? levelOrder(window, root);
    const head = curCells.find((c) => rootOf(c) === root);
    const all = head ? list.concat([head]) : list;
    const coords = all.map((c) => {
      const row = c.closest(SEL.row) as HTMLElement;
      return { r: order.rowIndex(row), c: order.colIndex(c) };
    });
    let top = Infinity, left = Infinity, bottom = -1, right = -1;
    for (const k of coords) {
      top = Math.min(top, k.r); bottom = Math.max(bottom, k.r);
      left = Math.min(left, k.c); right = Math.max(right, k.c);
    }
    const seen = new Set(coords.map((k) => k.r + ":" + k.c));
    const h = bottom - top + 1, w = right - left + 1;
    // The mounted rows inside the rectangle, in order, and their mounted
    // cells inside it.
    const inRows = rowsL.filter((row) => {
      const i = order.rowIndex(row);
      return i >= top && i <= bottom;
    });
    const cellsIn = (row: Element) => cellsOfRow(row).filter((c) => {
      const j = order.colIndex(c);
      return j >= left && j <= right;
    });
    let mountedInside = 0;
    let allMarked = true;
    for (const row of inRows) {
      const ri = order.rowIndex(row);
      for (const c of cellsIn(row)) {
        mountedInside += 1;
        if (!seen.has(ri + ":" + order.colIndex(c))) allMarked = false;
      }
    }
    const full = !order.rowsWindowed && !order.colsWindowed;
    const ok = top >= 0 && left >= 0 && seen.size === all.length && allMarked && seen.size === mountedInside &&
      (!full || seen.size === h * w);
    const colIds = order.cols
      ? order.cols.slice(left, right + 1).join(",")
      : (inRows[0] ? cellsIn(inRows[0]) : []).map(colIdOf).join(",");
    const lines: string[] = [];
    if (ok) {
      for (const row of inRows) {
        if (lines.length >= MAX_RANGE_CELLS) break;
        const rid = row.getAttribute("data-row-id") ?? "";
        for (const c of cellsIn(row)) lines.push(rid + "\t" + (colIdOf(c) ?? "") + "\t" + text(c));
      }
    }
    ranges[pathOf(root)] = { ok, top, left, h, w, cols: colIds, hasCursor: !!head, cells: lines.join("\n") };
  }

  // The bridge's ranges, placed in the whole level.
  let windowed = false;
  const fullRanges: Ix["fullRanges"] = {};
  try {
    const bridge = (window as unknown as { __nuagridDebug?: { interaction(): { cellCursor: { path: string; rowId: string; colId: string } | null; perLevel: Record<string, { cellSelection?: { anchor: { rowId: string; colId: string }; head: { rowId: string; colId: string } } | null }> } } }).__nuagridDebug;
    const inter = bridge ? bridge.interaction() : null;
    for (const root of roots) {
      const path = pathOf(root);
      const full = levelFull(window, path);
      if (!full) continue;
      if (full.rowsWindowed || full.colsWindowed) windowed = true;
      const sel = inter && inter.perLevel[path] ? inter.perLevel[path].cellSelection : null;
      if (!sel || !full.cols) continue;
      const r0 = full.ids.indexOf(sel.anchor.rowId), r1 = full.ids.indexOf(sel.head.rowId);
      const c0 = full.cols.indexOf(sel.anchor.colId), c1 = full.cols.indexOf(sel.head.colId);
      if (r0 < 0 || r1 < 0 || c0 < 0 || c1 < 0) continue;
      const top = Math.min(r0, r1), left = Math.min(c0, c1);
      const h = Math.abs(r1 - r0) + 1, w = Math.abs(c1 - c0) + 1;
      const c = inter && inter.cellCursor && inter.cellCursor.path === path ? inter.cellCursor : null;
      const cr = c ? full.ids.indexOf(c.rowId) : -1, cc = c ? full.cols.indexOf(c.colId) : -1;
      const cursorInside = cr >= top && cr < top + h && cc >= left && cc < left + w;
      fullRanges[path] = { top, left, h, w, cols: full.cols.slice(left, left + w).join(","), cursorInside };
    }
  } catch (e) {
    pageActionLog(window).errors.push("extractor ix (fullRanges): " + String(e));
  }

  // Window of the cursor level, for paste bounds.
  let win: Ix["win"] = null;
  if (curCell && mode === "cell") {
    const root = rootOf(curCell);
    if (root) {
      // The mounted rows whose level index falls in the span around the
      // cursor (and the range's top), each with its level index and its
      // mounted cells keyed by column id. With every row mounted and in step
      // this is the old DOM-index span.
      const rowsL = levelRows(window, root);
      const order = orders.get(root) ?? levelOrder(window, root);
      const ci = order.rowIndex(curCell.closest(SEL.row) as HTMLElement);
      const rg = ranges[pathOf(root)];
      const from = Math.max(0, Math.min(ci, rg && rg.ok ? rg.top : ci) - WINDOW_BEFORE);
      const to = Math.max(ci, rg && rg.ok ? rg.top + rg.h : ci) + WINDOW_AFTER;
      const lines: string[] = [];
      for (const row of rowsL) {
        const i = order.rowIndex(row);
        if (i < from || i >= to) continue;
        // A group row's cells are its group's label and aggregates, which a
        // write to any member changes: not cells a paste or edit writes.
        if ((row.getAttribute("data-row-id") ?? "").indexOf("#group#") >= 0) continue;
        lines.push((row.getAttribute("data-row-id") ?? "") + "\t" + i + "\t" + cellsOfRow(row).map((c) => (colIdOf(c) ?? "") + ":" + hash(text(c))).join(","));
      }
      win = { path: pathOf(root), start: from, rows: lines.join("\n") };
    }
  }

  // Editor session.
  const editingCell = curCells.find((c) => c.getAttribute("data-cell-status") === "editing") ?? null;
  if (editingCell) {
    const key = keyOf(editingCell);
    // A new session when no editor was open in the previous state, or another cell is edited.
    if (!p.edit || p.edit.key !== key || !p.edit.open) {
      p.edit = { key, textAtOpen: text(editingCell), kind: null, open: true, sourceAtOpen: sourceCell(window, key) };
    }
    if (focusKind === "editor" && editorKind) p.edit.kind = editorKind;
  }
  let edit: Ix["edit"] = null;
  if (p.edit) {
    const [path, rowId, colId] = p.edit.key.split("\t");
    let now: string | null = null;
    for (const root of roots) {
      if (pathOf(root) !== path) continue;
      const row = levelRows(window, root).find((r) => r.getAttribute("data-row-id") === rowId);
      const c = row ? cellsOfRow(row).find((x) => colIdOf(x) === colId) : undefined;
      if (c) now = text(c);
    }
    const sourceNow = sourceCell(window, p.edit.key);
    edit = {
      key: p.edit.key,
      textAtOpen: p.edit.textAtOpen,
      textNow: now,
      open: !!editingCell && keyOf(editingCell) === p.edit.key,
      kind: p.edit.kind,
      sourceAtOpen: p.edit.sourceAtOpen,
      sourceNow,
      movedUnder: !!p.edit.sourceAtOpen && !!sourceNow && !same(p.edit.sourceAtOpen.v, sourceNow.v),
    };
    p.edit.open = edit.open;
    if (!editingCell && now === null) p.edit = null;
  }

  // Write states.
  const pending: string[] = [];
  const rejected: string[] = [];
  for (const c of Array.from(document.querySelectorAll<HTMLElement>("[data-cell-write]"))) {
    const cell = c.closest(SEL.cell) ?? c;
    const w = c.getAttribute("data-cell-write");
    if (w === "pending") pending.push(keyOf(cell));
    // A rejected mark counts only with its `aria-invalid` (the screen-reader half of the same mark).
    else if (w === "rejected" && (c.getAttribute("aria-invalid") === "true" || cell.getAttribute("aria-invalid") === "true")) rejected.push(keyOf(cell));
  }

  // Editors where none may be, by what the DOM says. Which columns and row
  // kinds take an edit is the grid's configuration; the rule reads it from
  // the bridge (`editorOnlyWhereEditable`).
  const editingBad: string[] = [];
  const editingCells: string[] = [];
  for (const c of curCells) {
    if (c.getAttribute("data-cell-status") !== "editing") continue;
    editingCells.push(keyOf(c));
    const kind = KIND[colIdOf(c) ?? ""];
    const row = c.closest(SEL.row);
    // A saving draft takes edits under the snapshot causal design (a set
    // queued behind its insert), so an editor on it is allowed.
    if (mode === "row" || kind === undefined) {
      editingBad.push(keyOf(c) + "\t" + (row?.getAttribute("data-row-kind") ?? ""));
    }
  }

  // Copies: the counter the fixture keeps and the text, read together.
  const pw = window as unknown as {
    __nuagridCopies?: number;
    __nuagridDebug?: { lastCopy(): string | null };
    __nuagridSpecRoundTrip?: { n: number; pasted: boolean };
  };
  const copies = typeof pw.__nuagridCopies === "number" ? pw.__nuagridCopies : -1;
  let copyText: string | null = null;
  try {
    copyText = pw.__nuagridDebug ? pw.__nuagridDebug.lastCopy() : null;
  } catch {
    copyText = null;
  }
  const rt = pw.__nuagridSpecRoundTrip;
  const roundTrip = rt ? { n: rt.n, pasted: rt.pasted } : { n: 0, pasted: false };
  // The server's own bound on a call's answer (src/sources/rest.ts).
  const server = (window as unknown as { __nuagridFixtureServer?: { worstAnswerDelay(): number | null } }).__nuagridFixtureServer;
  const worstAnswerDelay = server ? server.worstAnswerDelay() : 0;
  // The fake server's ledger, read once (REST only).
  const ledgerServer = serverOf(window, params);
  const ledger = ledgerServer ? ledgerServer.ledger(0) : [];
  const cellWrites = gridWrites(ledger);

  return {
    ready: roots.length > 0,
    tick: p.tick,
    crashed: p.crashed,
    mode,
    preset,
    presentation,
    shape: params.get("shape") || "flat",
    drafts: params.get("drafts") === "1",
    source: params.get("source") === "rest" ? "rest" : "memory",
    latency: Number(params.get("latency") || 0) || 0,
    worstAnswerDelay,
    answersAtOnce: callsAnswerAtOnce(params),
    focusKind,
    focusPath,
    focusOk,
    editorKind,
    editorValue,
    cur,
    curText: curCell ? text(curCell) : null,
    curKind: curCell ? KIND[colIdOf(curCell) ?? ""] ?? null : null,
    curCount: curCells.length,
    rowCur,
    seq: seq.join("\n"),
    cols,
    schemaCols,
    plannedCols,
    rowCounts,
    rowTotals,
    levelStatus: bridgeStatus(window),
    windowed,
    fullRanges,
    ranges,
    win,
    edit,
    pending: pending.join("\n"),
    writeArrival: ledgerServer ? writeArrivals(ledgerServer, cellWrites, pending) : null,
    writeAhead: ledgerServer ? writeAheads(window, p, ledgerServer, ledger, pending) : null,
    refusedUnmarked: ledgerServer ? refusedUnmarked(document, params, ledgerServer, cellWrites, rejected, pending) : [],
    editingBad,
    editingCells,
    copies,
    copyText,
    roundTrip,
    selectedDom,
    sourceSaving: sourceSaving(window),
  };
}
