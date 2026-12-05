// Host actions: the grid's public host API called while the user works, the
// way an application calls it from a toolbar, a form or a server push. Every
// other action comes from the user; these call `window.__nuagridHost` (the
// test page's handle, src/host.ts) from custom actions.
//
// Arguments are fixed JSON from the small lists below and name a target by
// its role ("the cursor row", "the row after it", "a footer", "a saving
// draft"); the handler finds that target in the page, so a replay of the
// same page state picks the same one. A target that is not there is a miss
// (`false`), not an error.
//
// Each call is recorded in a page-side log (`window.__nuagridHostLog`) with
// what the host would see: the return value or the thrown message, and the
// state around the call (cursor, open editor, stored value, draft state),
// read synchronously before and after. `hostCalls` (extract/host.ts) drains
// the log on every state, and the rules in properties/host-api.ts read it.
// Each record also carries `expect`: the outcome the grid's documentation
// promises for that call, worked out from the target's kind and state
// (`documented` below). A thrown error never escapes the handler, so it never
// counts as a custom-action error: the rules judge it from the record.
//
// Handlers run in the page; the generators at the bottom run in Bombadil's
// Boa engine. Keep the Boa side plain ES2021 and the page side inside
// functions.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator, JSON } from "@antithesishq/bombadil";
import { customAction, type HandlerResult } from "./custom.ts";
import { HOST_COLLAPSE, HOST_EXPAND, HOST_EXPANSION_ALL, HOST_REFETCH, HOST_REMOVE_ROW, HOST_WRITE, ROW_KIND_WRITES } from "./host-names.ts";
import { SEL, levelRoots, pathOf } from "./dom.ts";
import { debug } from "../extract/debug.ts";
import { enter, ledgerOf, pageDraftState } from "../extract/drafts.ts";
import { currentRuntimeId } from "../extract/lifecycle.ts";

type Gen = ActionGenerator<ActionTemplate>;


/** Values per column, raw as the test page stores them (src/dataset.ts). */
export const HOST_VALUES: Record<string, [JSON, JSON]> = {
  name: ["host-a", "host-b"],
  qty: [7777, 0],
  price: [123456, 1],
  due: ["2026-12-31", "2026-01-01"],
  color: [1, 5],
  done: [true, false],
};
export const HOST_COLUMNS = ["name", "qty", "price", "due", "color", "done"];

export { HOST_PREFIX, isHostAction, isHostExpansion } from "./host-names.ts";
import type { HostActionName } from "./host-names.ts";

/**
 * `customAction` for a host action: its name must be one `HOST_ACTIONS`
 * (lib/host-names.ts) classifies. The same function, typed narrower.
 */
export const hostAction: <Args extends JSON[]>(
  name: HostActionName,
  handler: (document: Document, window: Window, ...args: Args) => HandlerResult | Promise<HandlerResult>,
) => (...args: Args) => ActionTemplate = customAction;

// The record: lib/host-log.ts (shared with extract/host.ts without an
// import cycle).
import { MAX_CALLS, hostLog, logCall, trackPromise, type Coord3, type EditorRef, type HostCall, type HostLog, type HostSettlement, type Outcome } from "./host-log.ts";

// ---------------------------------------------------------------------------
// Page side: reading the runtime through the public API only

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Ctx = {
  h: any;
  rt: any;
  cursors: any;
  cellGrid: boolean;
  window: Window;
  document: Document;
};

export function ctxOf(document: Document, window: Window): Ctx | null {
  const h = (window as any).__nuagridHost;
  if (!h) return null;
  const rt = h.runtime();
  if (!rt) return null;
  let cursors: any;
  try {
    cursors = h.cursorManagerFor(rt);
  } catch {
    return null;
  }
  return { h, rt, cursors, cellGrid: rt.interaction && rt.interaction.mode === "cell-grid", window, document };
}

function jsonOf(v: unknown): JSON {
  if (v === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(v)) as JSON;
  } catch {
    return String(v);
  }
}

function msg(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 300);
}

function kindOf(rowId: string | null): string | null {
  if (!rowId) return null;
  // Ids are `<path>#<kind>#<key>`; a path has no `#`.
  const i = rowId.indexOf("#");
  if (i < 0) return null;
  const j = rowId.indexOf("#", i + 1);
  return j < 0 ? null : rowId.slice(i + 1, j);
}

/** The cursor's cell (cell grid) or row (row list); lib/server-actions.ts aims at it too. */
export function cursorOf(c: Ctx): Coord3 | null {
  try {
    if (c.cellGrid) {
      const x = c.cursors.currentCellCursor();
      return x ? { path: x.path, rowId: x.rowId, colId: x.colId } : null;
    }
    const r = c.cursors.currentRowCursor();
    return r ? { path: r.path, rowId: r.rowId, colId: null } : null;
  } catch {
    return null;
  }
}

/** The open editor, on the first registered level that has one; lib/server-actions.ts aims at it too. */
export function editorOf(c: Ctx): EditorRef | null {
  try {
    for (const level of c.rt.registeredLevels()) {
      const st = c.h.controllerFor(c.rt, level.path).getState();
      const e = st && st.editing;
      if (e) {
        return {
          path: level.path, rowId: e.coord.rowId, colId: e.coord.colId, id: e.id,
          reported: !!e.pending,
          pending: e.pending ? jsonOf(e.pending.value) : null,
          startValue: jsonOf(e.startValue),
        };
      }
    }
  } catch {
    // fall through
  }
  return null;
}

function levelAt(c: Ctx, path: string | null): any {
  if (path === null) return c.rt.root;
  try {
    return c.rt.level(path);
  } catch {
    return null;
  }
}

function rowsOf(level: any): any[] {
  try {
    return level.displayedRows().rows as any[];
  } catch {
    return [];
  }
}

