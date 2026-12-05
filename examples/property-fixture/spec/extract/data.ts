// Reader for the data-correctness rules (spec/properties/data.ts): one cell,
// `data`. It reads what the screen shows (cell texts), what the grid stores
// (the bridge's raw values) and, with `source=rest`, what the fake server
// holds (`window.__nuagridFixtureServer`, a test-only view the fixture's
// REST source sets), so the rules can hold one against another. It never
// predicts a value from the grid's own logic.
//
// Same rules as extract/core.ts: never throws (errors go to the action log
// and the "not ready" value is returned), digests not dumps. Two checks that
// would otherwise send every cell of the page each state are made here and
// only their failures are returned: display agreement (`displayBad`) and the
// server comparison (`server.bad`). Everything else is observations the
// rules judge in Boa.
//
// Page-side state (on `window`, so a reload clears it): the last edited
// cell, the previous state's window and raw values, the test page's write
// recorder position (`__nuagridHost.sourceWriteSeq()`), and per cell the
// writes since it last settled with the value seen before the first of them.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, cellsOfRow, colIdOf, levelRoots, pathOf, rootOf } from "../lib/dom.ts";
import { COLUMN_KIND, displayAgrees, sameValue } from "../lib/values.ts";
import { readPageSize } from "../../shared/scenario.ts";
import { levelRows } from "./core.ts";
import { readableRuntime } from "./debug.ts";

const KEY = "__nuagridSpecData";
/** Rows of the window, from its first row (a paste block is at most 12 rows). */
const WINDOW = 14;
const MAX_BAD = 5;
/** Display check: at most this many rendered rows per state. */
const MAX_DISPLAY_ROWS = 400;

export type Rejection = {
  /** "path\trowId\tcolId". */
  key: string;
  /** Writes of the cell since it last settled (1: only the rejected one). */
  writes: number;
  /** Stored value (JSON) in the state before the first of those writes; null when the row was not displayed then. */
  before: string | null;
  /** Stored value (JSON) now; null when the row is not displayed. */
  now: string | null;
  /** The fake server's value for the cell (JSON), or null without the server view or the row. */
  server: string | null;
};

export type DataSnap = {
  ready: boolean;
  tick: number;
  source: "memory" | "rest";
  latency: number;
  /**
   * The bridge reads a live runtime (`readableRuntime`, extract/debug.ts): a
   * disposed or faulted runtime reads as no bridge, so the rules that read
   * it are not judged on it.
   */
  bridge: boolean;
  /** The bridge's open editor: "path\trowId\tcolId", or null. */
  editing: string | null;
  /**
   * The open editor's cell, else the last cell edited in this document:
   * its key and its stored value as JSON (null when its row is not
   * displayed).
   */
  watch: { key: string; raw: string | null } | null;
  /**
   * Rows to watch for a paste: the cell cursor's level from the top of its
   * cell range (else the cursor row) onwards, in displayed order. Only
   * chooses which rows to observe; no rule predicts which of them a paste
   * changes.
   */
  win: { path: string; ids: string[] } | null;
  /** Raw values (JSON of the row's `raw`) of this and the previous state's window rows, by row id. */
  rawById: Record<string, string>;
  /** Cell texts (JSON of colId → text, cells being edited left out) of the same rows, by row id. */
  textById: Record<string, string>;
  /** Cells with `data-cell-write="pending"`, "path\trowId\tcolId", newline-joined. */
  pending: string;
  /** Cells with `data-cell-write="rejected"`, same format. */
  rejected: string;
  /** Cells whose text disagrees with their stored value: "rowId colId text | raw". */
  displayBad: string[];
  displayCells: number;
  /** Cells that went from pending to rejected in this state. */
  rejectedNow: Rejection[];
  /**
   * REST only: `quiet` when the server has no call in flight and no cell is
   * pending; `calls` counts server calls started; `bad` lists root rows and
   * cells where the grid and the server's store disagree.
   */
  server: { quiet: boolean; calls: number; bad: string[]; rows: number } | null;
};

type Write = { n: number; before: string | null };

type PageData = {
  tick: number;
  lastEdit: string | null;
  prevIds: string[];
  prevRaw: Record<string, Record<string, unknown>>;
  prevPending: Record<string, true>;
  /**
   * Per cell pending now, its value at the read before it was first seen
   * pending (the grid shows a write at once, pending until answered; the
   * recorder sees it only when its commit reaches the adapter, which waits
   * while another commit is out).
   */
  pendingBefore?: Record<string, string | null>;
  /** The test page's write recorder (`sourceWriteSeq`, src/host.ts) at the previous read. */
  seq: number;
  writes: Record<string, Write>;
};

