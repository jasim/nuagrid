// Kind of module: reader (extractors). One cell, `reAnchor`, read by the
// re-anchoring rules (spec/properties/re-anchoring.ts) and the actions that
// wait for a moment (lib/re-anchoring-actions.ts).
//
// What it reads, and what each part is worth as evidence:
// - The rows' order, kinds, ancestors, group members and level nesting come
//   from the screen: the previous state's DOM and the current one
//   (`aria-rowindex`, `aria-level`, `aria-expanded`, `data-row-kind`, and
//   the child-level wrapper that follows a parent row), through the helpers
//   in lib/re-anchoring-dom.ts, with the spec's own table of kinds a cursor
//   can land on. These give the expected landing, so a wrong landing in the
//   grid is a failure of the rules, not a thing the grid agrees with itself
//   about.
// - The cursor, the cell ranges and the stored row selection come from the
//   grid's model (`cursorManagerFor`, `controllerFor(...).getState()`
//   through `window.__nuagridHost`). They are the thing under test: the
//   rules ask where the grid put them. `bridgeCursorAgrees` and
//   `rowSelectionMatchesBridge` tie the model to the screen. Consistency
//   check, not a correctness check: no screen-only reader could name a
//   cell range or the stored selection of rows that are not mounted.
// - The rows a level displays now (the grid's list) say whether a row the
//   screen does not show is still in its level: a row off screen stays
//   mounted only while it holds the cursor or a range end, which is the
//   outcome under test, so mount state alone cannot say it (`rowFacts`).
//   They name no landing.
// - The model also supplies guards that only withhold a judgement: the
//   same displayed rows for the deletion-only test and the windowing guard
//   in lib/re-anchoring-dom.ts `walkFrom`, the schema's columns and the
//   columns whose activation starts on a click, a level's busy state, and
//   the root's grouping and snapshot. A wrong guard hides a case; it cannot
//   name a wrong landing.
// - Whether a range covers a cell (`shift.covers`) is decided by the
//   level's displayed order and schema columns: a consistency check.
// - Boundary outcomes (`landed`, `superseded`, ...) are the grid's own
//   `SourceLoadResult.kind`, recorded by src/paging-probe.ts around the
//   promise the page handed the grid. Consistency check: they only excuse
//   cursor moves and time the quiet rule. The fake server's fetch log
//   (`fetches[].boundarySeq`) shows a request was answered, not that the
//   grid took the rows, so there is no independent oracle for "landed".
//
// Same rules as extract/core.ts: never throws (errors go to the action log
// and the "not ready" value is returned), short JSON, page-side state is
// idempotent (one answer per captured state, by `pageSpecState().tick`).
// Page-side code never hands a callback to a browser method: extractors run
// in a forced debugger pause where such a callback never runs (README, "Spec
// structure and constraints").
//
// It keeps the previous state's per-level DOM rows, displayed order,
// cursor, ranges, selections, root grouping, root snapshot and boundary
// state on `window` (`__nuagridReAnchor`), and reports the before and after
// facts the rules need. It decides no rule: it reports the screen's
// landing, ancestors and members (computed by lib/re-anchoring-dom.ts), and
// the rules say which of them the cursor must be on, and which steps they
// judge. With paging it reads the paging probe's boundary calls
// (`window.__nuagridFixturePaging`, the source of the paging reader's
// `lastBoundary`).
//
// - `cur`: the cursor of the previous state and where it is now, with: its
//   level shown now (its root is on screen); its row's `state` (displayed,
//   hidden under a row that is collapsed now, left, or unknown when the
//   screen cannot say); whether its level changed by deletion only (the
//   rows now are a subset of the rows before, in the same relative order);
//   where a cursor goes if the row left (`landing`: the first row after it
//   in the old order that is on screen now and can hold the cursor, else
//   the last such before it, lib/re-anchoring-dom.ts `survivorNear`) and
//   whether the screen settles it (`landingKnown`); its nearest ancestor on
//   screen now; for a cursor in a child level, the
//   nearest ancestor row in a shown level with the same facts (`parent`: the
//   parent row while the child level is shown); for a group row, the first
//   data row the group held that is on screen now (`member`; `memberOpen`
//   when the screen cannot say); the levels above its level (`up`); whether
//   the root's grouping or page changed.
// - `ranges`: per level that had a cell range before and is still
//   registered, each end's `state` now and its nearest displayed ancestor,
//   deletion only, and the range now.
// - `loadSettled`: a level that was busy (extract/quiet.ts `levelBusy`) in
//   the previous state is not now, or is no longer registered: rows it
//   brought can move under a point the step's click was aimed at before
//   they landed.
// - `clickColumns`: per registered level that has any, the columns whose
//   own activation starts on a click (`activation.startsOn`), so a Shift-click
//   can be aimed at them (lib/re-anchoring-actions.ts).
// - `strays`: stored selected rows that are not displayed row-selectable
//   rows of their level (`selectedLeft`: rows selected before that are not
//   displayed now, for the reach rule). Consistency check: the grid's
//   stored selection against the grid's own displayed rows (a windowed
//   screen does not list every selected row).
// - `boundary`: the latest boundary call whose load the page handed the grid
//   (shared/paging-probe.ts `currentBoundaryCall`; the paging reader's `lastBoundary` is the latest call of any kind, a
//   declined one included): its outcome now and in the previous state;
//   whether the user's cursor is off the call's origin cell after a cursor
//   gesture (lib/re-anchoring-names.ts) moved it since the call was made (a
//   gesture back onto the origin, which a repeated request needs, clears
//   it); on the root now, the edge row a landing goes to (from the screen;
//   `edgeKnown` when the mounted rows reach that end); and whether the
//   root's snapshot changed while the same call stayed pending
//   (`rootChangedWhilePending`), and whether it is `ready` after that change
//   (`readyWhilePending`: an unrelated `ready`, race R11, which the fixture
//   publishes only with `boundaryDelay`).
// - `boundaryAge`: quiet-time age (extract/quiet.ts `failureAge`) of a
//   boundary call still pending while quiet, or of a cursor lost around a
//   pending call: cleared by no cursor gesture, while the root still had a
//   row it can land on, in a step where the call was pending before or is
//   pending now. `quietChecked`: the page was quiet in this state with a
//   current boundary call, so that check ran (the reach rule's evidence).
// - `shift`: for a `click:shift-cell` step, facts only: the clicked cell,
//   the previous cursor, whether that level had a range before and its
//   anchor, whether an editor was open before and is open now, the clicked
//   row's kind, whether the clicked column is the level's row-header column
//   (`schema.rowHeaderColumn`, where a press selects rows), whether the
//   column's own activation starts on a click, and which of the clicked
//   cell, the previous cursor cell and the previous range's anchor the range
//   now covers (`covers`). Which of them it must cover is the rule's.
//
// The paging probe keeps its last 30 boundary calls, declined ones
// included: a burst of declined requests can push a pending call out, and
// this reader then follows an older call or none.
//
// A new document or another runtime object starts with nothing kept.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { SHIFT_CELL_CLICK } from "../lib/action-names.ts";
import { pageActionLog } from "../lib/custom.ts";
import { actionOf } from "../lib/formulas.ts";
import { cursorGesture } from "../lib/re-anchoring-names.ts";
import {
  ancestorsOf, canHoldCursor, edgeOf, firstMember, rowOf, survivorNear, type DomLevel, type DomRow,
} from "../lib/re-anchoring-dom.ts";
import { levelRoots, ownedBy, parentRowOfLevel, pathOf } from "../lib/dom.ts";
import { currentBoundaryCall, type PagingBoundary, type PagingProbe } from "../../shared/paging-probe.ts";
import { levelRows, pageSpecState } from "./core.ts";
import { readableRuntime } from "./debug.ts";
import { failureAge, levelBusy, newFailureClock, quietNow, type FailureClock } from "./quiet.ts";