/** The level's grid root is in the DOM. */
function levelRootInDom(document: Document, path: string): boolean {
  return levelRoots(document).some((r) => pathOf(r) === path);
}

/** The row is rendered in its level's grid root. */
/**
 * Every level of the test page can write: neither source has a read-only
 * option (src/sources). A fixture fact, so a grid that reported a level as
 * unable to write is judged against it, not believed.
 */
const FIXTURE_LEVELS_WRITABLE = true;

function rowInDom(document: Document, path: string, rowId: string): boolean {
  for (const root of levelRoots(document)) {
    if (pathOf(root) !== path) continue;
    for (const row of Array.from(root.querySelectorAll(SEL.row))) {
      if (row.getAttribute("data-row-id") === rowId) return true;
    }
  }
  return false;
}

/** Editable columns of a level in schema order (all but `id`). */
function editableCols(level: any): string[] {
  try {
    return (level.schema.columns as any[]).map((col) => String(col.id)).filter((id) => HOST_COLUMNS.indexOf(id) >= 0);
  } catch {
    return HOST_COLUMNS.slice();
  }
}

/**
 * The cell's value in the grid before a write, only to tell whether the
 * write changes it. A draft's values are read from `drafts.get()`: its
 * displayed row is not there while the level refreshes.
 */
function storedOf(level: any, rowId: string, colId: string): JSON {
  if (kindOf(rowId) === "phantom") {
    const d = draftOf(level, rowId);
    return d && d.columns ? jsonOf(d.columns[colId]) : null;
  }
  try {
    const row = level.displayedRow(rowId);
    return row && row.columns ? jsonOf(row.columns[colId]) : null;
  } catch {
    return null;
  }
}

function draftOf(level: any, rowId: string): any {
  const key = rowId.slice(rowId.indexOf("#", rowId.indexOf("#") + 1) + 1);
  try {
    return (level.drafts.get() as any[]).find((d) => d.rowKey === key) ?? null;
  } catch {
    return null;
  }
}

function cellText(document: Document, path: string, rowId: string, colId: string): string | null {
  for (const root of levelRoots(document)) {
    if (pathOf(root) !== path) continue;
    for (const row of Array.from(root.querySelectorAll(SEL.row))) {
      if (row.getAttribute("data-row-id") !== rowId) continue;
      const cell = row.querySelector('[data-grid-part="cell"][data-col-id="' + colId + '"]');
      return cell ? (cell.textContent ?? "") : null;
    }
  }
  return null;
}

/** The cursor's level (else the root) and its displayed rows. */
function cursorLevel(c: Ctx): { level: any; rows: any[]; at: number; cur: Coord3 | null } {
  const cur = cursorOf(c);
  const level = levelAt(c, cur ? cur.path : null) ?? c.rt.root;
  const rows = rowsOf(level);
  const at = cur ? rows.findIndex((r) => r.id === cur.rowId) : -1;
  return { level, rows, at, cur };
}

type OpenRowsBridge = {
  levels(): Array<{
    path: string;
    shown?: boolean;
    rows: Array<{ id: string; kind: string; expanded: boolean | null }>;
  }>;
};

/**
 * Rows with open children, in level order, from the debug bridge: displayed
 * data rows that are expanded (a child level open under them, or tree
 * children shown) in a level that is itself shown. lib/server-actions.ts
 * aims at them too.
 */
export function openRows(bridge: OpenRowsBridge): Array<{ path: string; rowId: string }> {
  const out: Array<{ path: string; rowId: string }> = [];
  for (const level of bridge.levels()) {
    if (level.shown === false) continue;
    for (const r of level.rows) if (r.kind === "data" && r.expanded === true) out.push({ path: level.path, rowId: r.id });
  }
  return out;
}

/**
 * The row above a row: its tree parent in the same level, else the row its
 * child level opens under; null for a top row of the root level.
 * lib/replace-actions.ts walks up with it too.
 */
export function parentRowOf(c: Ctx, path: string, rowId: string): { path: string; rowId: string } | null {
  const level = levelAt(c, path);
  if (!level) return null;
  if (level.tree) {
    try {
      const parent = level.tree.parentOf(rowId);
      if (parent) return { path, rowId: parent as string };
    } catch {
      // fall through to the child-level edge
    }
  }
  const edge = c.h.trailingEdge(path);
  return edge ? { path: edge.parentPath as string, rowId: c.h.makeRowId(edge.parentPath, edge.parentRowKey) as string } : null;
}

/** The draft rows of every registered level, in level order: the saving ones, or the others. */
function draftRows(c: Ctx, saving: boolean): Array<{ path: string; rowId: string }> {
  const out: Array<{ path: string; rowId: string }> = [];
  for (const l of c.rt.registeredLevels()) {
    for (const r of rowsOf(l)) {
      if (r.kind !== "phantom") continue;
      const isSaving = !!(r.state && r.state.kind === "saving") || draftState(l, r.id) === "saving";
      if (isSaving === saving) out.push({ path: l.path, rowId: r.id });
    }
  }
  return out;
}

/**
 * A row by role. `cursor`, `next`, `prev`, `first`, `last` are in the
 * cursor's level (the root without a cursor); `footer` and `draft` search
 * every registered level, `saving-draft` too; `editor-row` is the open
 * editor's row; `child` is the first row of the last registered child level
 * (shown or not); `hidden` is a row under a collapsed tree row;
 * `open-parent` is the first row with open children (`openRows`);
 * `cursor-parent` is the row above the cursor's row (`parentRowOf`);
 * `saving-draft-parent` is the row above the first saving draft that has
 * one (a draft in a child level; a root draft saving beside it has none).
 */
