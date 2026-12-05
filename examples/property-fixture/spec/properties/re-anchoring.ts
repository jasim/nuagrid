// Kind of module: property rules (exports `always` formulas and `reach*` evidence
// functions), run through the runnable spec `re-anchoring` and its reach and
// broken variants. They read one cell, `reAnchor` (extract/re-anchoring.ts).
//
// Property rules: where the cursor, a range and the selection go when rows change.
// - cursorToNextSurvivor: a removed row's cursor goes to the next surviving row, else the previous.
// - cursorToDisplayedAncestor: a hidden row's cursor goes to its nearest shown ancestor.
// - cursorToParentRow: a cursor in a closed or orphaned child table goes to the parent row.
// - rangeDroppedOrClamped: a range ending on a removed row is dropped; one ending on a hidden row is clamped.
// - selectionWithinDisplayed: the stored selection holds only shown, selectable rows
//   (consistency check: the grid's stored selection against the grid's own displayed rows).
// - cursorKeptWhenRowSurvives / cursorMovesOnlyForCause: the cursor never moves without a cause.
// - regroupKeepsDataCursor: a regroup keeps a data-row cursor; a vanished group row's cursor goes to its first data row.
// - boundaryNeverLeftPending (quiet only): no boundary load stays pending, and the cursor is not lost around one.
// - shiftClickKeepsRange: a Shift-click makes a range covering the clicked cell and where the range started.
//
// Where the expected answers come from. The landing rules take the old row
// order, the rows' kinds, ancestors and group members from the previous
// state's screen (the DOM), and the kinds a cursor can land on from the
// spec's own table (lib/re-anchoring-dom.ts); the grid's model supplies the
// cursor, ranges and selection under test and guards that only withhold a
// judgement (extract/re-anchoring.ts, header); for a row the screen does
// not show, the grid's displayed rows say whether it is still in its level
// (a row off screen stays mounted only while it holds the cursor or a range
// end, the outcome under test). A step whose answer the screen cannot settle
// (a hole in the mounted rows, an ancestor off screen) is not judged: the
// reader calls such a row's state "unknown".
//
// Rules for where the cursor, a cell range and the row selection go when
// the rows under them change: removals (a filter, a refetch, an in-memory
// replacement, a server delete brought in by a refetch, `removeRow`),
// collapses, regroups and boundary loads.
//
// Where the rules come from. Each restates the grid's documentation and no
// more (packages/grid/src/core/runtime/README.md, "Displayed rows" and
// "Loaded boundaries"; runtime.ts `keepCursorRowInOpenGroups`,
// `keepCursorInDisplayedTree`, `pruneRowSelection`):
//
// - A hidden row (a collapse, or a refresh that moves the row under a
//   collapsed row): the cursor moves to the nearest displayed ancestor, same
//   column in a cell grid; a cell range is clamped the same way.
// - Child levels removed (a child-level collapse, `collapseAll`, or the
//   parent row leaving its level): a cursor inside them moves onto the
//   parent row.
// - A row leaves its level (filter, refetch, page change, removal): the
//   cursor moves to the nearest surviving row from the displayed rows the
//   change replaced, the next row in the old order, else the previous one,
//   same column; in a child level with no row it can land on, the cursor
//   moves onto the parent row, and it is cleared only when the root level
//   has none; a cell range with an end on a removed row is dropped. Drafts saved
//   by `drafts.commit` move to the saved row (not judged here), and
//   `rowOperations.remove` plans its own continuation, documented only as
//   "moves the cursor away from rows expected to disappear" and "corrects
//   it after the operations settle when it is invalid": a `removeRow` step,
//   and a step in which a `removeRow` settled, are judged by none of the
//   landing rules here.
// - Grouped levels: a change that puts the cursor's data row in a collapsed
//   group opens the groups it entered; a cursor on a group row that no longer
//   exists moves to the first data row that group held, else the
//   removed-row rule.
// - Row selection is normalized to displayed rows ("normalization drops
//   hidden rows").
// - Boundary loads: a ready result moves the cursor to the requested edge;
//   loading and error states do not. A cursor move the user made while the
//   load waited does not cancel the landing (owner ruling, R10): the page
//   it lands on has replaced the rows that move reached.
//
// Soundness guard. The removed-row and hidden-row rules apply to a level
// only when its rows changed by deletion only between the two states (the
// rows now are a subset of the rows before, in the same order). A step can
// coalesce several notifications; each landing the grid makes picks a row of
// the order it replaced, and a row inserted on the way that the cursor could
// reach would still be there at the end and break the guard. So the
// before-and-after landing differs from the grid's only when the step also
// reorders the level and undoes it, which these URLs do not do in one step.
// Reorders and inserts are the identity rules' (sort-filter.ts,
// row-selection.ts). Page turns and boundary loads are the paging rules',
// and are left out.
//
// Which steps are judged: the user's own gestures move the cursor as other
// rules say (interaction.ts, tree.ts), so only steps whose action does not
// move the cursor itself (lib/re-anchoring-names.ts `neutralAction`: Wait,
// the disruptors, a chevron click) are judged (`judgedStep`), by every rule
// here that reads the step's action. A chevron click in a step in which a
// busy level settled, leaving a cursor on a row, is not judged: the click
// lands on whatever is under its point once the rows moved, and a press on a
// row moves the cursor there (batch 9, URL 6: an in-memory sort answered
// under a chevron click). A click that hits no row leaves the cursor where
// the change put it, so it is judged. properties/structure.ts
// `focusReturnsToGrid` lets off a click for the same reason with its own
// test (DOM `aria-busy` of mounted roots, the cursor's row changed).
//
// Race R10 (the user moves while a boundary load waits) was an owner
// question; the ruling keeps the edge landing, which `pageTurnCursor` (paging.ts) and
// `cursorMovesOnlyForCause` assert, and the candidate rule "the user's move
// wins" is retired. Bugs 41 (race R11, a pending boundary load landed by another `ready`), 42
// (a Shift-click on a column with a click activation) and 45 (a range while
// a host `removeRow` waits) are fixed; their rules are back in
// `cursorKeptWhenRowSurvives` and `cursorMovesOnlyForCause`,
// `shiftClickKeepsRange` and `rangeIsRectangle` (properties/interaction.ts).
// Bugs 43 (an in-memory replacement that drops the parent row of a
// child-level cursor) and 44 (an ungrouping with the cursor on a group row)
// are fixed; their cases are back in `cursorToParentRow` and
// `regroupKeepsDataCursor`.
//
// Runs in Bombadil's engine (plain ES2021, no DOM). Reads `reAnchor`
// (extract/re-anchoring.ts), `hostCalls` (extract/host.ts: the step's
// `removeRow` calls and settlements) and `lastAction`.
import { always, type Formula } from "@antithesishq/bombadil";
import { NOT_READY, reAnchor, type RaCoord, type RaCursor, type ReAnchor } from "../extract/re-anchoring.ts";
import { hostCalls, type HostSnapshot } from "../extract/host.ts";
import { currentAction, type NormalAction } from "../lib/formulas.ts";
import { whenQuiet } from "../lib/quiet.ts";
import { reached, type Query } from "../lib/reach.ts";
import { neutralAction } from "../lib/re-anchoring-names.ts";
import { GROUP_SET, SHIFT_CELL_CLICK } from "../lib/action-names.ts";
import { HOST_REMOVE_ROW } from "../lib/host-names.ts";

