// Rules module (properties; no actions): rules for the host API called while
// the user works (lib/host.ts): what a host call returns, what reaches the
// data source and what the page shows. Used by spec/host-api.ts and the
// specs that mix host calls in; the reach* builders feed
// spec/reach/host-api.ts.
// - Writes: hostWriteReachesSource (a successful `writeCell` reaches the
//   source once), hostWriteShown (it shows), hostWriteKeepsOtherEditor,
//   editorCommitAfterHostWrite (an open editor survives a host write and its
//   commit does not undo it), hostWriteSavingDraftRefused (a saving draft
//   takes the write, queued behind its insert).
// - Outcomes: hostThrowsOnlyWhenDocumented, hostOutcomeAsDocumented,
//   hostSettlesAsDocumented (`removeRow` settles as documented).
// - Cursor and focus: hostCursorFooterThrows, hostCursorLands,
//   hostCursorTakesFocus, hostEditorKeepsCursor.
// - Drafts: hostDraftAddShown (a draft the host adds is shown).
// The `expect` of each recorded call (lib/host.ts) comes from the
// documentation plus fixture facts (the URL, the insert log, the DOM); where
// it is the grid's own status or displayed rows the doc comment of the
// handler says "consistency check".
//
// Every other rule file sees only the user's actions; these see `writeCell`,
// `drafts.add`, `drafts.setCell`, `drafts.commit`, the cursor and focus
// commands, expand and collapse, refetch and, where a spec mixes it in,
// `removeRow`, made mid-edit, mid-save and mid-collapse.
//
// Each host call is a record in the `hostCalls` cell (extract/host.ts). What
// the rules accept as evidence:
// - the call's own return value or thrown message (the API contract);
// - what reached the data source's adapter during the call, recorded
//   outside the grid by the test page (`sourceWrites`, src/host.ts), and
//   whether a commit was out then (`commitsOut`: the grid sends one commit
//   at a time per data source, so a write made meanwhile reaches it later);
// - the DOM: cell text, rendered rows, the cell marked as cursor or as being
//   edited, keyboard focus.
// The grid's own model (`displayedRow`, `drafts.get`, `currentCellCursor`,
// the controller's `editing`) is used only to pick targets and to say which
// case a call is in, never as the proof that the call worked: reading back
// the store the call just wrote would test the grid against itself.
//
// `expect` on a record is the outcome the documentation promises, and only
// that: a footer or an undisplayed row throws, a data row on screen takes the
// cursor, a saving draft takes a write. Row kinds the documentation does
// not cover are `any`; the rules do not copy the grid's capability table.
//
// A collapse made by the host is a tree gesture for the tree rules
// (`isTreeGesture` in properties/tree.ts), so the cursor and editor rules
// for a collapse apply to it unchanged.
import { always, next, now, type Formula } from "@antithesishq/bombadil";
import { cursor, editor, focus, levelStatus, rows } from "../extract/core.ts";
import { EMPTY_HOST_SNAPSHOT, hostCalls, type HostSnapshot, type SettledCall } from "../extract/host.ts";
import { ix, type Ix } from "../extract/interaction.ts";
import keysJson from "../lib/keys.json";
import { currentAction, rowIdsOf, rowsWindowed, same } from "../lib/formulas.ts";
import { isHostAction } from "../lib/host-names.ts";
import { parentShape, reached, slowRest, type Query } from "../lib/reach.ts";

function snap(): HostSnapshot {
  const h = hostCalls.current as unknown as HostSnapshot | null;
  return h || EMPTY_HOST_SNAPSHOT;
}

function calls(): SettledCall[] {
  return snap().calls || [];
}

const WRITES = ["writeCell", "drafts.setCell"];
const CURSOR_MOVES = ["moveCellCursorTo", "moveRowCursorTo"];

function isWrite(c: SettledCall): boolean {
  return WRITES.indexOf(c.call) >= 0;
}

function onEditorCell(c: SettledCall): boolean {
  const e = c.editorBefore;
  return !!e && e.path === c.path && e.rowId === c.rowId && e.colId === c.colId;
}