export function rowByRole(c: Ctx, role: string): { path: string; rowId: string } | null {
  const { level, rows, at, cur } = cursorLevel(c);
  const path = level.path as string;
  const pick = (i: number) => (i >= 0 && i < rows.length ? { path, rowId: rows[i].id as string } : null);
  switch (role) {
    case "cursor": return cur ? { path: cur.path, rowId: cur.rowId } : null;
    case "cursor-parent": return cur ? parentRowOf(c, cur.path, cur.rowId) : null;
    case "saving-draft-parent": {
      for (const s of draftRows(c, true)) {
        const parent = parentRowOf(c, s.path, s.rowId);
        if (parent) return parent;
      }
      return null;
    }
    case "next": return at < 0 ? null : pick(at + 1);
    case "prev": return at < 0 ? null : pick(at - 1);
    case "first": return pick(0);
    case "last": return pick(rows.length - 1);
    case "editor-row": {
      const e = editorOf(c);
      return e ? { path: e.path, rowId: e.rowId } : null;
    }
    case "footer": {
      for (const l of c.rt.registeredLevels()) {
        for (const r of rowsOf(l)) if (r.kind === "footer") return { path: l.path, rowId: r.id };
      }
      return null;
    }
    case "draft":
    case "saving-draft":
      return draftRows(c, role === "saving-draft")[0] ?? null;
    case "child": {
      const levels = c.rt.registeredLevels() as any[];
      for (let i = levels.length - 1; i >= 1; i--) {
        const r = rowsOf(levels[i]).find((x) => x.kind === "data");
        if (r) return { path: levels[i].path, rowId: r.id };
      }
      return null;
    }
    case "open-parent": {
      const bridge = (c.window as any).__nuagridDebug as OpenRowsBridge | undefined;
      if (!bridge) return null;
      try {
        return openRows(bridge)[0] ?? null;
      } catch {
        // A level leaving as it is read: nothing to aim at this time.
        return null;
      }
    }
    case "hidden": {
      const tree = level.tree;
      if (!tree) return null;
      for (const r of rows) {
        if (r.kind !== "data") continue;
        try {
          if (tree.isExpanded(r.id)) continue;
          const kids = tree.childrenOf(r.id) as string[];
          if (kids.length > 0) return { path, rowId: kids[0] };
        } catch {
          // skip
        }
      }
      return null;
    }
  }
  return null;
}

function draftState(level: any, rowId: string): string | null {
  const d = draftOf(level, rowId);
  return d && d.state ? String(d.state.kind) : null;
}

/**
 * Whether the data source holds an insert for this draft right now: the
 * fixture's insert log (`window.__nuagridFixtureInserts`, src/insert-log.ts)
 * records each insert from the source's side, outside the grid. This is the
 * ground truth of "saving" for the rules, as in `draftHostWriteAnswer`
 * (lib/drafts.ts); the grid's own draft state is what makes `writeCell`
 * refuse, so reading it here would test the grid against itself. The grid
 * marks a draft saving and calls the source in one synchronous turn, so no
 * host call can fall between the two.
 */
function sourcePending(window: Window, path: string, rowId: string): boolean {
  const log = window.__nuagridFixtureInserts;
  if (!log) return false;
  try {
    const runtime = currentRuntimeId(window);
    const key = rowKeyOf(rowId);
    return log.all().some((r) => r.runtime === runtime && r.path === path && r.rowKey === key && r.status === "pending");
  } catch {
    return false;
  }
}

function rowKeyOf(rowId: string): string {
  return rowId.slice(rowId.indexOf("#", rowId.indexOf("#") + 1) + 1);
}

type Draft = {
  call: string;
  target: string;
  path: string | null;
  rowId: string | null;
  colId: string | null;
  expect: Outcome | "any";
  why: string;
  /**
   * For a call whose promise's settling is documented (`removeRow`): the
   * facts read just before the call, recorded with the outcome in
   * `log.settled` when the promise settles. properties/host-api.ts judges them.
   */
  settles?: HostSettlement["facts"];
};

/**
 * Runs one host call and records it. `run` returns the call's value; a
 * boolean `false` is the outcome `false`. `extra` reads state before the
 * call and returns a function that reads it after.
 */
function record(
  c: Ctx,
  action: HostActionName,
  d: Draft,
  run: () => unknown,
  extra?: () => (rec: HostCall) => void,
): HostCall {
  const log = hostLog(c.window);
  const rec: HostCall = {
    seq: ++log.seq,
    action,
    call: d.call,
    target: d.target,
    path: d.path,
    rowId: d.rowId,
    colId: d.colId,
    kind: kindOf(d.rowId),
    shown: d.path !== null && d.rowId !== null ? rowInDom(c.document, d.path, d.rowId) : null,
    outcome: "ok",
    result: null,
    error: null,
    expect: d.expect,
    why: d.why,
    cursorBefore: cursorOf(c),
    cursorAfter: null,
    editorBefore: editorOf(c),
    editorAfter: null,
    sourceWrites: [],
  };
  const after = extra ? extra() : null;
  const seq0 = typeof c.h.sourceWriteSeq === "function" ? c.h.sourceWriteSeq() : 0;
  rec.commitsOut = typeof c.h.sourceCommitsOut === "function" ? Number(c.h.sourceCommitsOut()) : -1;
  try {
    const value = run();
    if (value && typeof (value as Promise<unknown>).then === "function") {
      // A promise the host does not wait for: record a rejection later, and
      // how it settled when that is documented.
      const settles = d.settles;
      const promise = trackPromise(log, rec.seq, d.call);
      const settle = (outcome: HostSettlement["outcome"], error: string | null) => {
        promise.state = outcome;
        if (!settles) return;
        if (log.settled.length >= MAX_CALLS) {
          log.dropped += 1;
          return;
        }
        log.settled.push({ seq: rec.seq, call: d.call, target: d.target, path: d.path, rowId: d.rowId, facts: settles, outcome, error });
      };
      (value as Promise<unknown>).then(
        () => settle("resolved", null),
        (e) => {
          if (log.async.length < MAX_CALLS) log.async.push(d.call + ": " + msg(e));
          settle("rejected", msg(e));
        },
      );
      rec.result = "promise";
    } else {
      rec.result = jsonOf(value);
      if (value === false) rec.outcome = "false";
    }
  } catch (e) {
    rec.outcome = "throw";
    rec.error = msg(e);
  }
  rec.cursorAfter = cursorOf(c);
  rec.editorAfter = editorOf(c);
  if (typeof c.h.sourceWritesSince === "function") {
    rec.sourceWrites = (c.h.sourceWritesSince(seq0) as any[]).slice(0, 10).map((w) => ({
      op: String(w.op), path: String(w.path), rowKey: String(w.rowKey), colId: w.colId === null ? null : String(w.colId), value: jsonOf(w.value),
    }));
  }
  if (after) after(rec);
  logCall(log, rec);
  return rec;
}

