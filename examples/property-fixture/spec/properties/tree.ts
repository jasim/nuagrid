// Rules (properties/): trees (a tree column with chevrons) and nested tables
// (whole child tables under an expanded row). Used by the runnable specs
// `tree.ts`, `all.ts`, `lazy-tree.ts` and the scratch specs that break them.
//
// Rules in one line each. Every state: depths step by one, only expanded
// rows show children (a collapsed row or a leaf has none below it), expanded
// rows show them, sibling numbers run 1..n, chevrons match expansion,
// filter-context rows have and lead to matches, and the DOM matches the debug
// bridge's rows.
// Transitions: one toggle changes only its own subtree, collapse-then-expand
// restores the rows, the cursor is not lost, and the list and cell-grid keys
// expand, collapse and move as documented. Nested tables: present only under
// expanded rows, finish loading, stay mounted while refreshing, match the
// bridge.
//
// Oracles. The invariant rules read the screen (the DOM) and relate rows to
// each other (depth, neighbours, position numbers counted from indentation).
// Under a declared row window, which the page has unless `virtualize=0`
// (src/debug.ts), the transition rules (`treeLocalEffect`, `treeRoundTrip`,
// `treeCursorAfterCollapse`, the row-list key rules) compare the bridge's
// rows with the DOM's fields merged in for mounted rows (`fullView`): there
// they are consistency checks of the grid's model, and the screen is checked
// against the model by `treeBridgeAgreement`. `treeBridgeAgreement` and
// `childLevelsOnScreen` are consistency checks by design (the grid's model
// against its own DOM). Each such rule says so in its doc comment. With
// `virtualize=0` every rule reads the DOM alone, which is where a DOM edit
// proves them (scratch/06-tree-broken.ts, 12-bridge-tree-broken.ts,
// 19-tree-loosened.ts).
//
// Every rule reads the `tree` reader (extract/tree.ts), parsed once per
// state by `snapshot()`, plus the shared `cursor`, `focus` and `epoch`
// readers. Rules that use the peek-inside window pass when it is absent
// (`tree.bridge` is null exactly when `window.__nuagridDebug` is).
//
// Conventions: a row without `aria-level` ends the tree; "collapsed" means
// `aria-expanded="false"` and a leaf has no `aria-expanded`; only rows of
// one level root are compared with each other; a row's parent is the nearest
// shallower row above it.
//
// Transition rules compare a state with the one before it and accept
// "nothing changed". Changes with another cause (a filter result, a
// refetch, a reload, a committed edit) are reported as `other` and
// accepted only where the step shows that cause: a disruptive action, or an
// event in the peek-inside window's log that changes rows (`explained`).
// Known grid bugs are noted per rule ("known failure: ...").
//
// Facts about the configuration (the interaction config the grid runs with)
// and each child level's parent row come from the peek-inside window, not
// from the test page's column file, so the rules do not restate the input
// the grid is built from. Parentage within a tree comes from indentation,
// not from the bridge's `parentId`.
import { always, eventually, next, now, type Formula } from "@antithesishq/bombadil";
import { cursor, editor, epoch, focus } from "../extract/core.ts";
import { debug } from "../extract/debug.ts";
import { parentIndexes } from "../lib/tree-shape.ts";
import { tree } from "../extract/tree.ts";
import { colsWindowed, currentAction, levelWindow, rowsWindowed, type NormalAction } from "../lib/formulas.ts";
import { windowOffence } from "../lib/window.ts";
import { isHostExpansion } from "../lib/host-names.ts";
import { isFixtureActionName } from "../lib/action-names.ts";
import { isFixtureTestId } from "../lib/control-names.ts";

// ---------------------------------------------------------------------------
// Parsing

export type TreeRow = {
  /** Full row id. */
  id: string;
  /** `aria-level - 1`, null without `aria-level`. */
  d: number | null;
  /** `aria-expanded`: "t", "f", "" (absent). */
  e: string;
  n: number | null;
  p: number | null;
  ctx: boolean;
  chev: boolean;
  /** Tree cell `data-expanded` ("t", "f", ""), "-" with no tree cell. */
  tc: string;
  /** Expand cell `data-expanded` ("t", "f", ""), "-" with no expand cell. */
  ec: string;
  /** Child-level wrappers after the row: `R|path`, `B|status|path`, `_`. */
  wr: string[];
  /** Holds the row cursor (`data-row-interaction-status` cursor*). */
  cur: boolean;
  treeCol: string;
  /**
   * What the transition rules compare across states (`levelKey`). DOM
   * view: id, depth, `aria-expanded`, expand cell. Bridge view: id, depth,
   * the bridge's expansion.
   */
  key: string;
};

export type TreeLevel = {
  path: string;
  role: string;
  rows: TreeRow[];
  /** The leading rows with `aria-level`: the tree part of the level. */
  tree: TreeRow[];
  isTree: boolean;
  index: Record<string, number>;
  /**
   * The mounted rows are a window of the bridge's rows for this level
   * (lib/window.ts) and agree with them on depth and expansion; `at` is each
   * mounted row's index in the bridge's rows. Null without the bridge, or
   * while the DOM lags the bridge.
   */
  sync: { at: Record<string, number>; bridge: BridgeTreeLevel } | null;
};

export type BridgeTreeLevel = {
  path: string;
  status: string;
  shown: boolean | null;
  parent: { path: string; rowId: string } | null;
  rows: Array<{ id: string; d: number | null; e: string }>;
};

/** The peek-inside window's event log at a state: the last `seq` and the last few events. */
export type EventLog = { count: number; last: Array<{ seq?: number; type: string; payload: any }> };

export type CursorCell = { path: string; rowId: string; colId: string | null };

export type TreeSnap = {
  query: {
    interaction: string; source: string; latency: number; presentation: string; shape: string;
    /** Every source call answers within its step (shared/scenario.ts `callsAnswerAtOnce`). */
    answersAtOnce: boolean;
    /** From the bridge's `interactionConfig()`; null without it. */
    rowList: boolean | null; expansionKeys: boolean | null;
  };
  levels: TreeLevel[];
  byPath: Record<string, TreeLevel>;
  /**
   * The whole displayed order of each level with a root on screen: the DOM
   * levels themselves when no row window is declared, else each level's
   * bridge rows with the DOM's fields merged in for mounted rows
   * (`fullView`). The transition rules compare these across states, so a
   * scroll that mounts other rows is not a change.
   */
  full: TreeLevel[];
  fullByPath: Record<string, TreeLevel>;
  /** A row or column window is declared (lib/window.ts). */
  windowed: { rows: boolean; cols: boolean };
  bridge: BridgeTreeLevel[] | null;
  events: EventLog | null;
  cursorCell: CursorCell | null;
  focus: { kind: string; path: string | null };
};

function fullId(short: string, path: string): string {
  return short.charAt(0) === "=" ? short.slice(1) : path + "#" + short;
}

function numOrNull(s: string): number | null {
  return s === "" ? null : Number(s);
}

function parseLevel(raw: { path: string; role: string; rows: string }): TreeLevel {
  const rows: TreeRow[] = raw.rows === "" ? [] : raw.rows.split("\n").map((line) => {
    const f = line.split("\t");
    return {
      id: fullId(f[0], raw.path),
      d: numOrNull(f[1]),
      e: f[2],
      n: numOrNull(f[3]),
      p: numOrNull(f[4]),
      ctx: f[5] === "1",
      chev: f[6] === "1",
      tc: f[7],
      ec: f[8],
      wr: f[9] === "" ? [] : f[9].split(","),
      cur: f[10] === "1",
      treeCol: f[11] || "",
      key: "",
    };
  });
  for (const r of rows) r.key = r.id + "\t" + r.d + "\t" + r.e + "\t" + r.ec;
  const treeRows: TreeRow[] = [];
  for (const r of rows) {
    if (r.d === null) break;
    treeRows.push(r);
  }
  const index: Record<string, number> = {};
  rows.forEach((r, i) => { index[r.id] = i; });
  return { path: raw.path, role: raw.role, rows, tree: treeRows, isTree: treeRows.length > 0, index, sync: null };
}