export type RaCoord = { path: string; rowId: string; colId: string | null };
export type RaRange = { anchor: { rowId: string; colId: string }; head: { rowId: string; colId: string } };

/** Facts about one row of the previous state in its level now. */
export type RaRowFacts = {
  path: string;
  rowId: string;
  /** Its kind on the previous screen (else now), "" when neither shows it. */
  kind: string;
  /** The level's root is on screen now. */
  shown: boolean;
  /**
   * Where the row is now (see `rowFacts`): "displayed" (on screen, or still
   * in the level's displayed rows off screen), "hidden" (its nearest ancestor
   * on screen is collapsed), "left", or "unknown" (the screen cannot say).
   */
  state: RowState;
  /** The level's rows changed by deletion only since the previous state (the grid's displayed rows; a guard). */
  deletionOnly: boolean;
  /** Where a cursor on the row goes if the row left (lib/re-anchoring-dom.ts `survivorNear`), null for none. */
  landing: string | null;
  /** The screen settles `landing`: no hole, no unmounted row that is still displayed. */
  landingKnown: boolean;
  /** Its nearest ancestor on screen now (itself when displayed), null when none or unknown. */
  ancestor: string | null;
};

export type RowState = "displayed" | "hidden" | "left" | "unknown";

export type RaCursor = {
  prev: RaCoord;
  now: RaCoord | null;
  row: RaRowFacts;
  /** For a cursor in a child level: the nearest row above it in a shown level (the parent row while the child level is shown). */
  parent: RaRowFacts | null;
  /** The cursor was on a group row: the first data row that group held which is on screen now. */
  member: string | null;
  /** The screen cannot say which row that is (the group was collapsed, or its rows were not all mounted). */
  memberOpen: boolean;
  /** The paths of the levels above the cursor's level, nearest first, from the previous screen; null when it did not show the level. */
  up: string[] | null;
  /** The root's grouping changed. */
  regrouped: boolean;
  /** The paged root's page changed. */
  pageTurned: boolean;
};