function pageData(window: Window): PageData {
  const w = window as unknown as Record<string, PageData | undefined>;
  let s = w[KEY];
  if (!s) {
    s = { tick: 0, lastEdit: null, prevIds: [], prevRaw: {}, prevPending: {}, seq: 0, writes: {} };
    w[KEY] = s;
  }
  return s;
}

const NOT_READY: DataSnap = {
  ready: false, tick: 0, source: "memory", latency: 0, bridge: false, editing: null, watch: null, win: null,
  rawById: {}, textById: {}, pending: "", rejected: "", displayBad: [], displayCells: 0, rejectedNow: [], server: null,
};

type BRow = { id: string; kind: string; raw: Record<string, unknown> };
type BLevel = { path: string; status: string; filter: unknown; rows: BRow[] };
type Coord = { rowId: string; colId: string };
type Bridge = {
  levels(): BLevel[];
  interaction(): {
    cellCursor: { path: string; rowId: string; colId: string } | null;
    perLevel: Record<string, { cellSelection: { anchor: Coord; head: Coord } | null; editing: Coord | null }>;
  };
};
/** The test page's host handle (src/host.ts): its write recorder and row ids. */
type Host = {
  sourceWriteSeq(): number;
  sourceWritesSince(seq: number): ReadonlyArray<{ op: string; path: string; rowKey: string; colId: string | null }>;
  makeRowId(path: string, rowKey: string): string;
};
type Server = {
  calls(): number;
  inFlight(): number;
  rootRows(): Array<[string, Record<string, unknown>]>;
};

export const data = extract((state: State): JSON => {
  try {
    return compute(state) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor data: " + String(e));
    } catch {
      // nothing left to do
    }
    return NOT_READY as unknown as JSON;
  }
});

/** The row key of a row id `<path>#<kind>#<key>`. */
function keyOfRowId(id: string): string {
  const a = id.indexOf("#");
  const b = a < 0 ? -1 : id.indexOf("#", a + 1);
  return b < 0 ? id : id.slice(b + 1);
}

function json(v: unknown): string {
  return JSON.stringify(v === undefined ? null : v);
}