/**
 * `l.sync`: the mounted rows form a window of the bridge's rows (the whole
 * list, with no row window declared), and each mounted row's depth and
 * expansion agree with the bridge's. While the DOM lags the bridge by a
 * state, `sync` is null and the invariant rules fall back to the DOM alone
 * (`treeRuns`).
 */
function syncOf(l: TreeLevel, b: BridgeTreeLevel | undefined, windowed: boolean): TreeLevel["sync"] {
  if (!b) return null;
  const w = levelWindow(l.path);
  const why = windowOffence(l.rows.map((r) => r.id), b.rows.map((r) => r.id), w ? w.pinnedRows : [], windowed);
  if (why !== null) return null;
  const at: Record<string, number> = {};
  b.rows.forEach((r, i) => { at[r.id] = i; });
  for (const x of l.rows) {
    if (!rowAgrees(l, x, b.rows[at[x.id]])) return null;
  }
  return { at, bridge: b };
}

/** A mounted row agrees with its bridge row: depth, and expansion (tree flag or expand cell). */
function rowAgrees(l: TreeLevel, x: TreeRow, y: { d: number | null; e: string }): boolean {
  if (x.d !== y.d) return false;
  if (l.isTree) {
    if (x.d !== null && (x.e === "t") !== (y.e === "t")) return false;
  } else if (x.ec === "t" || x.ec === "f") {
    if (x.ec !== y.e) return false;
  }
  return true;
}

/**
 * The whole displayed order of a level under a row window: the bridge's
 * rows, each with the DOM's fields when it is mounted. Depth and the tree
 * flag come from the bridge; the expand cell from the DOM when mounted, else
 * the bridge's expansion; the row cursor from the bridge. `key` uses only
 * bridge fields, so mounting or unmounting a row changes no key.
 */
function fullView(l: TreeLevel, b: BridgeTreeLevel, rowCursor: string | null): TreeLevel {
  const rows: TreeRow[] = b.rows.map((y) => {
    const i = l.index[y.id];
    const x = i === undefined ? null : l.rows[i];
    return {
      id: y.id,
      d: y.d,
      e: l.isTree ? y.e : x ? x.e : "",
      n: x ? x.n : null,
      p: x ? x.p : null,
      ctx: x ? x.ctx : false,
      chev: x ? x.chev : false,
      tc: x ? x.tc : "-",
      ec: x ? x.ec : l.isTree ? "-" : y.e,
      wr: x ? x.wr : [],
      cur: rowCursor !== null ? y.id === rowCursor : !!x && x.cur,
      treeCol: x ? x.treeCol : "",
      key: y.id + "\t" + y.d + "\t" + y.e,
    };
  });
  const treeRows: TreeRow[] = [];
  for (const r of rows) {
    if (r.d === null) break;
    treeRows.push(r);
  }
  const index: Record<string, number> = {};
  rows.forEach((r, i) => { index[r.id] = i; });
  return { path: l.path, role: l.role, rows, tree: treeRows, isTree: l.isTree, index, sync: null };
}

function parseBridge(raw: any): BridgeTreeLevel[] | null {
  if (!raw) return null;
  return (raw as any[]).map((l) => ({
    path: l.path,
    status: l.status,
    shown: l.shown,
    parent: l.parent,
    rows: l.rows === "" ? [] : String(l.rows).split("\n").map((line: string) => {
      const f = line.split("\t");
      return { id: fullId(f[0], l.path), d: numOrNull(f[1]), e: f[2] };
    }),
  }));
}

let memoRaw: unknown = undefined;
let memoCursor: unknown = undefined;
let memoFocus: unknown = undefined;
let memoDebug: unknown = undefined;
let memoSnap: TreeSnap | null = null;

/**
 * The current state's tree snapshot, parsed. Not exported: a top-level spec
 * re-exports this module with `export *`, and Bombadil refuses any export
 * that is not a property or an action generator.
 */
function snapshot(): TreeSnap {
  const raw = tree.current as any;
  const c = cursor.current as any;
  const f = focus.current as any;
  const dbg = debug.current as any;
  if (memoSnap && raw === memoRaw && c === memoCursor && f === memoFocus && dbg === memoDebug) return memoSnap;
  const levels: TreeLevel[] = ((raw && raw.levels) || []).map(parseLevel);
  const byPath: Record<string, TreeLevel> = {};
  for (const l of levels) byPath[l.path] = l;
  const bridge = parseBridge(raw && raw.bridge);
  const windowed = { rows: rowsWindowed(), cols: colsWindowed() };
  const bridgeByPath: Record<string, BridgeTreeLevel> = {};
  for (const b of bridge || []) bridgeByPath[b.path] = b;
  for (const l of levels) l.sync = syncOf(l, bridgeByPath[l.path], windowed.rows);
  let full = levels;
  let fullByPath = byPath;
  if (windowed.rows && bridge) {
    const rc = dbg && dbg.interaction && dbg.interaction.rowCursor ? dbg.interaction.rowCursor : null;
    full = levels.map((l) => {
      const b = bridgeByPath[l.path];
      return b ? fullView(l, b, rc && rc.path === l.path ? rc.rowId : null) : l;
    });
    fullByPath = {};
    for (const l of full) fullByPath[l.path] = l;
  }
  const snap: TreeSnap = {
    query: (raw && raw.query) || { interaction: "", source: "memory", latency: 0, answersAtOnce: true, presentation: "tabular", shape: "", rowList: null, expansionKeys: null },
    levels,
    byPath,
    full,
    fullByPath,
    windowed,
    bridge,
    events: dbg ? { count: Number(dbg.eventCount) || 0, last: Array.isArray(dbg.lastEvents) ? dbg.lastEvents : [] } : null,
    cursorCell: cursorCellOf(c),
    focus: { kind: (f && f.kind) || "body", path: (f && f.path) || null },
  };
  memoRaw = raw;
  memoCursor = c;
  memoFocus = f;
  memoDebug = dbg;
  memoSnap = snap;
  return snap;
}

let lastCursorRaw: unknown = undefined;
let lastCursorCell: CursorCell | null = null;

function cursorCellOf(c: any): CursorCell | null {
  if (c === lastCursorRaw) return lastCursorCell;
  let out: CursorCell | null = null;
  const cells = (c && c.cells) || [];
  // The `focus` cell is the cursor. An `editing` cell is the cursor only when
  // no cell has `focus`: an editor left open on a hidden or filtered-out row
  // (index row 02) keeps an `editing` cell while the cursor is elsewhere.
  for (const x of cells) {
    if (x.status === "focus") {
      out = { path: x.path, rowId: x.rowId, colId: x.colId };
      break;
    }
  }
  if (!out) {
    for (const x of cells) {
      if (x.status === "editing") {
        out = { path: x.path, rowId: x.rowId, colId: x.colId };
        break;
      }
    }
  }
  lastCursorRaw = c;
  lastCursorCell = out;
  return out;
}

// ---------------------------------------------------------------------------
// Helpers

/** A row-list preset: the bridge's config, else a `ROW_` preset name in the URL. */
function isRowList(s: TreeSnap): boolean {
  return s.query.rowList !== null ? s.query.rowList : s.query.interaction.indexOf("ROW_") === 0;
}