/** The row key from a row id `<path>#<kind>#<key>`. */
function keyOf(rowId: string): string {
  const i = rowId.indexOf("#");
  const j = rowId.indexOf("#", i + 1);
  return rowId.slice(j + 1);
}

/** Row ids rendered now in `path` (DOM, `rows` cell). */
function domRows(path: string): string[] {
  const r = (rows.current as Record<string, { idPrefix: string; ids: string }> | null) || {};
  return rowIdsOf(r[path]);
}

type DomCell = { path: string; rowId: string | null; colId: string | null; status: string | null };

/** Cells the DOM marks as the cursor (`focus`) or as being edited (`editing`). */
function domCursorCells(): DomCell[] {
  const c = cursor.current as { cells?: DomCell[] } | null;
  return (c && c.cells) || [];
}

/** Rows the DOM marks as the row cursor (a row list has no cursor cell). */
function domCursorRows(): Array<{ path: string; rowId: string | null }> {
  const c = cursor.current as { rows?: Array<{ path: string; rowId: string | null }> } | null;
  return (c && c.rows) || [];
}

function mounted(path: string | null): boolean {
  if (path === null) return false;
  const s = (levelStatus.current as Record<string, { mounted?: boolean }> | null) || {};
  return !!(s[path] && s[path].mounted);
}

// ---------------------------------------------------------------------------
// Writes

/**
 * @rule A host write to a data row that reports success sends that value to
 *   the data source, for that row and column only.
 * @why An application that writes a cell and gets `true` back must be able to
 *   rely on the value being saved, not only shown.
 *
 * Strict. For every `writeCell` on a data row that returned `true`, the data
 * source's adapter received, during the call, exactly one op, a set for the
 * written row's key and column with the written value; or none, when a
 * commit was out at the call (`commitsOut`): the grid sends one commit at a
 * time per data source, and the set waits its turn (that it then arrives
 * is `writesSettle`'s and the server-truth rules'). The test page records
 * what reaches the adapter outside the grid (`sourceWrites`). A write to a
 * draft stays in the draft until it is committed, so it is checked on
 * screen only (`hostWriteShown`).
 *
 * Changed with the build: the recorder now sits at the adapter's commit,
 * and the queued case is new (one commit in flight per data source, audit
 * summary cause 5).
 */
export const hostWriteReachesSource = always(() => {
  for (const c of calls()) {
    if (c.call !== "writeCell" || c.outcome !== "ok" || c.kind !== "data" || c.rowId === null) continue;
    const ws = c.sourceWrites || [];
    if (ws.length === 0 && (c.commitsOut ?? 0) > 0) continue;
    if (ws.length !== 1) return false;
    const w = ws[0];
    if (w.op !== "set" || w.path !== c.path || w.rowKey !== keyOf(c.rowId) || w.colId !== c.colId) return false;
    if (!same(w.value, c.value)) return false;
  }
  return true;
});

/**
 * @rule A host write that changes a cell's value changes what the cell shows,
 *   and the same value always shows the same way.
 * @why The screen must not keep showing the old value after the application
 *   changed it, nor show one value two ways.
 *
 * For a `writeCell` or `drafts.setCell` that returned `true` and changed the
 * value, on a cell rendered both just before the call and once the page has
 * settled, and not under an open editor: a text cell shows the written
 * text; a number, currency, date or select cell shows text different from
 * before; and the cell shows the same text this column showed the last time
 * the same value was written (`textConflict`). The rule never formats a
 * value itself, so it does not copy the grid's formatters. Boolean cells
 * render a checkbox and are left out.
 */
export const hostWriteShown = always(() => {
  for (const c of calls()) {
    if (!isWrite(c) || c.outcome !== "ok" || onEditorCell(c)) continue;
    if (c.textConflict) return false;
    if (c.textBefore === null || c.textBefore === undefined || c.textNow === null || c.textNow === undefined) continue;
    if (same(c.storedBefore, c.value)) continue;
    if (c.colId === "name") {
      if (c.textNow !== c.value) return false;
    } else if (c.colId === "qty" || c.colId === "price" || c.colId === "due" || c.colId === "color") {
      if (c.textNow === c.textBefore) return false;
    }
  }
  return true;
});