function compute(state: State): DataSnap {
  const { document, window } = state;
  const p = pageData(window);
  p.tick += 1;
  if (!document.body) return { ...NOT_READY, tick: p.tick };
  const params = new URLSearchParams(window.location.search);
  const source: DataSnap["source"] = params.get("source") === "rest" ? "rest" : "memory";
  const latency = Number(params.get("latency") || 0) || 0;
  const roots = levelRoots(document);
  const bridge = (window as unknown as { __nuagridDebug?: Bridge }).__nuagridDebug;

  // Write states from the DOM.
  const pending: string[] = [];
  const rejected: string[] = [];
  for (const c of Array.from(document.querySelectorAll<HTMLElement>("[data-cell-write]"))) {
    const cell = c.closest(SEL.cell) ?? c;
    const root = rootOf(cell);
    const key = (root ? pathOf(root) : "") + "\t" + (cell.closest(SEL.row)?.getAttribute("data-row-id") ?? "") + "\t" + (colIdOf(cell) ?? "");
    const w = c.getAttribute("data-cell-write");
    if (w === "pending") pending.push(key);
    else if (w === "rejected") rejected.push(key);
  }

  const base: DataSnap = {
    ...NOT_READY,
    rawById: {},
    textById: {},
    displayBad: [],
    rejectedNow: [],
    ready: roots.length > 0,
    tick: p.tick,
    source,
    latency,
    pending: pending.join("\n"),
    rejected: rejected.join("\n"),
  };
  if (!bridge || readableRuntime(window).state !== "live") return base;
  base.bridge = true;

  const levels = bridge.levels() || [];
  const byId: Record<string, BRow> = {};
  const levelByPath: Record<string, BLevel> = {};
  for (const l of levels) {
    levelByPath[l.path] = l;
    for (const r of l.rows || []) byId[r.id] = r;
  }
  const ix = bridge.interaction();

  // The open editor, and the last edited cell.
  let editing: string | null = null;
  for (const path of Object.keys(ix.perLevel || {})) {
    const e = ix.perLevel[path] && ix.perLevel[path].editing;
    if (e) {
      editing = path + "\t" + e.rowId + "\t" + e.colId;
      break;
    }
  }
  if (editing) p.lastEdit = editing;
  base.editing = editing;
  if (p.lastEdit) {
    const [, rowId, colId] = p.lastEdit.split("\t");
    const r = byId[rowId];
    base.watch = { key: p.lastEdit, raw: r ? json(r.raw[colId]) : null };
  }

  // The rows to watch for a paste.
  const ids: string[] = [];
  const cc = ix.cellCursor;
  if (cc && levelByPath[cc.path]) {
    const order = levelByPath[cc.path].rows.map((r) => r.id);
    const cs = ix.perLevel[cc.path] && ix.perLevel[cc.path].cellSelection;
    let start = order.indexOf(cc.rowId);
    if (cs) {
      const r1 = order.indexOf(cs.anchor.rowId), r2 = order.indexOf(cs.head.rowId);
      if (r1 >= 0 && r2 >= 0) start = Math.min(r1, r2);
    }
    if (start >= 0) {
      // Group rows (row grouping) hold aggregates of their members, not records.
      for (let i = start; i < Math.min(order.length, start + WINDOW); i++) if (order[i].indexOf("#group#") < 0) ids.push(order[i]);
      base.win = { path: cc.path, ids };
    }
  }

  // Rendered rows by id, for texts and the display check.
  const domRows: Record<string, HTMLElement> = {};
  for (const root of roots) {
    for (const row of levelRows(window, root)) domRows[row.getAttribute("data-row-id") ?? ""] = row;
  }
  const want = ids.concat(p.prevIds);
  if (base.watch) want.push(base.watch.key.split("\t")[1]);
  for (const id of want) {
    const r = byId[id];
    if (r) base.rawById[id] = JSON.stringify(r.raw);
    const row = domRows[id];
    if (row) {
      const texts: Record<string, string> = {};
      for (const cell of cellsOfRow(row)) {
        if (cell.getAttribute("data-cell-status") === "editing") continue;
        texts[colIdOf(cell) ?? ""] = cell.textContent ?? "";
      }
      base.textById[id] = JSON.stringify(texts);
    }
  }
  p.prevIds = ids;

  // Display agreement over the rendered rows.
  const displayBad: string[] = [];
  let checked = 0;
  let rowsSeen = 0;
  for (const id of Object.keys(domRows)) {
    if (++rowsSeen > MAX_DISPLAY_ROWS) break;
    const r = byId[id];
    // A group row (row grouping) shows its group's label and count, not a
    // record's values.
    if (!r || r.kind === "group") continue;
    for (const cell of cellsOfRow(domRows[id])) {
      if (cell.getAttribute("data-cell-status") === "editing") continue;
      const colId = colIdOf(cell) ?? "";
      const kind = COLUMN_KIND[colId];
      if (!kind || kind === "row-selection" || !(colId in r.raw)) continue;
      const flagEl = kind === "boolean" ? cell.querySelector("[data-value]") : null;
      const flag = flagEl ? flagEl.getAttribute("data-value") : null;
      const text = cell.textContent ?? "";
      checked++;
      if (!displayAgrees(kind, r.raw[colId], text, flag) && displayBad.length < MAX_BAD) {
        displayBad.push(r.id + " " + colId + " " + JSON.stringify(text) + " | " + JSON.stringify(r.raw[colId]) + (flag !== null ? " flag=" + flag : ""));
      }
    }
  }
  base.displayBad = displayBad;
  base.displayCells = checked;

  // REST: the fake server's view.
  const server = (window as unknown as { __nuagridFixtureServer?: Server }).__nuagridFixtureServer;
  const serverByKey: Record<string, Record<string, unknown>> = {};
  if (source === "rest" && server) {
    const quiet = server.inFlight() === 0 && pending.length === 0;
    const bad: string[] = [];
    const stored = server.rootRows();
    for (const [k, cols] of stored) serverByKey[k] = cols;
    const root = levels.find((l) => l.path.indexOf("/") < 0 && l.path.indexOf("#") < 0) ?? levels[0];
    let rows = 0;
    if (root) {
      const shown: Record<string, true> = {};
      for (const r of root.rows) {
        if (r.kind !== "data") continue;
        rows++;
        const k = keyOfRowId(r.id);
        shown[k] = true;
        const s = serverByKey[k];
        if (!s) {
          if (bad.length < MAX_BAD) bad.push("not on server: " + r.id);
          continue;
        }
        for (const colId of Object.keys(r.raw)) {
          if (COLUMN_KIND[colId] === "row-selection") continue;
          if (!sameValue(r.raw[colId], s[colId]) && bad.length < MAX_BAD) {
            bad.push(r.id + " " + colId + " grid " + JSON.stringify(r.raw[colId]) + " server " + JSON.stringify(s[colId] ?? null));
          }
        }
      }
      // The row set: with no filter and one page, every top-level server
      // row is displayed (a tree's children may be collapsed). Only while
      // the level is `ready`: after a failed refetch it keeps the rows of
      // its last good fetch, under an error band with Retry.
      const filtered = root.filter !== null && root.filter !== undefined && JSON.stringify(root.filter) !== "{}" && JSON.stringify(root.filter) !== "[]";
      const paged = readPageSize(params) !== null;
      if (!filtered && !paged && root.status === "ready") {
        for (const [k, cols] of stored) {
          const top = cols.parent_id === undefined || cols.parent_id === null;
          if (top && !shown[k] && bad.length < MAX_BAD) bad.push("server row not shown: " + k);
        }
      }
    }
    base.server = { quiet, calls: server.calls(), bad, rows };
  }

  // Rejections. A cell's writes are the changes to it the data source
  // received (the test page's recorder, `sourceWritesSince`, src/host.ts),
  // not the grid's events; the value before them is the one this reader saw
  // in the previous state, not anything the grid reports about itself. A
  // cell settles when it is no longer pending; one that went from pending to
  // rejected is reported with what was seen before its writes, now, and on
  // the server.
  const pendingNow: Record<string, true> = {};
  for (const k of pending) pendingNow[k] = true;
  const host = (window as unknown as { __nuagridHost: Host }).__nuagridHost;
  if (source === "rest") {
    const seq = host.sourceWriteSeq();
    const made = host.sourceWritesSince(p.seq);
    for (const x of made) {
      if (x.op !== "set" || x.colId === null) continue;
      const rowId = host.makeRowId(x.path, x.rowKey);
      const k = x.path + "\t" + rowId + "\t" + x.colId;
      const w = p.writes[k];
      if (w) w.n++;
      else {
        const prevRow = p.prevRaw[rowId];
        const before = p.pendingBefore && k in p.pendingBefore ? p.pendingBefore[k]! : prevRow ? json(prevRow[x.colId]) : null;
        p.writes[k] = { n: 1, before };
      }
    }
    // The recorder keeps only its latest writes: when some were dropped,
    // any pending cell may have been written more than once.
    if (seq - p.seq > made.length) {
      for (const k of pending) {
        const w = p.writes[k];
        if (w) w.n += 2;
        else p.writes[k] = { n: 2, before: null };
      }
    }
    p.seq = seq;
  }
  const rejectedSet: Record<string, true> = {};
  for (const k of rejected) rejectedSet[k] = true;
  for (const k of Object.keys(p.writes)) {
    if (pendingNow[k]) continue;
    if (rejectedSet[k] && p.prevPending[k]) {
      const [, rowId, colId] = k.split("\t");
      const r = byId[rowId];
      const s = serverByKey[keyOfRowId(rowId)];
      base.rejectedNow.push({
        key: k,
        writes: p.writes[k].n,
        before: p.writes[k].before,
        now: r ? json(r.raw[colId]) : null,
        server: s ? json(s[colId]) : null,
      });
    }
    delete p.writes[k];
  }
  // The value each cell had before it was first seen pending in its
  // current run of pending reads.
  const pendingBefore: Record<string, string | null> = {};
  for (const k of pending) {
    if (p.pendingBefore && k in p.pendingBefore) pendingBefore[k] = p.pendingBefore[k]!;
    else {
      const [, rowId, colId] = k.split("\t");
      const prevRow = p.prevRaw[rowId!];
      pendingBefore[k] = prevRow ? json(prevRow[colId!]) : null;
    }
  }
  p.pendingBefore = pendingBefore;
  p.prevPending = pendingNow;
  const prevRaw: Record<string, Record<string, unknown>> = {};
  for (const id of Object.keys(byId)) prevRaw[id] = byId[id].raw;
  p.prevRaw = prevRaw;
  return base;
}