/**
 * The row-list keys expand and collapse: the config the grid runs with says
 * `activeRow.keyboard.expansion: "enabled"` (bridge). Without the bridge the
 * key rules do not apply.
 */
function rowListWithExpansion(s: TreeSnap): boolean {
  return s.query.rowList === true && s.query.expansionKeys === true;
}

/** The in-memory source without its latency: every call answers within its step. */
function isMemory(s: TreeSnap): boolean {
  return s.query.answersAtOnce;
}

/** The registered child levels whose parent is row `rowId` of level `path` (bridge). */
function childLevelsOf(s: TreeSnap, path: string, rowId: string): BridgeTreeLevel[] {
  return (s.bridge || []).filter((b) => !!b.parent && b.parent.path === path && b.parent.rowId === rowId);
}

/** The path a child-level wrapper names (`R|path`, `B|status|path`), or null for `_`. */
function wrapperPath(w: string): string | null {
  if (w.indexOf("R|") === 0) return w.slice(2);
  if (w.indexOf("B|") === 0) return w.slice(w.indexOf("|", 2) + 1);
  return null;
}

/**
 * The events that report a row change: a write answered or marked (`saved`,
 * `failed`, which replace `mutationCommitted`, `cellReconciled`,
 * `phantomRowCommitted` and `phantomRowCreateFailed` with the build) and a
 * load.
 */
const ROW_EVENTS = ["saved", "failed", "levelStatusChanged"];

/**
 * The events that report an expansion write, one per write, by the level's
 * kind: `treeExpansionChanged` on a tree level, `groupExpansionChanged` on a
 * grouped one (runtime README, "Tree and group expansion"). Each carries the
 * row's id (`null` for an expand- or collapse-all, which is a disruptive
 * action here).
 */
const EXPANSION_EVENTS = ["treeExpansionChanged", "groupExpansionChanged"];

/**
 * The events logged between `b` and `a`, or null when they cannot be known:
 * no bridge, or more events than the log's tail shows.
 */
function freshEvents(b: TreeSnap, a: TreeSnap): NonNullable<TreeSnap["events"]>["last"] | null {
  if (!b.events || !a.events) return null;
  const fresh = a.events.last.filter((e) => typeof e.seq === "number" && e.seq > b.events!.count);
  if (a.events.count - b.events.count > fresh.length) return null;
  return fresh;
}

/**
 * The step from `b` to `a` has a cause for row changes other than toggling
 * `toggled`: a disruptive action (filter, paste, reload, fixture control,
 * host expand-all), or an event logged in between that changes rows (a
 * committed or reconciled edit, a committed or failed draft, a status
 * change such as a refetch), an expansion of another row, or more events
 * than the log's tail shows. Without the bridge, every change counts as
 * explained (the rules cannot tell).
 */
function explained(b: TreeSnap, a: TreeSnap, act: NormalAction, toggled: string): boolean {
  if (isDisruptive(act)) return true;
  const fresh = freshEvents(b, a);
  if (fresh === null) return true;
  return fresh.some((e) =>
    ROW_EVENTS.indexOf(e.type) >= 0 ||
    (EXPANSION_EVENTS.indexOf(e.type) >= 0 && (!e.payload || e.payload.rowId !== toggled)));
}

/**
 * Whether a step in which several rows flipped has a flip with no cause
 * (`treeLocalEffect`). The runtime reports every expansion write once
 * (`EXPANSION_EVENTS`), so each flip needs its event; a disruptive action, a
 * logged row change or more events than the log's tail shows excuse the step.
 * Without the bridge nothing can be said.
 */
function flipsUnlogged(b: TreeSnap, a: TreeSnap, act: NormalAction, flips: Flip[]): boolean {
  if (isDisruptive(act)) return false;
  const fresh = freshEvents(b, a);
  if (fresh === null) return false;
  if (fresh.some((e) => ROW_EVENTS.indexOf(e.type) >= 0)) return false;
  return flips.some((f) => !fresh.some((e) => EXPANSION_EVENTS.indexOf(e.type) >= 0 && !!e.payload && e.payload.rowId === f.id));
}

/** Row ids, depths and flags of a level: what expansion changes. */
function levelKey(l: TreeLevel): string {
  return l.rows.map((r) => r.key).join("\n");
}

/** `levelKey` plus the row cursor. */
function levelKeyWithCursor(l: TreeLevel): string {
  return l.rows.map((r) => r.key + "\t" + (r.cur ? "c" : "")).join("\n");
}

type Flip = { id: string; from: string; to: string };

/** Rows present in both levels whose `aria-expanded` went from "t" to "f" or back. */
function treeFlips(b: TreeLevel, a: TreeLevel): Flip[] {
  const out: Flip[] = [];
  for (const r of b.rows) {
    const j = a.index[r.id];
    if (j === undefined) continue;
    const x = a.rows[j];
    if (r.e !== x.e && r.e !== "" && x.e !== "") out.push({ id: r.id, from: r.e, to: x.e });
  }
  return out;
}

/** Rows present in both whose expand cell went from "t" to "f" or back. */
function expandFlips(b: TreeLevel, a: TreeLevel): Flip[] {
  const out: Flip[] = [];
  for (const r of b.rows) {
    const j = a.index[r.id];
    if (j === undefined) continue;
    const x = a.rows[j];
    if ((r.ec === "t" || r.ec === "f") && (x.ec === "t" || x.ec === "f") && r.ec !== x.ec) {
      out.push({ id: r.id, from: r.ec, to: x.ec });
    }
  }
  return out;
}

/** The rows after `i` that are deeper than row `i`: its displayed subtree. */
function subtreeEnd(rows: TreeRow[], i: number): number {
  const d = rows[i].d as number;
  let j = i + 1;
  while (j < rows.length && rows[j].d !== null && (rows[j].d as number) > d) j++;
  return j;
}

function sameRow(x: TreeRow, y: TreeRow): boolean {
  return x.id === y.id && x.d === y.d && x.e === y.e;
}

/** The row cursor of a level (row-list), or null. */
function rowCursorOf(l: TreeLevel | undefined): TreeRow | null {
  if (!l) return null;
  for (const r of l.rows) if (r.cur) return r;
  return null;
}

/**
 * A transition over two consecutive states of the same document (a reload
 * or navigation passes). `check` may return a formula to wait a state.
 */
function treeStep(check: (b: TreeSnap, a: TreeSnap, act: NormalAction) => boolean | Formula): Formula {
  return always(() => {
    const b = snapshot();
    const eb = epoch.current;
    return next(() => (epoch.current !== eb ? true : check(b, snapshot(), currentAction())));
  });
}

function everyTreeLevel(check: (rows: TreeRow[], level: TreeLevel, s: TreeSnap) => boolean): () => boolean {
  return () => {
    const s = snapshot();
    for (const l of s.levels) {
      if (l.isTree && !check(l.tree, l, s)) return false;
    }
    return true;
  };
}

/**
 * A stretch of a level's mounted tree rows that is unbroken in the displayed
 * order. `top`: it starts at the level's first displayed row. `bottom`: it
 * ends at the last displayed tree row (nothing deeper can follow it).
 */
type TreeRun = { rows: TreeRow[]; top: boolean; bottom: boolean };

/**
 * The mounted tree rows of a level, cut where the window leaves rows out
 * (two mounted rows are neighbours only when their bridge indices differ by
 * one). With no row window declared and the DOM in step with the bridge,
 * that is one run, the whole tree: exactly the list the rules read before.
 * While the DOM lags the bridge (`sync` null) the rules read the DOM alone,
 * as before, or skip the state under a row window. Without the bridge: the
 * DOM alone.
 */