export type RaRangeFacts = {
  path: string;
  prev: RaRange;
  now: RaRange | null;
  deletionOnly: boolean;
  /** Each end's `RaRowFacts.state`. */
  anchor: RowState;
  head: RowState;
  /** Nearest displayed ancestor of each end (the end itself when displayed). */
  anchorTo: string | null;
  headTo: string | null;
};

export type RaBoundary = {
  seq: number;
  direction: string;
  settled: string | null;
  /** Its outcome in the previous state (null when it was not seen then). */
  settledBefore: string | null;
  /** A cursor gesture since the call moved the cursor, and it is not back on the call's origin cell. */
  userMoved: boolean;
  /** The root's edge row now, from the screen: first row that can hold the cursor for `after`, last for `before`. */
  edgeRow: string | null;
  /** The mounted rows reach that end of the root, so `edgeRow` is the edge. */
  edgeKnown: boolean;
  /** The root's snapshot changed in this step while the call was pending before and is pending now. */
  rootChangedWhilePending: boolean;
  /** As `rootChangedWhilePending`, with the root `ready` now: a snapshot that is not the load's own (R11). */
  readyWhilePending: boolean;
};

export type RaShift = {
  path: string;
  rowId: string;
  colId: string;
  /** The cursor in the previous state. */
  prev: RaCoord | null;
  /** The clicked level had a cell range in the previous state. */
  rangeBefore: boolean;
  /** That range's anchor (the end a Shift move keeps). */
  anchorBefore: RaCoord | null;
  editingBefore: boolean;
  editingAfter: boolean;
  /** The clicked row's kind on screen now, null when not shown. */
  rowKind: string | null;
  /** The clicked column is the level's row-header column (a press there selects rows). */
  rowHeader: boolean;
  /** The clicked column's own activation starts on a click. */
  startsOnClick: boolean;
  /** Which cells the range now covers: the clicked one, the previous cursor's, the previous range's anchor. */
  covers: { clicked: boolean; prevCursor: boolean; anchorBefore: boolean };
};