function miss(c: Ctx, action: HostActionName, call: string, target: string): false {
  record(c, action, { call, target, path: null, rowId: null, colId: null, expect: "miss", why: "no target" }, () => {
    throw new Error("no target");
  }).outcome = "miss";
  return false;
}

// ---------------------------------------------------------------------------
// Documented outcomes

/**
 * What the documentation promises for a cursor command on `rowId`, and
 * nothing more (`cursorManagerFor` in runtime-controls.ts, owner questions
 * 24 and 25): it throws for a row that is not displayed or for a footer, and
 * a data row on screen takes the cursor. Every other row kind (draft,
 * rollup, opening, closing, subtotal) is `any`: which kinds can hold the
 * cursor is the grid's own table (`capabilitiesFor`), and copying it here
 * would test the grid against itself. A row of a level whose grid root is
 * not in the DOM (a collapsed child level, open question H3) is `any` too.
 */
function cursorExpectation(c: Ctx, path: string, rowId: string): { expect: Outcome | "any"; why: string } {
  const kind = kindOf(rowId) ?? "";
  const level = levelAt(c, path);
  // Consistency check: "displayed" is the grid's own displayed rows. The
  // cursor contract is about the level's displayed rows, which only the grid
  // knows (a row window leaves rows out of the DOM, and a render can lag the
  // model), and the targets are picked from those rows.
  const displayed = !!level && rowsOf(level).some((r) => r.id === rowId);
  if (!displayed) return { expect: "throw", why: "row not displayed" };
  if (kind === "footer") return { expect: "throw", why: "footer" };
  if (!levelRootInDom(c.document, path)) return { expect: "any", why: "level not on screen (H3)" };
  if (kind === "data") return { expect: "ok", why: "data row on screen" };
  return { expect: "any", why: kind + " row (not documented)" };
}

/**
 * What the documentation promises for `writeCell` (grid-level-runtime.ts):
 * true for a data row or a draft, false for a draft whose save is in flight
 * (owner question 18; "in flight" read from the data source's side, see
 * `sourcePending`), a throw for a row with nowhere to write or one the
 * level does not hold. `drafts.setCell` is the same for a draft, whatever
 * the level is doing: it writes during a refresh and after a failed one, as
 * typing does (bug 23).
 */
function writeExpectation(window: Window, level: any, rowId: string, viaDrafts: boolean): { expect: Outcome | "any"; why: string } {
  const kind = kindOf(rowId) ?? "";
  if (kind === "phantom") {
    // Consistency check: whether the draft exists is the grid's drafts list
    // (`drafts.get()`), which the target was picked from. Whether its insert
    // is in flight is the fixture's insert log, not the grid.
    // Under the snapshot causal design a saving draft takes the write too:
    // a set queued behind its insert (audit summary, cause 1).
    const d = draftOf(level, rowId);
    if (!d) return { expect: "throw", why: "no such draft" };
    const pending = sourcePending(window, String(level.path), rowId);
    if (pending) return { expect: "ok", why: "the source holds the draft's insert: a set queued behind it" };
    return { expect: "ok", why: "no insert pending at the source (grid: draft " + (d.state ? d.state.kind : "?") + ")" };
  }
  if (kind === "data") return { expect: "ok", why: "data row" };
  // The kinds with nowhere to write (`ROW_KIND_WRITES`, lib/host-names.ts).
  if (ROW_KIND_WRITES[kind] === false) {
    return { expect: "throw", why: kind + " row (nowhere to write)" };
  }
  return { expect: "any", why: kind + " row (not documented)" };
}

// ---------------------------------------------------------------------------
// Handlers

function otherCol(cols: string[], not: string | null, want: string): string {
  if (want !== not && cols.indexOf(want) >= 0) return want;
  for (const id of cols) if (id !== not) return id;
  return want;
}

/**
 * `host:cursor(role, col)`: `moveCellCursorTo` (cell grid) or
 * `moveRowCursorTo` (row list) on the row named by `role`, in the cursor's
 * column (`col` = "same") or another one ("other").
 */
export const hostCursorAction = hostAction("host:cursor", (document, window, role: string, col: string) => {
  const c = ctxOf(document, window);
  if (!c) return false;
  const t = rowByRole(c, role);
  if (!t) return miss(c, "host:cursor", c.cellGrid ? "moveCellCursorTo" : "moveRowCursorTo", role);
  const cur = cursorOf(c);
  const cols = editableCols(levelAt(c, t.path));
  const colId = col === "same" && cur && cur.colId && cur.path === t.path ? cur.colId : otherCol(cols, cur ? cur.colId : null, cols[0]);
  const e = cursorExpectation(c, t.path, t.rowId);
  record(c, "host:cursor", { call: c.cellGrid ? "moveCellCursorTo" : "moveRowCursorTo", target: role, path: t.path, rowId: t.rowId, colId: c.cellGrid ? colId : null, ...e }, () =>
    c.cellGrid
      ? c.cursors.moveCellCursorTo({ path: t.path, rowId: t.rowId, colId })
      : c.cursors.moveRowCursorTo({ path: t.path, rowId: t.rowId }),
  );
  return true;
});