/**
 * @rule A host write leaves an open editor as it was: open, on the same
 *   cell, with the text typed so far, also when the write is to the cell
 *   being edited.
 * @why An application that saves a computed value while the user types must
 *   not throw away what the user is typing.
 *
 * Transition, on the DOM. When the action was `host:write` or
 * `host:draft-set` and an editor was open: the cell the DOM marked
 * `editing` before is still marked `editing`, an editor input is still on
 * the page, and when keyboard focus is in the editor in both states, the
 * input's text is unchanged. Does not apply when the editor's row is no
 * longer rendered, since a collapse or filter that hides a row commits its
 * edit (owner question 2). A write to the edited cell itself keeps the
 * editor too (owner ruling 28: the user's typing stays until they commit or
 * press Escape); what the commit then stores is `editorCommitAfterHostWrite`.
 */
export const hostWriteKeepsOtherEditor = always(() => {
  const before = editor.current as { inputs?: number; focusInside?: boolean; value?: string | null } | null;
  const editingBefore = domCursorCells().filter((x) => x.status === "editing");
  return next(() => {
    const act = currentAction();
    if (act.kind !== "Custom" || (act.name !== "host:write" && act.name !== "host:draft-set")) return true;
    if (!before || !before.inputs || editingBefore.length !== 1) return true;
    const e0 = editingBefore[0];
    for (const c of calls()) {
      if (!isWrite(c)) continue;
      if (e0.rowId === null || domRows(e0.path).indexOf(e0.rowId) < 0) continue;
      const after = editor.current as { inputs?: number; focusInside?: boolean; value?: string | null } | null;
      if (!after || !after.inputs) return false;
      const still = domCursorCells().some((x) => x.status === "editing" && x.path === e0.path && x.rowId === e0.rowId && x.colId === e0.colId);
      if (!still) return false;
      if (before.focusInside && after.focusInside && before.value !== after.value) return false;
    }
    return true;
  });
});

const ENTER = keysJson.plain.Enter;
const TAB = keysJson.plain.Tab;

/** Enter, Tab or Shift+Tab: the keys that commit a text editor. */
function commitKey(): boolean {
  const a = currentAction();
  if (a.kind === "PressKey") return a.code === ENTER || a.code === TAB;
  return a.kind === "Custom" && a.name === "key:Shift+Tab";
}

type EditorDom = { inputs?: number; focusInside?: boolean; value?: string | null } | null;

/**
 * @rule After a host write to the cell being edited, committing the editor
 *   without changing its value leaves the host's value; committing a value
 *   the user typed stores the typed value.
 * @why A commit that writes back the value the editor opened with silently
 *   undoes the application's change; a value the user typed is the user's
 *   decision and wins.
 *
 * Owner ruling 28 (open question H2). Starts at a `writeCell` that returned
 * `true` on a data row, on the cell an editor is open on, that changed the
 * cell's value, made while the cell still held the value the edit opened
 * with (the first such write in this edit; the grid's `startValue` says
 * which case this is, never what happened). Then follows the edit until it
 * closes, by any route: a key, a click, a cursor move, the grid's own close.
 * Evidence is what the data source received in the closing step (the test
 * page's recorder, `sourceLog`) and the DOM:
 * - (c) the source never receives the value the cell held before the host
 *   write for that cell: an unchanged commit writes nothing, so it cannot
 *   write the old value back over the host's;
 * - (a) when the step was Enter, Tab or Shift+Tab in the text column's
 *   editor holding text other than the old value, the source received
 *   exactly one change for that cell, with that text, or none yet while a
 *   commit is out at the adapter (one at a time per data source: the typed
 *   value waits its turn; changed with the build, audit summary cause 5);
 * - when nothing reached the source for the cell, the text cell shows the
 *   host's value (memory source; on a REST source the host write may still
 *   be in flight).
 * A further host write to the same cell before the close ends this follow;
 * its own follow starts there only if it is the first.
 */