export type ReAnchor = {
  ready: boolean;
  mode: "cell" | "row" | null;
  /** The preset makes cell ranges. */
  ranges: boolean;
  cursor: RaCoord | null;
  moment: { cursor: boolean; range: boolean; selection: boolean; boundaryPending: boolean };
  cur: RaCursor | null;
  rangeFacts: RaRangeFacts[];
  loadSettled: boolean;
  clickColumns: Record<string, string[]>;
  strays: string[];
  selectedLeft: number;
  boundary: RaBoundary | null;
  boundaryAge: number;
  quietChecked: boolean;
  shift: RaShift | null;
};

const KEY = "__nuagridReAnchor";
const MAX = 5;
export const NOT_READY: ReAnchor = {
  ready: false, mode: null, ranges: false, cursor: null,
  moment: { cursor: false, range: false, selection: false, boundaryPending: false },
  cur: null, rangeFacts: [], loadSettled: false, clickColumns: {}, strays: [], selectedLeft: 0, boundary: null, boundaryAge: 0, quietChecked: false, shift: null,
};

/** A level as the grid's model has it now: guards and consistency checks only (see the header). */
type Level = {
  ids: string[];
  index: Record<string, number>;
  selectable: boolean[];
  columns: string[];
  /** Columns whose own activation starts on a click (`activation.startsOn`). */
  clickCols: string[];
  /** The level's source is busy (quiet.ts `levelBusy`). */
  busy: boolean;
};

type Memory = {
  rt: unknown;
  tick: number;
  out: ReAnchor | null;
  levels: Record<string, Level>;
  /** The screen's rows per level path. */
  dom: Record<string, DomLevel>;
  cursor: RaCoord | null;
  ranges: Record<string, RaRange>;
  selected: Record<string, string[]>;
  groupBy: string;
  page: number | null;
  /** The root source's snapshot object (compared by identity). */
  rootSnapshot: unknown;
  boundarySeq: number;
  boundarySettled: string | null;
  userMoved: boolean;
  lost: boolean;
  /** An editor was open. */
  editing: boolean;
  clock: FailureClock;
};