/**
 * `host:focus-row(role)`: `level.focusRow(rowKey)` on a data row named by
 * `role`. Documented: true and the cursor on the row when the level's loaded
 * rows include it (a tree level opens the branches above it first), false
 * otherwise.
 */
export const hostFocusRowAction = hostAction("host:focus-row", (document, window, role: string) => {
  const c = ctxOf(document, window);
  if (!c) return false;
  const t = rowByRole(c, role);
  if (!t || kindOf(t.rowId) !== "data") return miss(c, "host:focus-row", "focusRow", role);
  const level = levelAt(c, t.path);
  const cur = cursorOf(c);
  record(c, "host:focus-row", {
    call: "focusRow", target: role, path: t.path, rowId: t.rowId,
    colId: cur && cur.path === t.path ? cur.colId : null,
    expect: levelRootInDom(document, t.path) ? "ok" : "any", why: "loaded data row",
  }, () => level.focusRow(rowKeyOf(t.rowId)));
  return true;
});

/** `host:focus`: `controllerFor(runtime, path).focus()` on the cursor's level (the root without one). */
export const hostFocusAction = hostAction("host:focus", (document, window) => {
  const c = ctxOf(document, window);
  if (!c) return false;
  const cur = cursorOf(c);
  const path = cur ? cur.path : c.rt.root.path;
  record(c, "host:focus", { call: "controller.focus", target: cur ? "cursor-level" : "root", path, rowId: null, colId: null, expect: "ok", why: "registered level" }, () =>
    c.h.controllerFor(c.rt, path).focus(),
  );
  return true;
});

/** `host:clear-cursor`: `clearCellCursor` or `clearRowCursor`. */
export const hostClearCursorAction = hostAction("host:clear-cursor", (document, window) => {
  const c = ctxOf(document, window);
  if (!c) return false;
  record(c, "host:clear-cursor", { call: c.cellGrid ? "clearCellCursor" : "clearRowCursor", target: "-", path: null, rowId: null, colId: null, expect: "ok", why: "always allowed" }, () =>
    c.cellGrid ? c.cursors.clearCellCursor() : c.cursors.clearRowCursor(),
  );
  return true;
});

function writeHandler(viaDrafts: boolean) {
  const action: HostActionName = viaDrafts ? "host:draft-set" : "host:write";
  return (document: Document, window: Window, role: string, colArg: string, valueIdx: number) => {
    const c = ctxOf(document, window);
    if (!c) return false;
    const t = rowByRole(c, role);
    const call = viaDrafts ? "drafts.setCell" : "writeCell";
    if (!t) return miss(c, action, call, role);
    if (viaDrafts && kindOf(t.rowId) !== "phantom") return miss(c, action, call, role);
    const level = levelAt(c, t.path);
    if (!level) return miss(c, action, call, role);
    const cols = editableCols(level);
    const ed = editorOf(c);
    // `editor-row` writes another cell of the editor's row; `editor-cell`
    // (role "editor-row" with col "editor") writes the editor's own cell.
    let colId = cols.indexOf(colArg) >= 0 ? colArg : cols[0];
    if (role === "editor-row" && ed) colId = colArg === "editor" ? ed.colId : otherCol(cols, ed.colId, colId);
    // A write into the cell being edited (owner ruling 28) comes only from
    // `editor-row` with col "editor" (`hostWriteEditorCell`); any other role
    // that lands on the editor's cell writes the next column.
    else if (ed && ed.path === t.path && ed.rowId === t.rowId && ed.colId === colId) colId = otherCol(cols, ed.colId, colId);
    const values = HOST_VALUES[colId] ?? HOST_VALUES.name;
    const value = values[valueIdx === 1 ? 1 : 0];
    const e = writeExpectation(window, level, t.rowId, viaDrafts);
    const textBefore = cellText(document, t.path, t.rowId, colId);
    record(c, action, { call, target: role + (colArg === "editor" ? ":editor-cell" : ""), path: t.path, rowId: t.rowId, colId, ...e }, () =>
      viaDrafts ? level.drafts.setCell(rowKeyOf(t.rowId), colId, value) : level.writeCell({ rowId: t.rowId, colId }, value),
    () => {
      const isDraft = kindOf(t.rowId) === "phantom";
      const storedBefore = storedOf(level, t.rowId, colId);
      const state = isDraft ? draftState(level, t.rowId) : null;
      const pending = isDraft && sourcePending(window, t.path, t.rowId);
      return (rec) => {
        rec.value = value;
        rec.textBefore = textBefore;
        rec.storedBefore = storedBefore;
        if (isDraft) {
          rec.draftState = state;
          rec.sourcePending = pending;
        }
      };
    });
    return true;
  };
}

/** `host:write(role, colId, valueIdx)`: `level.writeCell` on a cell of the row named by `role`. */
export const hostWriteAction = hostAction(HOST_WRITE, writeHandler(false));

/** `host:draft-set(role, colId, valueIdx)`: `level.drafts.setCell` on a draft named by `role`. */
export const hostDraftSetAction = hostAction("host:draft-set", writeHandler(true));

/**
 * `host:draft-commit(mode)`: on the first draft that is not saving, fills
 * its name (`fill`) and calls `drafts.commit` without waiting. With
 * `fill-then-write` it then writes the draft at once, through `writeCell`
 * and `drafts.setCell`, while its save is in flight (bug 04's host path).
 */