function treeRuns(l: TreeLevel, s: TreeSnap): TreeRun[] | null {
  if (!s.bridge) return [{ rows: l.tree, top: true, bottom: true }];
  if (!l.sync) return s.windowed.rows ? null : [{ rows: l.tree, top: true, bottom: true }];
  const { at, bridge } = l.sync;
  const runs: TreeRun[] = [];
  let cur: TreeRow[] = [];
  const close = () => {
    if (cur.length === 0) return;
    const after = bridge.rows[at[cur[cur.length - 1].id] + 1];
    runs.push({ rows: cur, top: at[cur[0].id] === 0, bottom: !after || after.d === null });
    cur = [];
  };
  for (const r of l.tree) {
    if (cur.length > 0 && at[r.id] !== at[cur[cur.length - 1].id] + 1) close();
    cur.push(r);
  }
  close();
  return runs;
}

function everyTreeRun(check: (run: TreeRun, level: TreeLevel, s: TreeSnap) => boolean): () => boolean {
  return () => {
    const s = snapshot();
    for (const l of s.levels) {
      if (!l.isTree) continue;
      const runs = treeRuns(l, s);
      if (!runs) continue;
      for (const run of runs) if (!check(run, l, s)) return false;
    }
    return true;
  };
}

function isTreeGesture(act: NormalAction): boolean {
  if (act.kind === "Click") return act.testId === "tree-toggle";
  // A host's `tree.collapse`, `childLevels.collapse` and the like
  // (lib/host.ts) follow the same rules as the user's gesture.
  if (act.kind === "Custom") return act.name === "tree:toggle-no-blur" || isHostExpansion(act.name);
  if (act.kind === "PressKey") return act.code === 32 || act.code === 13 || act.code === 37;
  return false;
}

function isDisruptive(act: NormalAction): boolean {
  if (act.kind === "Reload" || act.kind === "Back" || act.kind === "Forward") return true;
  // The host's `expandAll`/`collapseAll` (lib/host.ts) also change the
  // descendants' expansion, so a later expand is no round trip.
  // Row grouping's `group:set`, `group:all` regroup or expand and collapse
  // every group at once.
  if (act.kind === "Custom") return act.name === "filter" || act.name === "paste" || isFixtureActionName(act.name) || act.name === "host:expansion-all" || act.name.indexOf("group:") === 0;
  if (act.kind === "Click") return isFixtureTestId(act.testId);
  return false;
}

// ---------------------------------------------------------------------------
// Invariants (every state, the tree rows of each level in body order)

/**
 * @rule In a tree, each row is at most one level deeper than the row above
 *   it, and the first row is at the top level.
 * @why A jump of two levels would show a child without its parent.
 *
 * A row is at most one level deeper than the row before it; the first is at depth 0.
 *
 * Windowed (README, "Windowed rules"): checked over each unbroken run of
 * mounted rows (`treeRuns`); the first row is at depth 0 when the level's
 * first displayed row is mounted. With no row window declared the run is
 * the whole level, as before. That every displayed row is mounted, in
 * order, is `treeBridgeAgreement`'s claim.
 */
export const treeDepthSteps = always(everyTreeRun((run) => {
  // A run that starts below the level's first row has no row above it on
  // screen: its first row is not checked.
  let prev = run.top ? -1 : Infinity;
  for (const r of run.rows) {
    if ((r.d as number) > prev + 1) return false;
    prev = r.d as number;
  }
  return true;
}));

/**
 * @rule Only an expanded row shows children: a collapsed row's children are
 *   not shown, and a row drawn as a leaf has none below it.
 * @why That is what collapsing means; a leftover child would be orphaned on
 *   screen, and a parent drawn as a leaf offers no way to collapse what it
 *   shows.
 *
 * The row after a row that is not expanded (`aria-expanded="false"`, or no
 * `aria-expanded`: a leaf) is at the same depth or shallower. The screen's
 * layout, not the grid's child count, says which rows are parents.
 * Windowed: "after" is the next displayed row, checked when it is mounted
 * (`treeRuns`).
 */
export const treeCollapsedHidesChildren = always(everyTreeRun((run) => {
  const rows = run.rows;
  for (let i = 0; i + 1 < rows.length; i++) {
    if (rows[i].e !== "t" && (rows[i + 1].d as number) > (rows[i].d as number)) return false;
  }
  return true;
}));

/**
 * @rule An expanded row is followed by its first child.
 * @why An expanded row with nothing under it looks broken.
 *
 * The row after an expanded row is exactly one level deeper. Windowed:
 * checked when the next displayed row is mounted, or when the expanded row
 * is the last displayed tree row (`treeRuns`).
 */
export const treeExpandedShowsChildren = always(everyTreeRun((run) => {
  const rows = run.rows;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].e !== "t") continue;
    const nextRow = rows[i + 1];
    // The run ends here and the next displayed row is not mounted: no claim.
    if (!nextRow && !run.bottom) continue;
    if (!nextRow || nextRow.d !== (rows[i].d as number) + 1) return false;
  }
  return true;
}));

/**
 * @rule Within each group of siblings, the positions announced to screen
 *   readers run 1 to n, and every sibling reports the group size n.
 * @why Screen reader users navigate a tree by these numbers.
 *
 * Within a sibling group, positions run 1 to n in screen order and every
 * sibling reports set size n. A group is the rows with the same parent, and
 * the parent is the nearest shallower row above (`parentIndexes`,
 * lib/tree-shape.ts: indentation), not the bridge's `parentId`: both come from the same tree
 * facts the numbering comes from, so a wrong parent assignment in the grid
 * would make them agree. Windowed: while the mounted rows are a window of the
 * bridge's rows, each mounted row's position and set size are checked against
 * its place among its siblings in the bridge's displayed order (unmounted
 * siblings count; their depths are the bridge's, and each mounted row's depth
 * is checked against the DOM by `treeBridgeAgreement`). A level whose DOM
 * lags the bridge by a state makes no claim under a row window. Passes
 * without the bridge.
 */
export const treeSiblingNumbering = always(everyTreeLevel((rows, l, s) => {
  if (!s.bridge) return true;
  // The rows to group, in displayed order: the bridge's whole list when the
  // mounted rows are a window of it, else the DOM's tree rows.
  let order: Array<{ id: string; d: number }> = [];
  if (l.sync) {
    for (const r of l.sync.bridge.rows) {
      if (r.d === null) break;
      order.push({ id: r.id, d: r.d });
    }
  } else if (s.windowed.rows) {
    return true;
  } else {
    order = rows.map((r) => ({ id: r.id, d: r.d as number }));
  }
  // Place of each row among its siblings: one counter per parent (the
  // parent's index, -1 for the top level).
  const parents = parentIndexes(order.map((r) => r.d));
  const sizes = new Map<number, number>();
  const place = new Map<string, number>();
  const groupOf = new Map<string, number>();
  for (let i = 0; i < order.length; i++) {
    const key = parents[i];
    const n = (sizes.get(key) ?? 0) + 1;
    sizes.set(key, n);
    place.set(order[i].id, n);
    groupOf.set(order[i].id, key);
  }
  for (const r of rows) {
    const want = place.get(r.id);
    if (want === undefined) continue;
    if (r.p !== want || r.n !== sizes.get(groupOf.get(r.id) as number)) return false;
  }
  return true;
}));

/**
 * @rule A row has an expand chevron exactly when it can expand, and the
 *   chevron's state matches the row's.
 * @why A chevron that points the wrong way, or a row that expands without
 *   one, misleads both mouse and screen reader users.
 *
 * A row has a tree chevron exactly when it has `aria-expanded`, and the tree
 * cell's `data-expanded` equals the row's `aria-expanded`. Tabular only.
 * Windowed: under a column window a row whose tree column is not mounted is
 * skipped.
 *
 * Consistency check: every value compared is derived from the same tree
 * facts of the row, so this can fail only through a stale cell or a DOM edit.
 * The independent signal, that a row with a row one level deeper right below
 * it is expanded (and so, by this rule, has a chevron), is
 * `treeCollapsedHidesChildren`'s, which reads it from the screen's layout.
 */