export const editorCommitAfterHostWrite = always(() => {
  const c = calls().find(
    (x) => x.call === "writeCell" && x.outcome === "ok" && x.kind === "data" && onEditorCell(x),
  );
  if (!c || c.path === null || c.rowId === null || c.colId === null) return true;
  if (same(c.value, c.storedBefore)) return true;
  const e0 = snap().editorNow;
  if (!e0 || e0.path !== c.path || e0.rowId !== c.rowId || e0.colId !== c.colId) return true;
  if (!same(e0.startValue, c.storedBefore)) return true;
  const path = c.path;
  const rowId = c.rowId;
  const colId = c.colId;
  const rowKey = keyOf(rowId);
  const old = c.storedBefore;
  const hostValue = c.value;
  const follow = (): Formula => {
    const ed = editor.current as EditorDom;
    const typed = ed && ed.focusInside && typeof ed.value === "string" ? ed.value : null;
    return next(() => {
      if (calls().some((x) => isWrite(x) && x.path === path && x.rowId === rowId && x.colId === colId)) return true;
      const now = snap().editorNow;
      if (now && now.id === e0.id) return follow();
      const ws = (snap().sourceLog || []).filter(
        (w) => w.op === "set" && w.path === path && w.rowKey === rowKey && w.colId === colId,
      );
      if (ws.some((w) => same(w.value, old))) return false;
      if (colId !== "name") return true;
      if (typed !== null && typed !== old && commitKey()) {
        // One commit at a time per data source: with one out, the typed
        // value waits its turn and reaches the source after this step.
        if (ws.length === 0 && (snap().commitsOut ?? 0) > 0) return true;
        return ws.length === 1 && same(ws[0].value, typed);
      }
      if (ws.length > 0) return true;
      const x = ix.current as unknown as Ix | null;
      if (!x || x.source === "rest" || !x.edit || x.edit.key !== path + "\t" + rowId + "\t" + colId) return true;
      return x.edit.textNow === null || x.edit.textNow === hostValue;
    });
  };
  return follow();
});

/**
 * @rule A host write to a draft whose save is in flight is made, and goes to
 *   the source behind the insert.
 * @why The host's draft calls are the user's: the write is shown at once and
 *   saved with the row, so the host must not be told it was refused, and it
 *   must not overtake the insert it depends on.
 *
 * For every `writeCell` or `drafts.setCell` on a draft whose insert the data
 * source held when called (`sourcePending`, read from the fixture's insert
 * log, not the grid's draft state): the call returned `true`, and the data
 * source received nothing during the call (the insert is out, so the set
 * waits behind it). That the saved row ends with the value is
 * `draftCommitAddsOneRow`'s (its `later` columns).
 *
 * Changed with the build (audit summary, cause 1): the rule used to claim
 * that such a write returns `false` and writes nothing (bug 04, when a
 * saving draft was read-only). The name stays for the specs that export it.
 */
export const hostWriteSavingDraftRefused = always(() => {
  for (const c of calls()) {
    if (!isWrite(c) || c.sourcePending !== true) continue;
    if (c.outcome !== "ok") return false;
    if ((c.sourceWrites || []).length !== 0) return false;
  }
  return true;
});

// ---------------------------------------------------------------------------
// Outcomes

/**
 * @rule A host call throws only where the documentation says it throws.
 * @why An application calls these commands from its own handlers; an
 *   undocumented throw breaks the application, not the grid.
 *
 * Strict. Every recorded call that threw was one whose documented outcome is
 * a throw (a cursor command on a footer or a row not displayed, a write to a
 * row the `writeCell` doc lists as having nowhere to write, `drafts.add` on a
 * level that is not ready), or one the documentation says nothing about.
 */
export const hostThrowsOnlyWhenDocumented = always(() =>
  calls().every((c) => c.outcome !== "throw" || c.expect === "throw" || c.expect === "any"),
);

/**
 * @rule A host call that the documentation says throws does throw, and a
 *   documented `true` or `false` is the one returned.
 * @why A command that quietly does nothing where it promises an error leaves
 *   the application believing it worked.
 *
 * Strict. Every recorded call with a documented outcome (`ok`, `false` or
 * `throw`) had that outcome. Misses (no target in the page) and calls whose
 * outcome is undocumented are left out. A write to a draft is expected to
 * return `true`, also when the data source holds its insert (changed with
 * the build, audit summary cause 1: it used to be `false` then).
 */