export const reAnchor = extract((state: State): JSON => {
  try {
    return compute(state) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor reAnchor: " + String(e));
    } catch {
      // nothing left to do
    }
    return NOT_READY as unknown as JSON;
  }
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The grid's model of each registered level now: displayed ids, selectable flags, columns, busy. Guards and consistency checks only. */
function readLevels(rt: any): Record<string, Level> {
  const out: Record<string, Level> = {};
  for (const level of rt.registeredLevels()) {
    let rows: any[] = [];
    try {
      rows = level.displayedRows().rows as any[];
    } catch {
      // A level leaving as it is read: no rows.
    }
    let busy = false;
    try {
      busy = levelBusy(level.data.state().status);
    } catch {
      // A level leaving as it is read: not busy.
    }
    const l: Level = { ids: [], index: {}, selectable: [], columns: [], clickCols: [], busy };
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const id = String(r.id);
      l.ids.push(id);
      l.index[id] = i;
      l.selectable.push(!!r.rowSelectable);
    }
    for (const c of level.schema.columns) {
      l.columns.push(String(c.id));
      if (c.activation && c.activation.startsOn.indexOf("click") >= 0) l.clickCols.push(String(c.id));
    }
    out[level.path] = l;
  }
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * What the screen shows of each level: the mounted rows with their place in
 * the level, kind, depth and expansion, and, for a child level, the row it
 * hangs from (the child-level wrapper follows its parent row).
 */
function readDom(document: Document, window: Window): Record<string, DomLevel> {
  const out: Record<string, DomLevel> = {};
  for (const root of levelRoots(document)) {
    const path = pathOf(root);
    const list = levelRows(window, root);
    const headers = ownedBy(root, '[data-grid-part="header"] [role="row"]').length;
    const rows: DomRow[] = list.map((r, i) => {
      const at = Number(r.getAttribute("aria-rowindex"));
      const open = r.getAttribute("aria-expanded");
      return {
        id: r.getAttribute("data-row-id") ?? "",
        kind: r.getAttribute("data-row-kind") ?? "",
        level: Number(r.getAttribute("aria-level") ?? 0) || 0,
        at: Number.isFinite(at) && r.hasAttribute("aria-rowindex") ? at : headers + i + 1,
        open: open === null ? null : open === "true",
      };
    });
    rows.sort((a, b) => a.at - b.at);
    const count = root.getAttribute("aria-rowcount");
    const parent = parentRowOfLevel(root);
    out[path] = {
      path, rows,
      first: headers + 1,
      last: count !== null && Number.isFinite(Number(count)) ? Number(count) : headers + rows.length,
      parentPath: parent ? parent.path : null,
      parentRowId: parent ? parent.rowId : null,
    };
  }
  return out;
}

/** The rows now are a subset of the rows before, in the same relative order (the grid's displayed rows: a guard). */
function deletionOnly(before: Level | undefined, now: Level | undefined): boolean {
  if (!before || !now) return false;
  let j = 0;
  for (const id of now.ids) {
    while (j < before.ids.length && before.ids[j] !== id) j++;
    if (j >= before.ids.length) return false;
    j++;
  }
  return true;
}

/**
 * Facts about one row of the previous screen on the screen now.
 *
 * Its state: a row on screen now, or still in its level's displayed rows
 * (the grid's list: whether an unmounted row is still in its level is not a
 * thing the screen shows, and a row off screen stays mounted only while it
 * holds the cursor or a range end, the very outcome under test), is
 * displayed. Otherwise the old screen's ancestors decide, nearest first: the
 * first one on screen now hid it if it is collapsed, else the row left. An
 * ancestor that is off screen yet still displayed, or ancestors the old
 * screen could not list (a hole), make it unknown, as does a level not on
 * screen now or a row the old screen did not show.
 */
function rowFacts(
  prevDom: Record<string, DomLevel>, dom: Record<string, DomLevel>,
  prevLevels: Record<string, Level>, levels: Record<string, Level>,
  path: string, rowId: string, cellMode: boolean,
): RaRowFacts {
  const b = prevDom[path];
  const n = dom[path];
  const model = levels[path];
  const stillDisplayed = (id: string): boolean => !!model && model.index[id] !== undefined;
  const oldRow = rowOf(b, rowId);
  const nowRow = rowOf(n, rowId);
  let state: RowState = "unknown";
  let ancestor: string | null = null;
  if (!n || !oldRow) {
    state = "unknown";
  } else if (nowRow || stillDisplayed(rowId)) {
    state = "displayed";
    ancestor = rowId;
  } else {
    const anc = ancestorsOf(b, rowId);
    state = anc.complete ? "left" : "unknown";
    for (const a of anc.ids) {
      const r = rowOf(n, a);
      if (r) {
        ancestor = a;
        state = r.open === false ? "hidden" : "left";
        break;
      }
      if (stillDisplayed(a)) {
        state = "unknown";
        break;
      }
    }
  }
  const ids = n ? new Set(n.rows.map((r) => r.id)) : null;
  const landing = survivorNear(b, rowId, ids, cellMode, stillDisplayed);
  return {
    path, rowId,
    kind: oldRow ? oldRow.kind : nowRow ? nowRow.kind : "",
    shown: !!n,
    state,
    deletionOnly: deletionOnly(prevLevels[path], model),
    landing: landing.to,
    landingKnown: landing.known,
    ancestor,
  };
}
/* eslint-disable @typescript-eslint/no-explicit-any */
function cursorNow(h: any, rt: any, cellMode: boolean): RaCoord | null {
  const cm = h.cursorManagerFor(rt);
  if (cellMode) {
    const c = cm.currentCellCursor();
    return c ? { path: String(c.path), rowId: String(c.rowId), colId: String(c.colId) } : null;
  }
  const r = cm.currentRowCursor();
  return r ? { path: String(r.path), rowId: String(r.rowId), colId: null } : null;
}

function same(a: RaCoord | null, b: RaCoord | null): boolean {
  if (!a || !b) return a === b;
  return a.path === b.path && a.rowId === b.rowId && a.colId === b.colId;
}

function compute(state: State): ReAnchor {
  const { window } = state;
  const h = (window as any).__nuagridHost;
  if (!h) return NOT_READY;
  const w = window as unknown as Record<string, Memory | undefined>;
  const mem = w[KEY] ?? (w[KEY] = {
    rt: null, tick: -1, out: null, levels: {}, dom: {}, cursor: null, ranges: {}, selected: {}, groupBy: "",
    page: null, rootSnapshot: null, boundarySeq: 0, boundarySettled: null, userMoved: false, lost: false, editing: false,
    clock: newFailureClock(),
  });
  const tick = pageSpecState(window).tick;
  if (mem.tick === tick && mem.out) return mem.out;

  const rt = h.runtime();
  // Not live: none, disposed or faulted (`readableRuntime`).
  const live = readableRuntime(window).runtime !== null;
  const fresh = rt !== mem.rt;
  if (fresh) {
    mem.rt = rt;
    mem.levels = {};
    mem.dom = {};
    mem.cursor = null;
    mem.ranges = {};
    mem.selected = {};
    mem.groupBy = "";
    mem.rootSnapshot = null;
    mem.lost = false;
    mem.editing = false;
  }
  if (!live) {
    mem.tick = tick;
    mem.out = NOT_READY;
    return NOT_READY;
  }

  const cellMode = !!rt.interaction && rt.interaction.mode === "cell-grid";
  const rangesOn = cellMode && !!rt.interaction.selectedCells && rt.interaction.selectedCells.kind === "range";
  const levels = readLevels(rt);
  const dom = readDom(window.document, window);
  const cursor = cursorNow(h, rt, cellMode);
  const action = actionOf(state.lastAction ?? null);

  // Ranges, stored selections and open editors now.
  const ranges: Record<string, RaRange> = {};
  const selected: Record<string, string[]> = {};
  let editingNow = false;
  for (const path of Object.keys(levels)) {
    let st: any = null;
    try {
      st = h.controllerFor(rt, path).getState();
    } catch {
      continue;
    }
    if (st && st.editing) editingNow = true;
    const cs = st && st.cellSelection;
    if (cs) {
      ranges[path] = {
        anchor: { rowId: String(cs.anchor.rowId), colId: String(cs.anchor.colId) },
        head: { rowId: String(cs.head.rowId), colId: String(cs.head.colId) },
      };
    }
    const rs = st && st.rowSelection;
    if (rs) {
      const ids: string[] = [];
      for (const id of rs as Iterable<unknown>) ids.push(String(id));
      selected[path] = ids;
    }
  }

  // Root grouping, snapshot and page.
  let groupBy = "";
  let rootSnapshot: unknown = null;
  let rootStatus = "";
  try {
    const g = rt.root.data.query && rt.root.data.query.group;
    groupBy = g ? JSON.stringify(g.current() ?? null) : "";
  } catch {
    groupBy = "";
  }
  try {
    const st = rt.root.data.state();
    rootSnapshot = st.snapshot ?? null;
    rootStatus = String(st.status);
  } catch {
    rootSnapshot = null;
  }
  const probe = (window as unknown as { __nuagridFixturePaging?: PagingProbe }).__nuagridFixturePaging;
  let page: number | null = null;
  try {
    const p = probe ? probe.pager() : null;
    page = p ? p.page : null;
  } catch {
    page = null;
  }

  // The cursor before and now.
  let cur: RaCursor | null = null;
  const prev = fresh ? null : mem.cursor;
  if (prev) {
    const facts = (path: string, rowId: string) => rowFacts(mem.dom, dom, mem.levels, levels, path, rowId, cellMode);
    const row = facts(prev.path, prev.rowId);
    // The levels above the cursor's, from the previous screen, and the
    // nearest row above it in a level that is on screen now. The bound only
    // stops a walk over a malformed nesting; no fixture shape is that deep.
    let parent: RaRowFacts | null = null;
    let up: string[] | null = mem.dom[prev.path] ? [] : null;
    let at = mem.dom[prev.path];
    for (let k = 0; k < 10 && at && at.parentPath !== null && at.parentRowId !== null; k++) {
      up!.push(at.parentPath);
      if (parent === null && dom[at.parentPath]) parent = facts(at.parentPath, at.parentRowId);
      at = mem.dom[at.parentPath];
    }
    // A group row's first data row that is on screen now; the grid's
    // displayed rows are a guard that withholds when they still list a
    // member the screen does not show.
    let member: string | null = null;
    let memberOpen = false;
    if (row.kind === "group") {
      const pl = levels[prev.path];
      const displayedNow = (id: string) => !!pl && pl.index[id] !== undefined;
      const now = dom[prev.path] ? new Set(dom[prev.path]!.rows.map((r) => r.id)) : null;
      const w = firstMember(mem.dom[prev.path], prev.rowId, now, displayedNow);
      member = w.to;
      memberOpen = w.open;
    }
    cur = {
      prev, now: cursor, row, parent, member, memberOpen, up,
      regrouped: groupBy !== mem.groupBy,
      pageTurned: page !== mem.page,
    };
  }

  // Ranges before, now.
  const rangeFacts: RaRangeFacts[] = [];
  if (!fresh) {
    for (const path of Object.keys(mem.ranges)) {
      if (!levels[path] || !dom[path]) continue;
      const pr = mem.ranges[path]!;
      const a = rowFacts(mem.dom, dom, mem.levels, levels, path, pr.anchor.rowId, cellMode);
      const hd = rowFacts(mem.dom, dom, mem.levels, levels, path, pr.head.rowId, cellMode);
      rangeFacts.push({
        path, prev: pr, now: ranges[path] ?? null, deletionOnly: a.deletionOnly,
        anchor: a.state, head: hd.state, anchorTo: a.ancestor, headTo: hd.ancestor,
      });
    }
  }

  // A level busy in the previous state that is not busy now, or gone.
  let loadSettled = false;
  if (!fresh) {
    for (const path of Object.keys(mem.levels)) {
      if (mem.levels[path]!.busy && !(levels[path] && levels[path]!.busy)) loadSettled = true;
    }
  }

  const clickColumns: Record<string, string[]> = {};
  for (const path of Object.keys(levels)) {
    if (levels[path]!.clickCols.length > 0) clickColumns[path] = levels[path]!.clickCols;
  }

  // Stored selection against the displayed rows.
  const strays: string[] = [];
  let selectedLeft = 0;
  for (const path of Object.keys(selected)) {
    const l = levels[path];
    for (const id of selected[path]!) {
      const i = l ? l.index[id] : undefined;
      if (i === undefined || !l!.selectable[i]) strays.push(id);
    }
  }
  if (!fresh) {
    for (const path of Object.keys(mem.selected)) {
      const l = levels[path];
      if (!l) continue;
      for (const id of mem.selected[path]!) if (l.index[id] === undefined) selectedLeft++;
    }
  }

  // Boundary loads.
  let boundary: RaBoundary | null = null;
  const q = quietNow(window);
  const failing: string[] = [];
  const lb: PagingBoundary | null = probe ? currentBoundaryCall(probe) : null;
  const rootPath = String(rt.root.path);
  const root = dom[rootPath];
  let rootLandable = false;
  if (root) for (const r of root.rows) if (canHoldCursor(r.kind, cellMode)) rootLandable = true;
  if (lb) {
    const isNew = lb.seq !== mem.boundarySeq;
    const pendingBefore = !isNew && mem.boundarySettled === "pending";
    const pendingNow = lb.settled === "pending";
    if (isNew) {
      mem.userMoved = false;
      mem.lost = false;
    } else if (cursorGesture(action) && !same(prev, cursor) && prev !== null) {
      const onOrigin = !!cursor && cursor.path === rootPath && cursor.rowId === lb.originRowId &&
        (lb.originColId === null || cursor.colId === lb.originColId);
      mem.userMoved = !onOrigin;
    }
    if (prev && !cursor && !cursorGesture(action) && rootLandable && (pendingBefore || pendingNow)) mem.lost = true;
    if (cursor) mem.lost = false;
    const edge = edgeOf(root, lb.direction, cellMode);
    const changedWhilePending = pendingBefore && pendingNow && rootSnapshot !== mem.rootSnapshot;
    boundary = {
      seq: lb.seq, direction: lb.direction, settled: lb.settled,
      settledBefore: isNew ? null : mem.boundarySettled,
      userMoved: mem.userMoved, edgeRow: edge.row, edgeKnown: edge.known,
      rootChangedWhilePending: changedWhilePending,
      readyWhilePending: changedWhilePending && rootStatus === "ready",
    };
    if (q.quiet) {
      if (pendingNow) failing.push("pending:" + lb.seq);
      if (mem.lost && rootLandable) failing.push("lost:" + lb.seq);
    }
    mem.boundarySeq = lb.seq;
    mem.boundarySettled = lb.settled;
  }
  const boundaryAge = failureAge(mem.clock, q.quiet, q.stamp, Date.now(), failing);
  const quietChecked = q.quiet && lb !== null;

  // A Shift-click on a cell (lib/actions.ts `click:shift-cell`): facts only.
  let shift: RaShift | null = null;
  if (action.kind === "Custom" && action.name === SHIFT_CELL_CLICK && cellMode) {
    const path = String(action.args[0]);
    const rowId = String(action.args[1]);
    const colId = String(action.args[2]);
    const l = levels[path];
    const pr = fresh ? null : mem.cursor;
    let rowHeader = false;
    const startsOnClick = !!l && l.clickCols.indexOf(colId) >= 0;
    try {
      const rhc = rt.level(path).schema.rowHeaderColumn;
      rowHeader = !!rhc && typeof rhc === "object" && String(rhc.column) === colId;
    } catch {
      // A level leaving as it is read.
    }
    const shownRow = rowOf(dom[path], rowId);
    const anchorBefore: RaCoord | null = !fresh && mem.ranges[path]
      ? { path, rowId: mem.ranges[path]!.anchor.rowId, colId: mem.ranges[path]!.anchor.colId }
      : null;
    // Whether the range now covers a cell of the clicked level, by the
    // level's displayed order and schema columns (the grid's model: see the
    // header, "cell ranges").
    const r = ranges[path];
    const inside = (c: RaCoord | null): boolean => {
      if (!r || !l || !c || c.path !== path) return false;
      const rows = [l.index[r.anchor.rowId], l.index[r.head.rowId]];
      const cols = [l.columns.indexOf(r.anchor.colId), l.columns.indexOf(r.head.colId)];
      const i = l.index[c.rowId];
      const j = c.colId === null ? -1 : l.columns.indexOf(c.colId);
      return i !== undefined && rows[0] !== undefined && rows[1] !== undefined && j >= 0 &&
        i >= Math.min(rows[0], rows[1]) && i <= Math.max(rows[0], rows[1]) && j >= Math.min(cols[0]!, cols[1]!) && j <= Math.max(cols[0]!, cols[1]!);
    };
    shift = {
      path, rowId, colId, prev: pr,
      rangeBefore: anchorBefore !== null,
      anchorBefore,
      editingBefore: mem.editing, editingAfter: editingNow,
      rowKind: shownRow ? shownRow.kind : null,
      rowHeader, startsOnClick,
      covers: { clicked: inside({ path, rowId, colId }), prevCursor: inside(pr), anchorBefore: inside(anchorBefore) },
    };
  }

  // Remember this state.
  const out: ReAnchor = {
    ready: true,
    mode: cellMode ? "cell" : "row",
    ranges: rangesOn,
    cursor,
    moment: {
      cursor: cursor !== null,
      range: Object.keys(ranges).length > 0,
      selection: Object.keys(selected).some((p) => selected[p]!.length > 0),
      boundaryPending: !!lb && lb.settled === "pending",
    },
    cur,
    rangeFacts: rangeFacts.slice(0, MAX),
    loadSettled,
    clickColumns,
    strays: strays.slice(0, MAX),
    selectedLeft,
    boundary,
    boundaryAge,
    quietChecked,
    shift,
  };
  mem.levels = levels;
  mem.dom = dom;
  mem.cursor = cursor;
  mem.ranges = ranges;
  mem.selected = selected;
  mem.groupBy = groupBy;
  mem.page = page;
  mem.rootSnapshot = rootSnapshot;
  mem.editing = editingNow;
  mem.tick = tick;
  mem.out = out;
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