function cur(): ReAnchor {
  const r = reAnchor.current as unknown as ReAnchor | null;
  return r && r.ready ? r : NOT_READY;
}

/** The step called `removeRow`, or a `removeRow` promise settled in it: its cursor moves are the continuation's. */
function removalStep(a: NormalAction): boolean {
  if (a.kind === "Custom" && a.name === HOST_REMOVE_ROW) return true;
  const h = hostCalls.current as unknown as HostSnapshot | null;
  for (const s of (h && h.settled) || []) if (s.call === "removeRow") return true;
  return false;
}

/**
 * The step's action is one the rules judge: a neutral action, except a
 * chevron click in a step in which a busy level settled and a cursor is on a
 * row now (see the header).
 */
function judgedStep(s: ReAnchor, a: NormalAction): boolean {
  if (!neutralAction(a)) return false;
  return !(a.kind === "Click" && s.loadSettled && s.cursor !== null);
}

/** A boundary load settled as landed in this step. */
function landedNow(s: ReAnchor): boolean {
  const b = s.boundary;
  return !!b && b.settled === "landed" && b.settledBefore !== "landed";
}

/** A boundary load settled in this step (any outcome): the paging rules own the rows it brings. */
function boundarySettledNow(s: ReAnchor): boolean {
  const b = s.boundary;
  return !!b && b.settled !== "pending" && b.settledBefore !== b.settled;
}