export const treeChevronAgreement = always(everyTreeLevel((rows, _l, s) => {
  if (s.query.presentation === "cards") return true;
  for (const r of rows) {
    // Under a column window the tree column may not be mounted in this row.
    if (s.windowed.cols && r.tc === "-") continue;
    if (r.chev !== (r.e !== "")) return false;
    if (r.tc !== r.e) return false;
  }
  return true;
}));

/**
 * @rule When a filter keeps a row only to show the path to a match, that row
 *   can be expanded.
 * @why Such a row exists only for its children, so it must be able to show
 *   them.
 *
 * Every context row carries `aria-expanded`.
 */
export const treeContextRowsHaveChildren = always(everyTreeLevel((rows) => {
  for (const r of rows) if (r.ctx && r.e === "") return false;
  return true;
}));

/**
 * @rule Expanding the rows a filter kept for context eventually reaches a row
 *   that matches the filter.
 * @why A context row with no match under it would be noise in the filtered
 *   result.
 *
 * An expanded context row whose displayed context descendants are all
 * expanded has a non-context row in its displayed subtree. Windowed: judged
 * only when the whole subtree is mounted (`treeRuns`).
 */
export const treeContextRowsLeadToMatch = always(everyTreeRun((run) => {
  const rows = run.rows;
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].ctx || rows[i].e !== "t") continue;
    const end = subtreeEnd(rows, i);
    // The subtree runs past the mounted run: it is not all on screen.
    if (end === rows.length && !run.bottom) continue;
    let allExpanded = true;
    let match = false;
    for (let j = i + 1; j < end; j++) {
      if (rows[j].ctx && rows[j].e !== "t") allExpanded = false;
      if (!rows[j].ctx) match = true;
    }
    if (allExpanded && !match) return false;
  }
  return true;
}));

function bridgeAgrees(): boolean {
  const s = snapshot();
  if (!s.bridge) return true;
  const byPath: Record<string, BridgeTreeLevel> = {};
  for (const b of s.bridge) byPath[b.path] = b;
  for (const l of s.levels) {
    if (!byPath[l.path] || !l.sync) return false;
  }
  return true;
}

/**
 * @rule The rows on screen, with their depths and expanded state, are the
 *   rows the grid holds for that level, within one state.
 * @why The screen must show the tree the grid thinks it is showing.
 *
 * For each level with a root in the DOM, the rendered row ids, depths and
 * expanded flags equal that path's rows in the bridge's `levels()`, in this
 * state or the next. Passes without the bridge.
 *
 * Windowed (README, "Windowed rules"): the rendered rows are a window of
 * the bridge's rows (lib/window.ts: one contiguous run of the displayed
 * order plus pinned rows, in order), and each rendered row's depth and
 * expanded flag equal its bridge row's (`syncOf`). With no row window
 * declared the window is the whole list, which is the old claim.
 *
 * Consistency check by design: it compares the grid's model (the bridge's
 * `levels()`) with the DOM rendered from the same rows in the same state. Its
 * value is catching render lag, a window that leaves a gap, and a DOM edit;
 * it cannot tell a wrong model from a right one.
 */
export const treeBridgeAgreement = always(now(bridgeAgrees).or(next(bridgeAgrees)));

// ---------------------------------------------------------------------------
// Transitions

/**
 * @rule Expanding or collapsing one row changes only the rows directly
 *   beneath it.
 * @why Rows elsewhere in the tree must not jump, vanish or reorder because of
 *   an unrelated toggle.
 *
 * Local effect: when exactly one row's `aria-expanded` flipped (among rows in
 * both states), rows up to it are identical and the sequences differ by one
 * contiguous block of deeper rows right after it. A change outside that
 * row's subtree (rows before it changed, rows outside it appeared, left or
 * moved, or the new rows are not one block after it) fails unless the step
 * shows another cause (`explained`: a filter, paste, reload, fixture
 * control or host expand-all, or a logged edit commit, draft commit,
 * status change or other row's expansion). A step in which several rows
 * flipped is judged only for the cause of each flip (`flipsUnlogged`: every
 * flip needs its own logged expansion, `treeExpansionChanged` on a tree or
 * `groupExpansionChanged` on a grouped level); a row that changed depth on a
 * tree needs a logged cause too (on a grouped level a draft write moves rows
 * with no event, so there no claim).
 *
 * Consistency check under a row window (the default): the rows compared are
 * the bridge's, with the DOM's fields merged in for mounted rows (`fullView`),
 * so ids, order, depth and expansion are the grid's model; the screen is
 * checked against the model in one state by `treeBridgeAgreement`. No
 * independent oracle exists for the rows that are not mounted. With
 * `virtualize=0` the rows are the DOM's (the documented URLs of
 * scratch/19-tree-loosened.ts and 12-bridge-tree-broken.ts).
 */
export const treeLocalEffect = treeStep((b, a, act) => {
  for (const l0 of b.full) {
    const l1 = a.fullByPath[l0.path];
    if (!l0.isTree || !l1) continue;
    const flips = treeFlips(l0, l1);
    // More than one row flipped in a step: each flip needs its own logged
    // expansion (`EXPANSION_EVENTS`, for that row) or another cause. A
    // flip with no event is a toggle that reached a row the user did not
    // touch.
    if (flips.length > 1) {
      if (flipsUnlogged(b, a, act, flips)) return false;
      continue;
    }
    if (flips.length !== 1) continue;
    const x = flips[0];
    // A row that changed depth moved between branches. On a grouped level a
    // draft given a value in a grouped column moves into that group, which
    // the grid expands to keep the cursor's row shown, and a draft write
    // logs no event: no claim there. On a tree, a row moves to another depth
    // only with a logged cause (`explained`).
    if (l0.rows.some((r) => l1.index[r.id] !== undefined && l1.rows[l1.index[r.id]].d !== r.d)) {
      if (b.query.shape === "grouped" || explained(b, a, act, x.id)) continue;
      return false;
    }
    const bi = l0.index[x.id];
    const ai = l1.index[x.id];
    // Rows before the toggled row must be identical, or this is `other`.
    const other = () => explained(b, a, act, x.id);
    if (bi !== ai) {
      if (other()) continue;
      return false;
    }
    let prefixSame = true;
    for (let i = 0; i < bi; i++) if (!sameRow(l0.rows[i], l1.rows[i])) prefixSame = false;
    if (!prefixSame) {
      if (other()) continue;
      return false;
    }
    const d = l0.rows[bi].d as number;
    if (x.to === "f") {
      // Before: A X B C, B = the displayed subtree. After must be A X C.
      const end = subtreeEnd(l0.rows, bi);
      const hidden: Record<string, true> = {};
      for (let j = bi + 1; j < end; j++) hidden[l0.rows[j].id] = true;
      const outsideBefore = l0.rows.filter((r) => !hidden[r.id]).map((r) => r.id).join("\n");
      const outsideAfter = l1.rows.filter((r) => !hidden[r.id]).map((r) => r.id).join("\n");
      if (outsideBefore !== outsideAfter) {
        if (other()) continue;
        return false;
      }
      const expected = l0.rows.slice(0, bi + 1).concat(l0.rows.slice(end));
      if (expected.length !== l1.rows.length) return false;
      for (let i = 0; i < expected.length; i++) {
        if (expected[i].id !== l1.rows[i].id || expected[i].d !== l1.rows[i].d) return false;
        if (i !== bi && expected[i].e !== l1.rows[i].e) return false;
      }
    } else {
      // Before: A X C. After must be A X B C with B deeper than X.
      let removed = false;
      for (const r of l0.rows) if (l1.index[r.id] === undefined) removed = true;
      if (removed) {
        if (other()) continue;
        return false;
      }
      // Rows that were already shown moved (an edit committed in the same
      // step re-sorted them, as when a host `focusRow` moves the cursor off
      // an editor and reveals a branch): other, as for a collapse.
      const kept = l1.rows.filter((r) => l0.index[r.id] !== undefined).map((r) => r.id).join("\n");
      if (kept !== l0.rows.map((r) => r.id).join("\n")) {
        if (other()) continue;
        return false;
      }
      const added = l1.rows.length - l0.rows.length;
      if (added <= 0) return false;
      let contiguous = true;
      for (let j = ai + 1; j <= ai + added; j++) {
        if (!l1.rows[j] || l0.index[l1.rows[j].id] !== undefined) contiguous = false;
      }
      if (!contiguous) {
        // The new rows are not one block after X: other.
        if (other()) continue;
        return false;
      }
      for (let j = ai + 1; j <= ai + added; j++) if ((l1.rows[j].d as number) <= d) return false;
      for (let i = bi + 1; i < l0.rows.length; i++) {
        const y = l1.rows[i + added];
        if (!y || !sameRow(l0.rows[i], y)) return false;
      }
    }
  }
  return true;
});