export const hostDraftCommitAction = hostAction("host:draft-commit", (document, window, mode: string) => {
  const c = ctxOf(document, window);
  if (!c) return false;
  const t = rowByRole(c, "draft");
  if (!t) return miss(c, "host:draft-commit", "drafts.commit", "draft");
  const level = levelAt(c, t.path);
  if (!level) return miss(c, "host:draft-commit", "drafts.commit", "draft");
  const key = rowKeyOf(t.rowId);
  if (mode !== "as-is") {
    const e = writeExpectation(window, level, t.rowId, true);
    record(c, "host:draft-commit", { call: "drafts.setCell", target: "draft", path: t.path, rowId: t.rowId, colId: "name", ...e }, () =>
      level.drafts.setCell(key, "name", "host-draft"),
    );
  }
  // A blank draft's commit rejects; that rejection is documented and only
  // logged.
  record(c, "host:draft-commit", { call: "drafts.commit", target: "draft", path: t.path, rowId: t.rowId, colId: null, expect: "ok", why: "returns a promise" }, () =>
    level.drafts.commit(key),
  );
  if (mode === "fill-then-write") {
    for (const viaDrafts of [false, true]) {
      const colId = "qty";
      const value = HOST_VALUES.qty[0];
      const e = writeExpectation(window, level, t.rowId, viaDrafts);
      record(c, "host:draft-commit", { call: viaDrafts ? "drafts.setCell" : "writeCell", target: "saving-draft", path: t.path, rowId: t.rowId, colId, ...e }, () =>
        viaDrafts ? level.drafts.setCell(key, colId, value) : level.writeCell({ rowId: t.rowId, colId }, value),
      () => {
        const state = draftState(level, t.rowId);
        const pending = sourcePending(window, t.path, t.rowId);
        const textBefore = cellText(document, t.path, t.rowId, colId);
        const storedBefore = storedOf(level, t.rowId, colId);
        return (rec) => {
          rec.value = value;
          rec.draftState = state;
          rec.sourcePending = pending;
          rec.textBefore = textBefore;
          rec.storedBefore = storedBefore;
        };
      });
    }
  }
  return true;
});

/**
 * `host:draft-add(fill)`: `drafts.add` on the cursor's level (the root
 * without a cursor), with a name (`fill` true) or blank. Keys are `h-1`,
 * `h-2`, … in page order, so a replay adds the same keys. Documented: the
 * path must be writable and its level must set `allowPhantoms` (on the test
 * page, every level with `drafts=1`), so it throws on any level without
 * draft rows (bug 26: such a draft would never be shown). A draft is a
 * write, and no write waits for a read: it is added in any load phase.
 */
export const hostDraftAddAction = hostAction("host:draft-add", (document, window, fill: boolean) => {
  const c = ctxOf(document, window);
  if (!c) return false;
  const { level } = cursorLevel(c);
  const log = hostLog(window) as HostLog & { draftKeys?: number };
  const key = "h-" + (log.draftKeys = (log.draftKeys ?? 0) + 1);
  // The level's status, for the record's reason only.
  let status = "?";
  try {
    status = level.data.state().status;
  } catch {
    // keep "?"
  }
  // `canWrite` is the fixture fact `FIXTURE_LEVELS_WRITABLE`, not read from
  // the grid. The test page sets `allowPhantoms` on every level exactly with
  // `drafts=1` (src/schema.ts).
  const phantoms = new URLSearchParams(window.location.search).get("drafts") === "1";
  const expect: Outcome = FIXTURE_LEVELS_WRITABLE && phantoms ? "ok" : "throw";
  const rowId = level.path + "#phantom#" + key;
  const why = status + (phantoms ? "" : ", no allowPhantoms");
  const rec = record(c, "host:draft-add", { call: "drafts.add", target: fill ? "filled" : "blank", path: level.path, rowId, colId: null, expect, why }, () =>
    level.drafts.add(key, fill ? { name: "host-new" } : {}),
  );
  // A filled draft holds a value from its first state: record it in the
  // draft reader's ledger, as a host write is, so the draft rules do not
  // judge it blank. The reader cannot see it when the name column is
  // windowed out of the DOM in the draft's first state.
  if (fill && rec.outcome === "ok") enter(pageDraftState(window), level.path, key, "name", "host-new", true);
  // A draft the host adds, blank or filled, is not the grid's own entry row:
  // under the design it is in the log from the call (a blank one stays,
  // runtime README). The draft rules that judge the entry row skip it.
  if (rec.outcome === "ok") ledgerOf(pageDraftState(window), level.path, key).hostAdded = true;
  return true;
});

/**
 * Expansion target: `cursor-parent` (the branch holding the cursor: its
 * tree parent, or the parent row of its child level), `editor-parent` (the
 * same for the open editor), `cursor-row`, `first-expanded`,
 * `first-collapsed`.
 */
function expansionTarget(c: Ctx, role: string): { level: any; rowId: string; api: any } | null {
  const fromRow = (path: string, rowId: string) => {
    const parent = parentRowOf(c, path, rowId);
    if (!parent) return null;
    const level = levelAt(c, parent.path);
    if (!level) return null;
    // A tree parent is in the row's own level; else its child level's.
    if (parent.path === path) return { level, rowId: parent.rowId, api: level.tree };
    if (!level.childLevels) return null;
    return { level, rowId: parent.rowId, api: level.childLevels };
  };
  if (role === "cursor-parent") {
    const cur = cursorOf(c);
    return cur ? fromRow(cur.path, cur.rowId) : null;
  }
  if (role === "editor-parent") {
    const e = editorOf(c);
    return e ? fromRow(e.path, e.rowId) : null;
  }
  const { level, rows, cur } = cursorLevel(c);
  const api = level.tree ?? level.childLevels;
  if (!api) return null;
  if (role === "cursor-row") return cur ? { level, rowId: cur.rowId, api } : null;
  for (const r of rows) {
    if (r.kind !== "data") continue;
    let open = false;
    try {
      open = api.isExpanded(r.id);
    } catch {
      continue;
    }
    if (role === "first-expanded" && open) return { level, rowId: r.id, api };
    if (role === "first-collapsed" && !open) return { level, rowId: r.id, api };
  }
  return null;
}