/** A step the landing rules judge: a judged action, not a removal's continuation, no page turn or boundary landing. */
function landingStep(s: ReAnchor, a: NormalAction): RaCursor | null {
  const c = s.cur;
  if (!s.ready || !c || !judgedStep(s, a) || removalStep(a)) return null;
  if (c.pageTurned || boundarySettledNow(s)) return null;
  // A draft saved moves to its saved row (drafts.commit), not judged here.
  if (c.row.kind === "phantom") return null;
  return c;
}

function at(path: string, rowId: string | null, colId: string | null): RaCoord | null {
  return rowId === null ? null : { path, rowId, colId };
}

function sameCoord(a: RaCoord | null, b: RaCoord | null): boolean {
  if (!a || !b) return a === b;
  return a.path === b.path && a.rowId === b.rowId && a.colId === b.colId;
}

/** Where a rule says the cursor must be: a cell (`anyCol` false), a row whatever its column, or none. */
type Landing = { at: RaCoord | null; anyCol: boolean };

function inCell(path: string, rowId: string | null, colId: string | null): Landing {
  return { at: at(path, rowId, colId), anyCol: false };
}

function meets(cursor: RaCoord | null, want: Landing): boolean {
  if (!want.at || !cursor) return cursor === want.at;
  if (!want.anyCol) return sameCoord(cursor, want.at);
  return cursor.path === want.at.path && cursor.rowId === want.at.rowId;
}

/** Rule 1's case: where the cursor must be, or undefined when not judged. */
function removedCase(s: ReAnchor, a: NormalAction): Landing | undefined {
  const c = landingStep(s, a);
  if (!c || !c.row.shown || c.row.state !== "left" || !c.row.deletionOnly || c.regrouped) return undefined;
  // The screen cannot settle the nearest survivor (a hole in the row numbers, or an unmounted row that is still displayed).
  if (!c.row.landingKnown) return undefined;
  // A group row that left while a row it held stays, or may have (the screen
  // did not list the group's rows): the group rule (`regroupKeepsDataCursor`).
  if (c.row.kind === "group" && (c.member !== null || c.memberOpen)) return undefined;
  // A child level with no row to land on hands the cursor to its parent row.
  if (c.row.landing === null && c.parent) return onParentRow(c, c.parent.rowId);
  return inCell(c.prev.path, c.row.landing, c.prev.colId);
}

/**
 * The parent row of the level a cursor left, whatever its column. The
 * runtime README says only that the cursor "moves onto the parent row"; the
 * column the grid picks (coordinator.ts: the same column when the parent
 * level has it, else its first) is not documented, so it is not judged.
 */
function onParentRow(c: RaCursor, rowId: string | null): Landing {
  const p = c.parent!;
  return { at: at(p.path, rowId, null), anyCol: true };
}

/**
 * @rule When the cursor's row leaves its level, the cursor moves to the next
 *   row of the old order that is still displayed, else the previous one, in
 *   the same column; in a child level with no row it can land on, it moves
 *   onto the parent row, and it is cleared only when the root level has none.
 * @why A cursor that jumps to an unrelated row, or vanishes while rows
 *   remain, loses the user's place in the list.
 * @bug 43 (the parent-row landing; fixed by the commit "grid: cursor rules hold when one change sets off another")
 *
 * Transition, read from the cursor the reader kept from the state before
 * (extract/re-anchoring.ts). On a neutral step (Wait or a disruptor; not a
 * `removeRow` step, a page turn or a boundary landing), when the cursor's
 * level is shown, changed by deletion only, and no longer holds the cursor's
 * row (not a draft): the cursor is on the first row after it in the old
 * order that is on screen now and can hold the cursor, else the last such
 * row before it, in the same column. When there is none, a cursor in a child
 * level is on the parent row (any column), and a cursor in the root level
 * is cleared. The old order, the rows' kinds and the survivors come from the
 * screen (extract/re-anchoring.ts), and the kinds a cursor can land on from
 * the spec's own table (lib/re-anchoring-dom.ts); a step whose landing the
 * screen cannot settle (a hole in the row numbers) is not judged.
 */
export const cursorToNextSurvivor = always(() => {
  const s = cur();
  const expected = removedCase(s, currentAction());
  if (expected === undefined) return true;
  return meets(s.cursor, expected);
});