function waitForExpand(l0: TreeLevel, l1: TreeLevel, id: string, epoch0: string): Formula {
  const key1 = levelKey(l1);
  return next(() => {
    if (epoch.current !== epoch0) return true;
    const act = currentAction();
    if (isDisruptive(act)) return true;
    const s = snapshot();
    const l = s.fullByPath[l0.path];
    if (!l) return true;
    if (levelKey(l) === key1) return waitForExpand(l0, l1, id, epoch0);
    const flips = treeFlips(l1, l);
    if (flips.length !== 1 || flips[0].id !== id || flips[0].to !== "t") return true;
    for (const r of l1.rows) if (l.index[r.id] === undefined) return true;
    // A write that moved a row between hidden branches (on a grouped level, a
    // new value in a grouped column moves the row to another group, and the
    // grid expands that group to keep the cursor's row shown) changes a
    // sibling count: the rows were not left as they were.
    for (const r of l0.rows) {
      const j = l.index[r.id];
      if (j !== undefined && l.rows[j].n !== r.n) return true;
    }
    // Re-expanded with nothing else changed in between: the rows (ids,
    // depths, descendants' expansion) are the ones before the collapse.
    return levelKey(l) === levelKey(l0);
  });
}

/**
 * @rule Collapsing a row and expanding it again restores exactly the rows
 *   that were there before, including which descendants were expanded.
 * @why Users expect a collapse to be undone by an expand, without losing how
 *   they had opened the subtree.
 *
 * Round trip: a collapse followed (after any number of states that leave
 * the level's rows unchanged) by the expansion of the same row restores the
 * row sequence before the collapse, descendants' expansion included (the
 * grid keeps each row's expansion state while an ancestor is collapsed).
 * Gives up on a filter, paste, reload, fixture control, a host
 * `expandAll`/`collapseAll`, a collapse made with an editor open (its commit
 * can re-sort the hidden rows), a sibling count that changed by the expand
 * (a write moved a row between hidden branches, e.g. into another group) or
 * any other change to the level; in-memory sources without latency only.
 *
 * Consistency check under a row window (the default): the rows compared across
 * states are the bridge's (`fullView`), so this judges the grid's model of the
 * tree, and the screen only through `treeBridgeAgreement`. Not a correctness
 * check of the screen there, because no independent source gives the rows
 * that are not mounted. With `virtualize=0` the rows are the DOM's.
 */
export const treeRoundTrip = always(() => {
  const s0 = snapshot();
  const e0 = epoch.current;
  if (!isMemory(s0)) return true;
  // A collapse commits an editor open in the branch; the committed value can
  // re-sort rows while they are hidden, so the expand cannot restore them.
  const ed0 = editor.current as { inputs?: number } | null;
  if (ed0 && (ed0.inputs ?? 0) > 0) return true;
  return next(() => {
    if (epoch.current !== e0) return true;
    if (isDisruptive(currentAction())) return true;
    const s1 = snapshot();
    for (const l0 of s0.full) {
      const l1 = s1.fullByPath[l0.path];
      if (!l0.isTree || !l1) continue;
      const flips = treeFlips(l0, l1);
      if (flips.length === 1 && flips[0].to === "f") return waitForExpand(l0, l1, flips[0].id, e0);
    }
    return true;
  });
});

/**
 * After a collapse hides the cursor's row, a cursor of the same kind (cell
 * cursor or row cursor) is on a displayed row of the page. Rows that are
 * not displayed are not in the DOM, so a cursor the DOM shows is on a
 * displayed row; a cursor left on a hidden row shows as none.
 */
function cursorShown(s: TreeSnap, cell: boolean): boolean {
  if (cell) {
    const c = s.cursorCell;
    return !!c && !!s.byPath[c.path] && s.byPath[c.path].index[c.rowId] !== undefined;
  }
  return s.levels.some((l) => !!rowCursorOf(l));
}

/**
 * @rule When a collapse hides the row the cursor was on, the cursor moves to
 *   a row that is still shown.
 * @why A cursor on a hidden row leaves the keyboard with nowhere to go.
 *
 * Cursor after a tree collapse: when a tree gesture collapsed a row and hid
 * the cursor's row (displayed before), the cursor is on a displayed row,
 * now or in the next state.
 *
 * This only says the cursor is not lost. Where exactly it lands (today: on
 * the collapsed row, same column) is not a decided rule, so it is not
 * asserted here; copying the grid's current choice into the test would only
 * check the grid against itself. The exact landing is pinned in Vitest
 * (tree-rows.test.ts).
 *
 * Consistency check under a row window (the default): the rows compared across
 * states are the bridge's (`fullView`), so this judges the grid's model of the
 * tree, and the screen only through `treeBridgeAgreement`. Not a correctness
 * check of the screen there, because no independent source gives the rows
 * that are not mounted. With `virtualize=0` the rows are the DOM's.
 */
export const treeCursorAfterCollapse = treeStep((b, a, act) => {
  if (!isTreeGesture(act)) return true;
  for (const l0 of b.full) {
    const l1 = a.fullByPath[l0.path];
    if (!l0.isTree || !l1) continue;
    const flips = treeFlips(l0, l1);
    if (flips.length !== 1 || flips[0].to !== "f") continue;
    let cell = false;
    let rowId: string | null = null;
    if (b.cursorCell && b.cursorCell.path === l0.path) {
      cell = true;
      rowId = b.cursorCell.rowId;
    } else {
      const r = rowCursorOf(l0);
      rowId = r ? r.id : null;
    }
    if (rowId === null || l0.index[rowId] === undefined) continue;
    if (l1.index[rowId] !== undefined) continue;
    if (cursorShown(a, cell)) continue;
    return next(() => cursorShown(snapshot(), cell));
  }
  return true;
});

/**
 * @rule When a collapse hides a nested table that held the cursor, the cursor
 *   moves to a row that is still shown.
 * @why Same as for trees: the keyboard must keep a visible place to act on.
 *
 * Cursor after a child-level collapse, weak form: when row P's expand cell
 * went from expanded to collapsed and the cursor was inside one of P's
 * child levels (or deeper), the cursor is on a displayed row, now or in the
 * next state. Where exactly it lands is not a decided rule, so it is not
 * asserted here; the grid's current landing is pinned in Vitest
 * (coordinator.test.ts).
 */