function expansionAction(name: typeof HOST_COLLAPSE | typeof HOST_EXPAND, method: "collapse" | "expand") {
  return hostAction(name, (document, window, role: string) => {
    const c = ctxOf(document, window);
    if (!c) return false;
    const t = expansionTarget(c, role);
    if (!t) return miss(c, name, method, role);
    const call = (t.api === t.level.tree ? "tree." : "childLevels.") + method;
    // A draft or group row is not a loaded row that can expand: the child-level
    // ports refuse it ("is not a loaded row ... that can expand"). Only the
    // cursor's own row can be one; the other roles pick data rows.
    const notData = t.rowId.indexOf("#phantom#") >= 0 || t.rowId.indexOf("#group#") >= 0;
    const expect = !notData ? "ok" : t.api === t.level.tree ? "any" : "throw";
    const why = !notData ? "documented no-throw" : "a draft or group row has no child levels";
    record(c, name, { call, target: role, path: t.level.path, rowId: t.rowId, colId: null, expect, why }, () => t.api[method](t.rowId));
    return true;
  });
}

/** `host:collapse(role)`: `tree.collapse` or `childLevels.collapse`. */
export const hostCollapseAction = expansionAction(HOST_COLLAPSE, "collapse");
/** `host:expand(role)`: `tree.expand` or `childLevels.expand`. */
export const hostExpandAction = expansionAction(HOST_EXPAND, "expand");

/** `host:expansion-all(method)`: `expandAll` or `collapseAll` on the root level. */
export const hostExpansionAllAction = hostAction(HOST_EXPANSION_ALL, (document, window, method: string) => {
  const c = ctxOf(document, window);
  if (!c) return false;
  const api = c.rt.root.tree ?? c.rt.root.childLevels;
  if (!api || (method !== "expandAll" && method !== "collapseAll")) return miss(c, "host:expansion-all", method, "root");
  record(c, "host:expansion-all", { call: method, target: "root", path: c.rt.root.path, rowId: null, colId: null, expect: "ok", why: "documented no-throw" }, () => api[method]());
  return true;
});

/** `host:refetch(role)`: `level.data.query.refetch()` on the root or the cursor's level, not awaited. */
export const hostRefetchAction = hostAction(HOST_REFETCH, (document, window, role: string) => {
  const c = ctxOf(document, window);
  if (!c) return false;
  const cur = cursorOf(c);
  const level = role === "cursor-level" && cur ? levelAt(c, cur.path) : c.rt.root;
  const refetch = level && level.data && level.data.query && level.data.query.refetch;
  if (!refetch) return miss(c, "host:refetch", "refetch", role);
  record(c, "host:refetch", { call: "data.query.refetch", target: role, path: level.path, rowId: null, colId: null, expect: "ok", why: "returns a promise" }, () => refetch.call(level.data.query));
  return true;
});

/**
 * `host:remove-row(role)`: `level.removeRow(rowKey)` with the key of the row
 * named by `role` (the cursor's row, the open editor's row, a row with open
 * children, a child level's row), not awaited. It records the facts
 * `hostSettlesAsDocumented` judges the settling by, read just before the
 * call: the key, whether the data row with that key is displayed, whether
 * the level can write, and whether a draft in the log holds that key.
 */
export const hostRemoveRowAction = hostAction(HOST_REMOVE_ROW, (document, window, role: string) => {
  const c = ctxOf(document, window);
  if (!c) return false;
  const t = rowByRole(c, role);
  if (!t) return miss(c, "host:remove-row", "removeRow", role);
  const level = levelAt(c, t.path);
  if (!level) return miss(c, "host:remove-row", "removeRow", role);
  const rowKey = c.h.rowKeyOfRowId(t.rowId) as string;
  const dataRowId = c.h.makeRowId(t.path, rowKey) as string;
  // `canWrite` is the fixture fact `FIXTURE_LEVELS_WRITABLE`, not read from
  // the grid. Consistency check: `dataRowShown` is the grid's own displayed
  // rows (`removeRow` is documented against them; a row window leaves rows
  // out of the DOM).
  // Consistency check too: `draftInLog` is the grid's own drafts list.
  let draftInLog = false;
  try {
    const d = (level.drafts.get() as any[]).find((x) => x.rowKey === rowKey);
    const filled = !!d && Object.values(d.columns ?? {}).some((v) => v !== null && v !== undefined && v !== "");
    draftInLog = !!d && (filled || (d.state && d.state.kind !== "editing"));
  } catch {
    draftInLog = false;
  }
  const facts = {
    rowKey,
    dataRowShown: rowsOf(level).some((r) => r.id === dataRowId && r.kind === "data"),
    canWrite: FIXTURE_LEVELS_WRITABLE,
    draftInLog,
  };
  record(c, "host:remove-row", {
    call: "removeRow", target: role, path: t.path, rowId: t.rowId, colId: null,
    expect: "ok", why: "returns a promise", settles: facts,
  }, () => level.removeRow(rowKey));
  return true;
});
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------------
// Generators (Boa side)

type DebugDigest = {
  runtime?: string;
  interaction?: { perLevel?: Record<string, { editing?: unknown }> } | null;
  levels?: Array<{ ids?: string; idPrefix?: string }>;
};