/** Rule 2's case. */
function hiddenCase(s: ReAnchor, a: NormalAction): Landing | undefined {
  const c = landingStep(s, a);
  if (!c || !c.row.shown || c.row.state !== "hidden" || !c.row.deletionOnly || c.regrouped || c.row.ancestor === null) return undefined;
  return inCell(c.prev.path, c.row.ancestor, c.prev.colId);
}

/**
 * @rule When a collapse hides the cursor's row, the cursor moves to its
 *   nearest displayed ancestor, in the same column.
 * @why The ancestor is where the hidden row is; anywhere else leaves the user
 *   lost in the tree.
 *
 * Transition. On a neutral step (as in `cursorToNextSurvivor`), when the
 * cursor's level is shown, changed by deletion only, and still holds the
 * cursor's row under a collapsed row: the cursor is on the row's nearest
 * displayed ancestor now, same column. Asserts the landing that
 * `treeCursorAfterCollapse` leaves open, as the runtime README now
 * documents it. The ancestors come from the previous screen (`aria-level`);
 * a row whose nearest ancestor on screen now the screen cannot name (a hole
 * above it, or an ancestor off screen that is still displayed) is not
 * judged.
 */
export const cursorToDisplayedAncestor = always(() => {
  const s = cur();
  const expected = hiddenCase(s, currentAction());
  if (expected === undefined) return true;
  return meets(s.cursor, expected);
});

/** Rule 3's case: `parentLeft` tells the R14 branch. */
function childCase(s: ReAnchor, a: NormalAction): { expected: Landing; parentLeft: boolean } | undefined {
  const c = landingStep(s, a);
  if (!c || c.row.shown || !c.parent) return undefined;
  const p = c.parent;
  if (p.state === "displayed") return { expected: onParentRow(c, p.rowId), parentLeft: false };
  if (p.state !== "left" || !p.deletionOnly || !p.landingKnown) return undefined;
  return { expected: onParentRow(c, p.landing), parentLeft: true };
}

/**
 * @rule When the child level holding the cursor is collapsed or loses its
 *   parent row, the cursor moves onto the parent row; when the parent row
 *   left too, onto the row the parent level's removed-row rule gives.
 * @why A cursor cleared or stranded with its table gone leaves the keyboard
 *   with nothing to act on (race R14).
 * @bug 43 (fixed by the commit "grid: cursor rules hold when one change sets off another")
 *
 * Transition. On a neutral step (as in `cursorToNextSurvivor`), when the
 * cursor was in a child level that is no longer shown: take the nearest row
 * above it in a level that is shown now. If that row is displayed, the
 * cursor is on it (any column: the README names none). If it left its level
 * and the level changed by deletion only, the cursor is on the next row
 * after it in the old order that is displayed and can hold the cursor, else
 * the previous one, and is cleared only when there is none. A parent row that is hidden rather than gone (a
 * tree collapse above a row with child levels) is not judged: the runtime
 * README documents no landing for it, and no fixture shape has both. A
 * parent row that left through an in-memory replacement, whose source tells
 * the emptied child level first, is judged like any other.
 */
export const cursorToParentRow = always(() => {
  const s = cur();
  const k = childCase(s, currentAction());
  if (k === undefined) return true;
  return meets(s.cursor, k.expected);
});

/** Rule 4's cases. */
function rangeCases(s: ReAnchor, a: NormalAction): Array<{ ok: boolean; kind: "left" | "hidden" }> {
  const out: Array<{ ok: boolean; kind: "left" | "hidden" }> = [];
  if (!s.ready || !judgedStep(s, a) || removalStep(a) || boundarySettledNow(s) || (s.cur && s.cur.pageTurned)) return out;
  for (const r of s.rangeFacts) {
    if (!r.deletionOnly) continue;
    if (r.anchor === "left" || r.head === "left") {
      out.push({ ok: r.now === null, kind: "left" });
      continue;
    }
    // An end the screen cannot place: whether the range must be clamped is unknown.
    if (r.anchor === "unknown" || r.head === "unknown") continue;
    if (r.anchor === "hidden" || r.head === "hidden") {
      if (r.anchorTo === null || r.headTo === null) continue;
      const n = r.now;
      out.push({
        kind: "hidden",
        ok: !!n && n.anchor.rowId === r.anchorTo && n.anchor.colId === r.prev.anchor.colId &&
          n.head.rowId === r.headTo && n.head.colId === r.prev.head.colId,
      });
    }
  }
  return out;
}