export const childCursorAfterCollapse = treeStep((b, a) => {
  for (const l0 of b.levels) {
    const l1 = a.byPath[l0.path];
    if (!l1) continue;
    for (const f of expandFlips(l0, l1)) {
      if (f.to !== "f") continue;
      const p = l0.rows[l0.index[f.id]];
      const childPaths = p.wr.filter((w) => w.indexOf("R|") === 0).map((w) => w.slice(2));
      const inside = (path: string | null) =>
        path !== null && childPaths.some((c) => path === c || path.indexOf(c + ".") === 0);
      let cell = false;
      if (b.cursorCell && inside(b.cursorCell.path)) {
        cell = true;
      } else {
        let found = false;
        for (const l of b.levels) if (inside(l.path) && rowCursorOf(l)) found = true;
        if (!found) continue;
      }
      if (cursorShown(a, cell)) continue;
      return next(() => cursorShown(snapshot(), cell));
    }
  }
  return true;
});

// ---------------------------------------------------------------------------
// Keyboard, row-list presets with expansion. One rule per key and case, so
// a failure names the case; each allows "nothing changed".

type KeyCase = { l0: TreeLevel; l1: TreeLevel; r: TreeRow; i: number; b: TreeSnap; a: TreeSnap };

/**
 * A row-list key rule: the last action was `PressKey code`, focus was on a
 * tree level's root with a row cursor in it, `applies` picks the cursor-row
 * case, and `expect` holds after, unless nothing in the level changed.
 *
 * Consistency check under a row window (the default): the level's rows, their
 * depths and expansion and the row cursor are the bridge's (`fullView`), so
 * the key rules judge the grid's model, and the screen only through
 * `treeBridgeAgreement`. With `virtualize=0` they are the DOM's.
 */
function rowListKeyRule(code: number, wantTree: boolean, applies: (r: TreeRow) => boolean, expect: (k: KeyCase) => boolean): Formula {
  return treeStep((b, a, act) => {
    if (act.kind !== "PressKey" || act.code !== code) return true;
    if (!rowListWithExpansion(b) || !isMemory(b)) return true;
    if (b.focus.kind !== "grid" || b.focus.path === null) return true;
    const l0 = b.fullByPath[b.focus.path];
    const l1 = a.fullByPath[b.focus.path];
    if (!l0 || !l1 || l0.isTree !== wantTree) return true;
    const r = rowCursorOf(l0);
    if (!r || !applies(r)) return true;
    if (levelKeyWithCursor(l0) === levelKeyWithCursor(l1)) return true;
    return expect({ l0, l1, r, i: l0.index[r.id], b, a });
  });
}

function rowAfter(k: KeyCase, id: string): TreeRow | null {
  const j = k.l1.index[id];
  return j === undefined ? null : k.l1.rows[j];
}

function cursorIs(k: KeyCase, id: string): boolean {
  const c = rowCursorOf(k.l1);
  return !!c && c.id === id;
}

/**
 * @rule In a list, Right on a collapsed parent row expands it and the cursor
 *   stays.
 * @why This is the standard tree keyboard behaviour.
 *
 * Right on a collapsed parent expands it; the cursor stays.
 */
export const treeKeyRightExpands = rowListKeyRule(39, true, (r) => r.e === "f", (k) => {
  const x = rowAfter(k, k.r.id);
  return !!x && x.e === "t" && cursorIs(k, k.r.id);
});

/**
 * @rule In a list, Right on an expanded parent row moves the cursor to its
 *   first child.
 * @why This is the standard tree keyboard behaviour.
 *
 * Right on an expanded parent moves the cursor to its first child: the row
 * right below it, one level deeper (the screen's own parentage, not the
 * bridge's `parentId`); nothing expands. Under a row window the rows are the
 * bridge's (a consistency check of the model, see the header).
 */
export const treeKeyRightMovesToChild = rowListKeyRule(39, true, (r) => r.e === "t", (k) => {
  const child = k.l0.rows[k.i + 1];
  if (!child || child.d !== (k.r.d as number) + 1) return false;
  return cursorIs(k, child.id) && levelKey(k.l0) === levelKey(k.l1);
});

/**
 * @rule In a list, Right on a row without children does nothing.
 * @why A key that has no meaning in a place should not do something
 *   surprising.
 *
 * Right on a leaf does nothing.
 */
export const treeKeyRightLeafNoop = rowListKeyRule(39, true, (r) => r.e === "", () => false);

/**
 * @rule In a list, Left on an expanded parent row collapses it and the cursor
 *   stays.
 * @why This is the standard tree keyboard behaviour.
 *
 * Left on an expanded parent collapses it; the cursor stays.
 */
export const treeKeyLeftCollapses = rowListKeyRule(37, true, (r) => r.e === "t", (k) => {
  const x = rowAfter(k, k.r.id);
  return !!x && x.e === "f" && cursorIs(k, k.r.id);
});

/**
 * @rule In a list, Left on a collapsed row or a leaf moves the cursor to its
 *   parent; at the top level it does nothing.
 * @why This is the standard tree keyboard behaviour.
 *
 * Left on a collapsed parent or a leaf moves the cursor to its parent: the
 * nearest shallower row above it (`parentIndexes`, lib/tree-shape.ts: the
 * screen's own parentage, not the bridge's `parentId`); a row at the top level has none, and then the keypress
 * changes nothing (`rowListKeyRule` already passes when nothing changed).
 * Under a row window the rows are the bridge's (a consistency check of the
 * model, see the header).
 */
export const treeKeyLeftMovesToParent = rowListKeyRule(37, true, (r) => r.e !== "t", (k) => {
  const p = parentIndexes(k.l0.rows.map((x) => (x.d === null ? -1 : x.d)))[k.i];
  if (p < 0) return false;
  return cursorIs(k, k.l0.rows[p].id) && levelKey(k.l0) === levelKey(k.l1);
});

/**
 * @rule In a list, Space on a parent row expands or collapses it.
 * @why Space is the keyboard's toggle.
 *
 * Space on a parent toggles it.
 */
export const treeKeySpaceToggles = rowListKeyRule(32, true, (r) => r.e !== "", (k) => {
  const x = rowAfter(k, k.r.id);
  return !!x && x.e === (k.r.e === "t" ? "f" : "t");
});

/**
 * @rule In a list, Space on a row without children does nothing.
 * @why A key that has no meaning in a place should not do something
 *   surprising.
 *
 * Space on a leaf does nothing.
 */
export const treeKeySpaceLeafNoop = rowListKeyRule(32, true, (r) => r.e === "", () => false);

/**
 * @rule In a list whose rows hold nested tables, Right opens the cursor row's
 *   nested tables and the cursor stays.
 * @why Nested tables open with the same key as tree rows.
 *
 * Row-list, level with child levels: Right expands the cursor row's child levels; the cursor stays.
 */
export const rowListChildRightExpands = rowListKeyRule(39, false, (r) => r.ec === "t" || r.ec === "f", (k) => {
  const x = rowAfter(k, k.r.id);
  return !!x && x.ec === "t" && cursorIs(k, k.r.id);
});

/**
 * @rule In a list whose rows hold nested tables, Left closes the cursor row's
 *   nested tables and the cursor stays.
 * @why Nested tables close with the same key as tree rows.
 *
 * Row-list, level with child levels: Left collapses the cursor row's child levels; the cursor stays.
 */
export const rowListChildLeftCollapses = rowListKeyRule(37, false, (r) => r.ec === "t" || r.ec === "f", (k) => {
  const x = rowAfter(k, k.r.id);
  return !!x && x.ec === "f" && cursorIs(k, k.r.id);
});