export const hostOutcomeAsDocumented = always(() =>
  calls().every((c) => c.outcome === "miss" || c.expect === "any" || c.expect === "miss" || c.outcome === c.expect),
);

function settlements(): HostSnapshot["settled"] {
  return snap().settled || [];
}

/**
 * @rule A host call's promise settles as the documentation says.
 * @why `removeRow` "removes one current data row": an application that asks
 *   to remove anything else must hear that it did not, not see the promise
 *   resolve as if it had.
 *
 * Strict. Every settled `removeRow` promise (recorded by `host:remove-row`
 * with facts read just before the call) settled as documented: when the
 * level could not write, or no data row and no draft in the data source's
 * log holds the key passed, it rejected; when a draft in the log holds the
 * key and no data row with it was displayed in a writable level, it
 * resolved: `removeRow` on a draft's key is the user's remove, which
 * discards the draft (or, for one that may have been saved, removes it once
 * a fetch shows it). The call names a key, so the row judged is the data
 * row with that key, not the row a role aimed at (a rollup shares its data
 * row's key; a draft can reuse a saved row's key). When that data row was
 * displayed in a writable level the promise may resolve or reject (the
 * source may refuse, the row may leave first, or the grid may refuse a row
 * it cannot target), so it is not judged.
 *
 * Changed with the build (audit summary, cause 8; N2, C3): `removeRow` on a
 * draft's key used to reject.
 */
export const hostSettlesAsDocumented = always(() =>
  settlements().every((s) => {
    if (s.call !== "removeRow") return true;
    if (s.facts.dataRowShown && s.facts.canWrite) return true;
    if (s.facts.draftInLog === true && s.facts.canWrite) return s.outcome === "resolved";
    return s.outcome === "rejected";
  }),
);

function removalResolved(target: string): () => boolean {
  return () => settlements().some((s) => s.call === "removeRow" && s.target === target && s.outcome === "resolved");
}

/**
 * `host:remove-row` removed the cursor's row, the open editor's row and (on
 * a shape with child levels or tree rows) a row with open children, each
 * promise resolving, and a removal of a draft's key settled (with
 * `drafts=1`, where the cursor reaches a draft whose key names no data
 * row): `hostSettlesAsDocumented` met each case.
 */
export function reachHostRemoveRowSettles(): Formula {
  return reached(() => true, removalResolved("cursor"))
    .and(reached(() => true, removalResolved("editor-row")))
    .and(reached(parentShape, removalResolved("open-parent")))
    .and(reached((x) => x.drafts === "1", () => settlements().some((s) => s.call === "removeRow" && !s.facts.dataRowShown)));
}

// ---------------------------------------------------------------------------
// Cursor and focus

function domCursorKey(): string {
  return domCursorCells()
    .map((x) => x.path + "\t" + x.rowId + "\t" + x.colId)
    .sort()
    .join("\n");
}

/**
 * @rule A host cursor command aimed at a footer throws and leaves the cursor
 *   where it was.
 * @why A footer cannot hold the cursor; the application must hear that its
 *   command was refused rather than see the cursor vanish.
 * @bug 16
 *
 * Transition. When a `moveCellCursorTo` or `moveRowCursorTo` on a footer row
 * was made, it threw (owner questions 24 and 25), and the cell the DOM marks
 * as the cursor is the same before and after the action.
 */
export const hostCursorFooterThrows = always(() => {
  const before = domCursorKey();
  return next(() => {
    for (const c of calls()) {
      if (CURSOR_MOVES.indexOf(c.call) < 0 || c.kind !== "footer") continue;
      if (c.outcome !== "throw") return false;
      if (domCursorKey() !== before) return false;
    }
    return true;
  });
});

/**
 * The DOM marks the target as the cursor: the cell, or any cell of the row
 * for `focusRow`. A draft target whose save landed is now a data row with
 * the same key, and the cursor stays on it. A target that is no longer
 * rendered at all was removed in the step (a refetch or a save answered),
 * and where the cursor goes then is not this rule's question.
 */