/**
 * @rule A cell range with an end on a row that left its level is dropped;
 *   one with an end on a hidden row is clamped, each end to its nearest
 *   displayed ancestor.
 * @why A range reaching into rows the user cannot see would copy, paste or
 *   clear cells they never chose.
 *
 * Transition. On a neutral step (not a `removeRow` step, a page turn or a
 * boundary landing), for each level that had a range before, is still
 * registered and changed by deletion only: an end whose row the level no
 * longer holds means no range now; otherwise an end on a hidden row means
 * the range now runs from the anchor's nearest displayed ancestor to the
 * head's, in the same columns. An end the screen cannot place (state
 * "unknown", see the header) leaves the clamp case unjudged.
 */
export const rangeDroppedOrClamped = always(() => {
  for (const c of rangeCases(cur(), currentAction())) if (!c.ok) return false;
  return true;
});

/**
 * @rule The stored row selection holds only displayed rows that can be
 *   selected.
 * @why A selection that keeps hidden or removed rows would let delete or
 *   export act on rows the user cannot see.
 *
 * Strict, every state: in each registered level, every row of the stored
 * selection (`controllerFor(...).getState().rowSelection`, normalized at
 * every write and pruned on every displayed-rows change) is among the
 * level's displayed rows and is row-selectable. The bridge's
 * `selectedRowIds` is projected onto the displayed rows by construction, so
 * it is not what is checked. A level that is registered but not shown (its
 * parent collapsed) keeps its own displayed rows, so its selection is
 * judged against them.
 *
 * Consistency check: compares the grid's stored selection with the grid's
 * own displayed rows, not a correctness check against an independent view,
 * because a windowed screen does not list every selected row and the stored
 * selection is not on screen. It can fail only if the grid's pruning breaks
 * (no public route writes an unnormalized selection), so its proof is a
 * mutant of that pruning (scratch/re-anchoring-mutants.mjs).
 */
export const selectionWithinDisplayed = always(() => cur().strays.length === 0);

/**
 * @rule A disruptor that leaves the cursor's row displayed leaves the cursor
 *   on that row and column.
 * @why A sort, filter, refetch or removal elsewhere must not move the user's
 *   place.
 *
 * Transition. After a disruptor (a judged action other than Wait; not a
 * `removeRow` step nor a step in which one settled), when the cursor's level
 * is still shown and its row still displayed, and no boundary load landed in
 * the step: the cursor is on the same row and column. That holds while a
 * boundary load is pending too: a `ready` the load did not produce (a
 * write's answer, a filter's) does not land it (runtime README, "Loaded
 * boundaries"; race R11, bug 41, fixed).
 */
export const cursorKeptWhenRowSurvives = always(() => {
  const s = cur();
  const c = keptCase(s, currentAction());
  if (!c) return true;
  return sameCoord(s.cursor, c.prev);
});

/** Rule 6's case: a disruptor step in which the cursor's row stayed on screen. */
function keptCase(s: ReAnchor, a: NormalAction): RaCursor | null {
  const c = s.cur;
  if (!s.ready || !c || a.kind === "Wait" || !judgedStep(s, a) || removalStep(a) || landedNow(s)) return null;
  if (!c.row.shown || c.row.state !== "displayed") return null;
  return c;
}

/** Rule 7's case. */
function regroupCase(s: ReAnchor, a: NormalAction): RaCoord | undefined {
  const c = s.cur;
  if (!s.ready || !c) return undefined;
  const regroup = a.kind === "Custom" && a.name === GROUP_SET && c.regrouped;
  if (regroup && c.row.kind === "data") return c.row.state === "displayed" || c.row.state === "hidden" ? c.prev : undefined;
  const judged = regroup || landingStep(s, a) !== null;
  if (judged && c.row.kind === "group" && c.row.shown && c.row.state === "left" && c.member !== null && !c.memberOpen) {
    return { path: c.prev.path, rowId: c.member, colId: c.prev.colId };
  }
  return undefined;
}