// ---------------------------------------------------------------------------
// Keyboard, cell-grid presets

/**
 * @rule In a cell grid, Space on a parent row's tree cell expands or
 *   collapses that row.
 * @why In a cell grid the arrows move between cells, so Space is the keyboard
 *   way to toggle.
 *
 * Cell grid: Space with the cell cursor on a parent row's tree column
 * toggles that row (or nothing changed).
 */
export const cellGridSpaceToggles = treeStep((b, a, act) => {
  if (act.kind !== "PressKey" || act.code !== 32) return true;
  if (isRowList(b) || !isMemory(b)) return true;
  if (b.focus.kind !== "grid" || !b.cursorCell || b.focus.path !== b.cursorCell.path) return true;
  const l0 = b.fullByPath[b.cursorCell.path];
  const l1 = a.fullByPath[b.cursorCell.path];
  if (!l0 || !l1 || !l0.isTree) return true;
  const i = l0.index[b.cursorCell.rowId];
  if (i === undefined) return true;
  const r = l0.rows[i];
  if (r.e === "" || r.treeCol === "" || r.treeCol !== b.cursorCell.colId) return true;
  if (levelKey(l0) === levelKey(l1)) return true;
  const j = l1.index[r.id];
  return j !== undefined && l1.rows[j].e === (r.e === "t" ? "f" : "t");
});

/**
 * @rule In a cell grid, Left and Right never expand or collapse anything.
 * @why Arrows move between cells; they must not also reshape the tree.
 *
 * Cell grid: Left and Right never change expansion (tree or child levels).
 */
export const cellGridArrowsKeepExpansion = treeStep((b, a, act) => {
  if (act.kind !== "PressKey" || (act.code !== 37 && act.code !== 39)) return true;
  if (isRowList(b) || !isMemory(b)) return true;
  for (const l0 of b.levels) {
    const l1 = a.byPath[l0.path];
    if (!l1) continue;
    if (treeFlips(l0, l1).length > 0 || expandFlips(l0, l1).length > 0) return false;
  }
  return true;
});

// ---------------------------------------------------------------------------
// Child levels

/**
 * @rule An expanded row is followed by a place for each of its nested tables.
 * @why Expanding a row must actually show its nested tables.
 *
 * A row whose expand cell is expanded is followed by one wrapper per child
 * level the grid holds for that row (bridge levels whose `parent` is the
 * row), and at least one. Passes without the bridge.
 */
export const childExpandedHasWrapper = always(() => {
  const s = snapshot();
  if (!s.bridge) return true;
  for (const l of s.levels) {
    for (const r of l.rows) {
      if (r.ec !== "t") continue;
      const n = childLevelsOf(s, l.path, r.id).length;
      if (n === 0 || r.wr.length !== n) return false;
    }
  }
  return true;
});

/**
 * @rule A collapsed row has no nested tables after it.
 * @why Collapsing a row must hide its nested tables.
 *
 * A row whose expand cell is collapsed has no wrapper.
 */
export const childCollapsedHasNone = always(() => {
  for (const l of snapshot().levels) {
    for (const r of l.rows) if (r.ec === "f" && r.wr.length > 0) return false;
  }
  return true;
});

function loadingChildPaths(): string[] {
  const out: string[] = [];
  for (const l of snapshot().levels) {
    for (const r of l.rows) {
      for (const w of r.wr) {
        if (w.indexOf("B|loading|") === 0) out.push(w.slice("B|loading|".length));
      }
    }
  }
  return out;
}

/**
 * @rule A nested table loading from a server finishes loading, or shows an
 *   error, within five seconds, or three times the server's delay if that is
 *   longer.
 * @why A spinner that never ends is a hang.
 *
 * REST, or the in-memory source with its latency: a child level's `loading`
 * band is gone or shows `error` within three times the latency, and never
 * less than 5 seconds (without latency the in-memory source has no loading
 * state). Each path is judged on its own load: a path loading now is out of
 * loading in some state within the bound, whatever the other paths do. A
 * load that a Retry, a re-expand or a refetch starts after the path left
 * loading is a new load with its own bound, so two loads in a row on one
 * path, or loads on two paths that overlap, never add up.
 */
export const childLeavesLoading = always(() => {
  const s = snapshot();
  if (isMemory(s)) return true;
  const paths = loadingChildPaths();
  if (paths.length === 0) return true;
  const bound = Math.max(5, Math.ceil((3 * s.query.latency) / 1000));
  let f: Formula | null = null;
  for (const p of paths) {
    const left = eventually(() => loadingChildPaths().indexOf(p) < 0).within(bound, "seconds");
    f = f ? f.and(left) : left;
  }
  return f as Formula;
});

/**
 * @rule Once a nested table has loaded, it stays on screen while it refreshes
 *   and after a refresh fails.
 * @why A table that blanks out during a refresh, or stays blank after an
 *   error, loses the user's place.
 * @bug 01
 *
 * A wrapper present in two consecutive states, after the same row at the
 * same position, that held the root of level P holds the root of P in the
 * second state too: once a child level has loaded, it stays on screen while
 * it refreshes and after a failed refresh.
 */
export const childStaysMounted = treeStep((b, a) => {
  for (const l0 of b.levels) {
    const l1 = a.byPath[l0.path];
    if (!l1) continue;
    for (const r of l0.rows) {
      const j = l1.index[r.id];
      if (j === undefined) continue;
      const x = l1.rows[j];
      if (x.wr.length !== r.wr.length) continue;
      for (let k = 0; k < r.wr.length; k++) {
        if (r.wr[k].indexOf("R|") === 0 && x.wr[k] !== r.wr[k]) return false;
      }
    }
  }
  return true;
});

function levelsOnScreenAgree(): boolean {
  const s = snapshot();
  if (!s.bridge) return true;
  const registered: Record<string, BridgeTreeLevel> = {};
  for (const b of s.bridge) registered[b.path] = b;
  for (const l of s.levels) if (!registered[l.path]) return false;
  for (const b of s.bridge) {
    if (!b.parent || b.shown === null) continue;
    const parentLevel = s.byPath[b.parent.path];
    if (!parentLevel) continue; // the parent level has no root on screen
    const i = parentLevel.index[b.parent.rowId];
    // Under a row window the parent row may not be mounted: no claim.
    if (i === undefined && s.windowed.rows) continue;
    const wrappers = i === undefined ? [] : parentLevel.rows[i].wr;
    const wrapper = wrappers.find((w) => wrapperPath(w) === b.path);
    if ((wrapper !== undefined) !== b.shown) return false;
    // A level that has finished its first load (any status but the two
    // initial ones) shows its root; before that, at most a status band.
    const loaded = b.status !== "initialLoading" && b.status !== "initialError";
    const hasRoot = wrapper === "R|" + b.path;
    if (hasRoot !== (b.shown && loaded)) return false;
  }
  return true;
}

/**
 * @rule Every table on screen is one the grid has registered, a nested table
 *   has a place exactly when it is shown, and it fills that place once it has
 *   loaded.
 * @why The screen and the grid must agree on which nested tables exist.
 *
 * With the bridge: every level root in the DOM is a registered level; a
 * child level has a wrapper (found after its parent row by the path it
 * names) exactly when it is `shown`, and that wrapper holds its root
 * exactly when its first load has finished. In this state or the next.
 * Windowed: under a row window, a child level whose parent row is not
 * mounted is skipped.
 *
 * Consistency check by design: the registered levels, their `shown` flag and
 * their status are the grid's model, compared with the DOM drawn from them.
 */
export const childLevelsOnScreen = always(now(levelsOnScreenAgree).or(next(levelsOnScreenAgree)));