function domLanded(c: SettledCall): boolean {
  if (c.path === null || c.rowId === null) return true;
  const saved = c.kind === "phantom" ? c.path + "#data#" + keyOf(c.rowId) : null;
  const ids = domRows(c.path);
  if (ids.indexOf(c.rowId) < 0 && (saved === null || ids.indexOf(saved) < 0)) return true;
  const named = (x: { path: string; rowId: string | null }) =>
    x.path === c.path && (x.rowId === c.rowId || (saved !== null && x.rowId === saved));
  // A row list marks the row, not a cell (`ix.mode`).
  if (c.call === "focusRow" && (ix.current as Ix | null)?.mode === "row" && domCursorRows().some(named)) return true;
  return domCursorCells().some((x) => named(x) && (c.call === "focusRow" || c.colId === null || x.colId === c.colId));
}

/**
 * @rule A host cursor command that succeeds shows the cursor on the cell or
 *   row it named.
 * @why `focusRow` and `moveCellCursorTo` are how an application points the
 *   user at a record; the user must see the cursor land there.
 *
 * Windowed: one state, on the DOM. After a `moveCellCursorTo` that returned
 * (cell grids), or a `focusRow` that returned `true`, the cell the DOM marks
 * as the cursor (status `focus`, or `editing` when an edit opens there) is
 * the named cell, or for `focusRow` a cell of the named row or, in a row
 * list (which has no cursor cell), the named row marked as the row cursor, now or in the
 * next state. Applies only when the target level's grid root is in the DOM;
 * a row-list command (`moveRowCursorTo`) has no cursor cell and is left out.
 * A draft target saved in the step counts under its data row id; a target
 * removed from the screen in the step (a REST refetch answering) is left
 * out (`domLanded`).
 */
export const hostCursorLands = always((): boolean | Formula => {
  // Every call of the step is judged, not only the first one that moved.
  let all: Formula | null = null;
  for (const c of calls()) {
    const moved = (c.call === "moveCellCursorTo" && c.outcome === "ok") || (c.call === "focusRow" && c.result === true);
    if (!moved || !mounted(c.path)) continue;
    const call = c;
    const one = now(() => domLanded(call)).or(next(() => domLanded(call)));
    all = all ? all.and(one) : one;
  }
  return all ?? true;
});

function focusIn(path: string | null): boolean {
  const f = focus.current as { kind?: string; path?: string | null } | null;
  return !!f && f.kind === "grid" && f.path === path;
}

/**
 * @rule A host cursor command takes keyboard focus to the level it moved the
 *   cursor to, even when the cursor was already there.
 * @why After an application points the user at a row, the next key press must
 *   act on that row, not on the toolbar button the user clicked.
 *
 * Windowed: one state. After a `moveCellCursorTo`, `moveRowCursorTo` or
 * `focusRow` that moved the cursor (or returned `true`), or a
 * `controller.focus()`, `document.activeElement` is the grid root of the
 * target level, now or in the next state (owner question 19). Does not
 * apply when that level has no grid root on screen (a child level still
 * loading or collapsed), or when an editor is open after the call: a cursor
 * command into the editor's own cell leaves the editor its focus, as a click
 * does.
 */
export const hostCursorTakesFocus = always((): boolean | Formula => {
  const act = currentAction();
  if (act.kind !== "Custom" || (act.name !== "host:cursor" && act.name !== "host:focus-row" && act.name !== "host:focus")) return true;
  for (const c of calls()) {
    const took =
      (CURSOR_MOVES.indexOf(c.call) >= 0 && c.outcome === "ok") ||
      (c.call === "focusRow" && c.result === true) ||
      (c.call === "controller.focus" && c.outcome === "ok");
    if (!took || c.editorAfter || snap().editorNow || !mounted(c.path)) continue;
    const path = c.path;
    return now(() => focusIn(path)).or(next(() => focusIn(path)));
  }
  return true;
});

// ---------------------------------------------------------------------------
// Former known failures (bugs 19 and 26, both fixed)

function editorHasItsCell(): boolean {
  const e = editor.current as { inputs?: number } | null;
  if (!e || !e.inputs) return true;
  return domCursorCells().filter((x) => x.status === "editing").length === 1;
}