/**
 * @rule A regroup keeps a cursor on a data row on that row; a cursor on a
 *   group row that no longer exists, an ungrouping's included, moves to the
 *   first data row that group held.
 * @why Regrouping rearranges the view, not the user's place in the data.
 * @bug 44 (fixed by the commit "grid: cursor rules hold when one change sets off another")
 *
 * Transition. On a `group:set` step that changed the root's grouping, a
 * cursor on a data row the level still holds stays on it, same column (the
 * groups above it open). On that step and on any step the landing rules
 * judge (see `cursorToNextSurvivor`), a cursor on a group row that is gone
 * is on the first data row that group held (hidden ones included) which
 * the level still holds, same column; when none, the removed-row rule
 * applies and this rule makes no claim.
 */
export const regroupKeepsDataCursor = always(() => {
  const s = cur();
  const expected = regroupCase(s, currentAction());
  if (expected === undefined) return true;
  return sameCoord(s.cursor, expected);
});

/** A boundary load landed in this step and the cursor is on its edge row. */
function onLandingRow(s: ReAnchor): boolean {
  const b = s.boundary;
  if (!landedNow(s) || !b || !s.cursor) return false;
  // The mounted rows do not reach the edge: the screen cannot name it.
  if (!b.edgeKnown) return true;
  return b.edgeRow !== null && s.cursor.rowId === b.edgeRow;
}

/**
 * @rule The cursor moves only for the user's gesture, a re-anchoring cause,
 *   or a boundary load landing.
 * @why A cursor that jumps by itself while the user waits makes the next key
 *   act on the wrong row (race R11).
 *
 * Transition. In a Wait step, a cursor that changed is explained by: its
 * row no longer displayed or its level no longer shown (the re-anchoring
 * rules above say where it goes), a `removeRow` that settled in the step
 * (its correction), or a boundary load that landed in the step with the
 * cursor now on the landing's edge row, whether or not the user moved the
 * cursor while the load waited (R10, owner ruling: the landing stands).
 * Otherwise it fails: a move to the edge of the old rows while the load is
 * still pending (R11, bug 41, fixed) included, since only the load's own
 * result lands it. The edge row comes from the screen; when the mounted
 * rows do not reach that end of the root, the landing excuses the move
 * whatever row it is on.
 *
 * The excuse "its row left" is bounded: a cursor whose row left may be
 * cleared or land in the level it was in or in a level above it (the child
 * level's parent row, the README's "moves onto the parent row"), never in a
 * level it was not in or above. The levels above come from the previous
 * screen (`up`); without them the excuse stands as it was.
 */
export const cursorMovesOnlyForCause = always(() => {
  const s = cur();
  const c = waitCase(s, currentAction());
  if (!c || sameCoord(s.cursor, c.prev)) return true;
  if (!c.row.shown || c.row.state !== "displayed") return leftWithinItsLevels(s.cursor, c);
  return onLandingRow(s);
});

/** Rule 8's case: a Wait step that is not a `removeRow` step, with a cursor before it. */
function waitCase(s: ReAnchor, a: NormalAction): RaCursor | null {
  const c = s.cur;
  if (!s.ready || !c || a.kind !== "Wait" || removalStep(a)) return null;
  return c;
}

/** The cursor of a row that left is cleared, or in its level or a level above it. */
function leftWithinItsLevels(now: RaCoord | null, c: RaCursor): boolean {
  if (now === null || c.up === null) return true;
  return now.path === c.prev.path || c.up.indexOf(now.path) >= 0;
}

/**
 * @rule Once the grid is quiet, no boundary load is still pending, and a
 *   cursor that was in the root when it was requested is still there while
 *   the root has a row it can land on.
 * @why A load that never lands, or that loses the cursor when another load
 *   replaces it, leaves the keyboard user stranded (race R12).
 *
 * Quiet only (`whenQuiet`): the reader times, in quiet time, a boundary
 * call whose load is still `pending`, and a cursor lost around a pending
 * call: cleared in a step whose action is not a cursor gesture, while the
 * call was pending before the step or is pending after it, with the root
 * still displaying a row that can hold it (a clear the removed-row rule
 * does not explain). A boundary call always starts from a cursor at the
 * root's edge. Each must be put right within the quiet grace.
 */
export const boundaryNeverLeftPending = whenQuiet(() => cur().boundaryAge);