function d(): DebugDigest | null {
  return debug.current as DebugDigest | null;
}

/** A live runtime is mounted (the debug bridge says so); lib/replace-actions.ts gates on it too. */
export function live(): boolean {
  const x = d();
  return !!x && x.runtime === "live";
}

function editorOpen(): boolean {
  const per = (d() && d()!.interaction && d()!.interaction!.perLevel) || {};
  for (const k of Object.keys(per)) if (per[k] && per[k].editing) return true;
  return false;
}

function anyRowOfKind(kind: string): boolean {
  for (const l of (d() && d()!.levels) || []) {
    if ((l.ids || "").indexOf(kind + "#") >= 0 || (l.ids || "").indexOf("#" + kind + "#") >= 0) return true;
  }
  return false;
}

const CURSOR_ROLES = ["next", "prev", "first", "last", "cursor", "child", "hidden"];

/** The rows `hostCursor` aims `host:focus-row` at (roles of `rowByRole`). */
export const FOCUS_ROW_ROLES = ["next", "last", "hidden"];

/** Cursor and focus commands. */
export const hostCursor: Gen = actions(() => {
  if (!live()) return [];
  const out: ActionTemplate[] = [];
  for (const role of CURSOR_ROLES) out.push(hostCursorAction(role, role === "cursor" ? "other" : "same"));
  if (anyRowOfKind("footer")) out.push(hostCursorAction("footer", "same"));
  if (anyRowOfKind("phantom")) out.push(hostCursorAction("draft", "same"));
  for (const role of FOCUS_ROW_ROLES) out.push(hostFocusRowAction(role));
  out.push(hostFocusAction());
  out.push(hostClearCursorAction());
  return out;
});

/** Cell writes: the cursor row, the next row, another cell of the open editor's row, its own cell, drafts. */
export const hostWrite: Gen = actions(() => {
  if (!live()) return [];
  const out: ActionTemplate[] = [];
  for (const col of HOST_COLUMNS) {
    out.push(hostWriteAction("cursor", col, 0));
    out.push(hostWriteAction("next", col, 1));
  }
  if (editorOpen()) {
    for (const col of ["name", "qty", "price", "due"]) out.push(hostWriteAction("editor-row", col, 0), hostWriteAction("editor-row", col, 1));
  }
  return out;
});

/**
 * A write into the very cell being edited (`editor-row` with col "editor").
 * Owner ruling 28: the editor keeps its text; a commit of what the user
 * typed stores it, a commit of the value the edit opened with writes
 * nothing, and Escape shows the host's value. In the `host-api` mix;
 * `editorCommitAfterHostWrite` checks it.
 */
export const hostWriteEditorCell: Gen = actions(() =>
  live() && editorOpen() ? [hostWriteAction("editor-row", "editor", 0), hostWriteAction("editor-row", "editor", 1)] : [],
);

/**
 * Drafts: `drafts.add`, filled or blank, on any level (it throws on a level
 * without draft rows, bug 26, and the record expects that), and while a
 * draft row is shown, writes to a draft and to a saving draft through
 * `writeCell` and `drafts.setCell`, and commits, one of which writes the
 * draft again while its save is in flight.
 */

export const hostDrafts: Gen = actions(() => {
  if (!live()) return [];
  // Owner ruling 29 (open question H6): the blank entry row stays the last
  // row of its level and a draft the host adds goes just above it, so filled
  // and blank adds are both offered.
  const add = [hostDraftAddAction(true), hostDraftAddAction(true), hostDraftAddAction(false)];
  if (!anyRowOfKind("phantom")) return add;
  return [
    ...add,
    hostWriteAction("draft", "name", 0), hostDraftSetAction("draft", "qty", 1),
    hostWriteAction("saving-draft", "name", 1), hostDraftSetAction("saving-draft", "price", 0),
    hostDraftCommitAction("fill"), hostDraftCommitAction("fill-then-write"), hostDraftCommitAction("fill-then-write"),
    hostDraftCommitAction("as-is"),
  ];
});

/** Expand and collapse through the host, aimed at the branch holding the cursor or editor. */
export const hostExpansion: Gen = actions(() => {
  if (!live()) return [];
  const out: ActionTemplate[] = [
    hostCollapseAction("cursor-parent"), hostCollapseAction("cursor-row"), hostCollapseAction("first-expanded"),
    hostExpandAction("cursor-row"), hostExpandAction("first-collapsed"),
    hostExpansionAllAction("expandAll"), hostExpansionAllAction("collapseAll"),
  ];
  if (editorOpen()) out.push(hostCollapseAction("editor-parent"), hostCollapseAction("editor-parent"));
  return out;
});

/** Refetch of the root or the cursor's level. */
export const hostRefetch: Gen = actions(() => (live() ? [hostRefetchAction("root"), hostRefetchAction("cursor-level")] : []));

/**
 * `removeRow` on the cursor's row, a row with open children, a child level's
 * row and, while an editor is open, the editor's row. Not in `hostActions`,
 * so the specs that mix those keep their meaning; a spec that wants removals
 * mixes this in.
 */
export const hostRemoveRow: Gen = actions(() => {
  if (!live()) return [];
  const out: ActionTemplate[] = [hostRemoveRowAction("cursor"), hostRemoveRowAction("open-parent"), hostRemoveRowAction("child")];
  if (editorOpen()) out.push(hostRemoveRowAction("editor-row"), hostRemoveRowAction("editor-row"));
  return out;
});

/** All host actions, for mixing into another spec's action mix. */
export const hostActions: Gen = weighted([
  [40, hostCursor],
  [40, hostWrite],
  [20, hostDrafts],
  [20, hostExpansion],
  [5, hostRefetch],
]);