/**
 * @rule After a host call, an open editor still has its cell marked as being
 *   edited.
 * @why An editor whose cell is no longer marked is cut off from the grid:
 *   nothing shows what is being edited, and committing it leaves the grid
 *   with no cursor.
 * @bug 19
 *
 * Windowed: one state, on the DOM. After a host action, when an editor input
 * is on the page, exactly one cell has status `editing`, now or in the next
 * state. A cursor command that moves the cursor off an editor saves or
 * cancels its edit (owner ruling 27, `d1c5a63`); before that,
 * `clearCellCursor()` left the edit open with no cell marked (bug 19).
 */
export const hostEditorKeepsCursor = always((): boolean | Formula => {
  const act = currentAction();
  if (act.kind !== "Custom" || !isHostAction(act.name)) return true;
  return now(editorHasItsCell).or(next(editorHasItsCell));
});

/**
 * @rule A draft the host adds is shown.
 * @why A draft that exists but is never shown cannot be edited or saved, and
 *   it hides the "no rows" message, so a filter that matches nothing leaves
 *   a blank grid with no explanation.
 * @bug 26 (fixed in `ba0a386`)
 *
 * Strict, on the DOM: after a `drafts.add` that returned, once the page has
 * settled, the new draft's row is rendered. On a level without
 * `allowPhantoms` (the test page without `?drafts=1`) the draft used to be
 * added but never displayed; since the fix `drafts.add` throws there, which
 * the host action records as expected (`hostOutcomeAsDocumented`).
 *
 * Windowed: under a declared row window the draft is shown when it is in its
 * level's displayed order (the bridge's), mounted or not. Weaker: that it is
 * mounted when it should be is left to the window rules.
 *
 * A blank draft the host adds is judged as any other: under the snapshot
 * causal design it is in the data source's log from the call (D16, C1), a
 * row the user can save, not one of the runtime's blank entry rows, so a
 * refresh does not take it away.
 *
 * Changed with the build (audit summary, C1): a blank host draft used to be
 * exempt while its level was refreshing (blank append drafts left a level
 * that could not append).
 */
export const hostDraftAddShown = always(() => {
  const windowed = rowsWindowed();
  return calls().every((c) => c.call !== "drafts.add" || c.outcome !== "ok" || c.goneNow === false ||
    (windowed && c.displayedNow === true));
});

// ---------------------------------------------------------------------------
// Evidence (spec/reach/host-api.ts; see lib/reach.ts)

/**
 * `hostWriteSavingDraftRefused` and `hostOutcomeAsDocumented` met a write
 * to a draft whose insert the data source held, on a page with draft rows
 * and a slow REST source.
 */
export function reachHostSavingDraftWrite(): Formula {
  return reached(
    (x) => x.drafts === "1" && slowRest(x),
    () => calls().some((c) => isWrite(c) && c.sourcePending === true),
  );
}

function ledger(x: Query): boolean {
  return x.shape === "ledger";
}

/** `hostCursorFooterThrows` met a cursor command on a footer (`shape=ledger`). */
export function reachHostFooterCursor(): Formula {
  return reached(ledger, () =>
    calls().some((c) => CURSOR_MOVES.indexOf(c.call) >= 0 && c.kind === "footer"),
  );
}

function wroteKind(kind: string): () => boolean {
  return () => calls().some((c) => c.call === "writeCell" && c.kind === kind && c.expect === "throw");
}

/**
 * The documented throws of `writeCell` on opening, subtotal, closing and
 * footer rows (`hostOutcomeAsDocumented`) were each met (`shape=ledger`).
 */
export function reachHostLedgerWriteThrows(): Formula {
  return reached(ledger, wroteKind("opening"))
    .and(reached(ledger, wroteKind("subtotal")))
    .and(reached(ledger, wroteKind("closing")))
    .and(reached(ledger, wroteKind("footer")));
}

/** The documented throw of `writeCell` on a rollup row was met (`shape=ledger&rollups=1`). */
export function reachHostRollupWriteThrows(): Formula {
  return reached((x) => ledger(x) && x.rollups === "1", wroteKind("rollup"));
}