/**
 * @rule A Shift-click on a cell of the cursor's level makes a range that
 *   covers the clicked cell and where the range started: the cursor's cell
 *   when there was no range, the old range's anchor when there was one.
 * @why Shift-click is how a mouse user selects a block, and a second one
 *   extends it; a click handler that undoes either makes the gesture
 *   useless.
 *
 * Under a preset with cell ranges: on a `click:shift-cell` step on a data
 * cell of the cursor's level, other than the cursor's cell and not in the
 * level's row-header column (a press there selects rows, controller.ts; no
 * URL here uses the cards presentation, which drops the row header), with
 * no editor open before or after, the range now covers the clicked cell and
 * the range's start (the runtime README: a Shift move "extends the range to
 * the new cursor cell"; the cursor-manager keeps the old anchor), whatever the column's activation
 * (core/types/selection.ts: a Shift move of the cell cursor, "Shift+arrow or
 * Shift+click", extends a stored cell range; on a column whose activation
 * starts on a click the controller re-sends the press, bug 42, fixed). No
 * claim about whether the click also toggles a boolean or runs the
 * activation.
 */
export const shiftClickKeepsRange = always(() => {
  const s = cur();
  if (!shiftJudged(s, currentAction())) return true;
  const k = s.shift!;
  // A second Shift move keeps the range's anchor; a first one starts at the cursor.
  const start = k.rangeBefore ? k.covers.anchorBefore : k.covers.prevCursor;
  return start && k.covers.clicked;
});

/** Rule 10's case: a Shift-click the rule judges. */
function shiftJudged(s: ReAnchor, a: NormalAction): boolean {
  const k = s.shift;
  if (!s.ready || !s.ranges || !k || !(a.kind === "Custom" && a.name === SHIFT_CELL_CLICK)) return false;
  const p = k.prev;
  return !!p && p.path === k.path && !(p.rowId === k.rowId && p.colId === k.colId) &&
    k.rowKind === "data" && !k.rowHeader && !k.editingBefore && !k.editingAfter;
}

// ---------------------------------------------------------------------------
// Reach: evidence that the cases above came up (lib/reach.ts).

const HIDING_SHAPES = ["tree-mixed", "tree-deep", "tree-wide", "grouped"];

function cellPreset(x: Query): boolean {
  return !x.interaction || x.interaction.indexOf("CELL_") === 0;
}

/** Replacing URLs: rule 1 judged a cursor whose row left. */
export function reachCursorRowRemoved(): Formula {
  return reached((x) => x.replace === "1", () => removedCase(cur(), currentAction()) !== undefined);
}

/** Tree and grouped shapes: rule 2 judged a cursor whose row was hidden. */
export function reachCursorRowHidden(): Formula {
  return reached((x) => HIDING_SHAPES.indexOf(x.shape || "") >= 0, () => hiddenCase(cur(), currentAction()) !== undefined);
}

/** Nested replacing URLs: rule 3 judged a cursor in a child level whose parent row left (R14). */
export function reachParentRemovedWithChildCursor(): Formula {
  return reached((x) => x.shape === "nested" && x.replace === "1", () => {
    const k = childCase(cur(), currentAction());
    return !!k && k.parentLeft;
  });
}

/** Cell presets on replacing URLs: rule 4 judged a range with an end on a row that left. */
export function reachRangeEndRemoved(): Formula {
  return reached((x) => x.replace === "1" && cellPreset(x), () => rangeCases(cur(), currentAction()).some((c) => c.kind === "left"));
}

/** Cell presets on tree and grouped shapes: rule 4 judged a range with an end on a hidden row. */
export function reachRangeEndHidden(): Formula {
  return reached((x) => HIDING_SHAPES.indexOf(x.shape || "") >= 0 && cellPreset(x), () => rangeCases(cur(), currentAction()).some((c) => c.kind === "hidden"));
}

/** Replacing URLs with a stored selection: a selected row stopped being displayed. */
export function reachSelectedRowRemoved(): Formula {
  return reached((x) => x.replace === "1" && (x.interaction || "").indexOf("ROW_PRIMARY") !== 0, () => cur().selectedLeft > 0);
}

/** Boundary URLs: a cursor gesture moved the cursor while a boundary load was pending (R10's setup: the landing still goes to the edge row). */
export function reachMoveDuringBoundary(): Formula {
  return reached((x) => x.boundary === "1", () => {
    const s = cur();
    return !!s.boundary && s.boundary.settled === "pending" && s.boundary.userMoved;
  });
}

/**
 * Boundary URLs: the root's snapshot changed while the same boundary call
 * stayed pending (R11's setup: a snapshot that is not the load's own reaches
 * the root while it waits). On the REST fixture such a snapshot is always
 * `refreshing` unless `boundaryDelay` is set, so without it this shows the
 * guard path, not an unrelated `ready`.
 */
export function reachReadyDuringBoundary(): Formula {
  return reached((x) => x.boundary === "1", () => {
    const b = cur().boundary;
    return !!b && b.rootChangedWhilePending;
  });
}

/**
 * Boundary URLs with `boundaryDelay`: the root published a `ready` snapshot
 * that is not the load's own while the same boundary call stayed pending
 * (race R11 itself).
 */
export function reachUnrelatedReadyDuringBoundary(): Formula {
  return reached((x) => x.boundary === "1" && Number(x.boundaryDelay || 0) > 0, () => {
    const b = cur().boundary;
    return !!b && b.readyWhilePending;
  });
}

/** Boundary URLs: a boundary load was superseded (R12). */
export function reachBoundarySuperseded(): Formula {
  return reached((x) => x.boundary === "1", () => {
    const b = cur().boundary;
    return !!b && b.settled === "superseded";
  });
}

/**
 * The click-activation preset: a judgeable Shift-click came up on a cell
 * whose column's own activation starts on a click, the case in which the
 * controller re-sends the press (controller.ts), which
 * `shiftClickKeepsRange` judges (bug 42).
 * With `clickActivation=1` one fixture column has one (README, URL
 * parameters); the mix aims Shift-clicks at it
 * (lib/re-anchoring-actions.ts `shiftClickOnClickActivation`).
 */
export function reachShiftClickWithClickIntent(): Formula {
  return reached((x) => x.interaction === "CELL_GRID_WITH_ROW_CLICK_ACTIVATION" && x.clickActivation === "1", () => {
    const s = cur();
    return shiftJudged(s, currentAction()) && s.shift!.startsOnClick;
  });
}

/** Every URL: rule 6 judged a disruptor step in which the cursor's row stayed on screen. */
export function reachCursorKeptJudged(): Formula {
  return reached(() => true, () => keptCase(cur(), currentAction()) !== null);
}

/** Every URL: rule 8 judged a Wait step in which the cursor's row stayed on screen (the cursor must not have moved but for a landing). */
export function reachWaitCursorStayed(): Formula {
  return reached(() => true, () => {
    const c = waitCase(cur(), currentAction());
    return !!c && c.row.shown && c.row.state === "displayed";
  });
}

/**
 * URLs with in-memory latency: rule 8 judged a Wait step in which the
 * cursor's row left and the cursor moved (the excuse it grants, bounded to
 * the levels the cursor was in or above). Rows leave in a Wait step only
 * when a change lands after its wait: an in-memory filter, sort or regroup
 * with `memoryLatency=1` (src/sources/memory.ts); without latency every
 * change lands in its own action's step.
 */
export function reachWaitCursorRowLeft(): Formula {
  return reached((x) => x.memoryLatency === "1", () => {
    const s = cur();
    const c = waitCase(s, currentAction());
    return !!c && (!c.row.shown || c.row.state !== "displayed") && !sameCoord(s.cursor, c.prev);
  });
}

/** Row-selection presets: `selectionWithinDisplayed` held with a row selection stored. */
export function reachSelectionStored(): Formula {
  return reached((x) => (x.interaction || "").indexOf("ROW_MULTISELECT") === 0, () => cur().moment.selection);
}

/**
 * Boundary URLs: the page was quiet with a boundary call current, so the
 * quiet-time check of `boundaryNeverLeftPending` ran (a call still pending
 * while quiet, or a cursor lost around one, would have been timed).
 */
export function reachQuietBoundaryChecked(): Formula {
  return reached((x) => x.boundary === "1", () => cur().quietChecked);
}

/** Cell presets: a second Shift-click, on a level that already had a range, was judged by `shiftClickKeepsRange`. */
export function reachSecondShiftClick(): Formula {
  return reached((x) => x.interaction === "CELL_GRID_WITH_ROW_CLICK_ACTIVATION" && x.clickActivation === "1", () => {
    const s = cur();
    return shiftJudged(s, currentAction()) && s.shift!.rangeBefore;
  });
}

/** Grouped: rule 7 judged a regroup with the cursor on a row. */
export function reachRegroupWithCursor(): Formula {
  return reached((x) => x.shape === "grouped", () => regroupCase(cur(), currentAction()) !== undefined);
}

