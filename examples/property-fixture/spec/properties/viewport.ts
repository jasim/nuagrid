// Rules (properties/) for the viewport while the structure under it changes,
// plus the reach* evidence functions that spec/reach/viewport-under-structure.ts
// exports. Rules: editorKeptAcrossResize (a resize of the scroll box keeps
// the open editor on its cell with its text), focusKeptAcrossResize (a resize
// keeps focus), scrollKeptOnSameOrderRefetch (a refetch answer with the rows
// in the same order keeps the first visible row where it was), cursorPinnedThroughLoad
// (while the cursor is out of view, a sort, refetch, expand or load landing
// does not scroll to the cursor unless asked). reach*: that each of those situations came up in the run.
//
// What a resize of the host's scroll box, a refetch that
// keeps the rows in order, and a load while the cursor is out of view must
// leave alone. They read the virtualization reader (`virt`, through the
// helpers of properties/virtualization.ts). The actions that reach their
// moments are in lib/viewport-actions.ts.
//
// All four compare the state before an action with the state after it and
// pass across a new document (reload, remount).
//
// That the cursor's, editing and frozen rows and columns stay mounted
// through a resize or a load is not claimed here: `pinnedRowsMounted` and
// `pinnedColumnsMounted` (properties/virtualization.ts) claim it in every
// state, so a spec of these moments exports them too.
import { always, next, type Formula } from "@antithesishq/bombadil";
import { epoch } from "../extract/core.ts";
import { currentAction, type NormalAction } from "../lib/formulas.ts";
import { reached, slowRest, type Query } from "../lib/reach.ts";
import { RESIZE_ACTION } from "../lib/viewport-names.ts";
import { TOGGLE_ABOVE_ACTION } from "../lib/virtualization-names.ts";
import {
  anchorHeld, cursorKey, editorKeptOver, editorStepJudged, focusKeptOver, isScroll, offsetKept, offsetMayBeMoving,
  overNextStep, revealsCursor, step, v, type V,
} from "./virtualization.ts";

function isResize(a: NormalAction): boolean {
  return a.kind === "Custom" && a.name === RESIZE_ACTION;
}

/**
 * @rule Resizing the scroll box neither closes an open editor, nor moves it
 *   off its cell, nor changes its text.
 * @why A host that resizes the grid's container (a panel opening, a window
 *   split) must not drop or misplace what the user is typing.
 *
 * After a `viewport:resize` step, the same claim and the same excuses as
 * `editorFollowsCell` after a scroll (`editorKeptOver`): the editor is
 * still open on the same cell with the same text, its cell is mounted and
 * its overlay sits at the same offsets from the cell; a step in which some
 * level's displayed rows changed is not judged.
 */
export const editorKeptAcrossResize = step((b, a, act) => !isResize(act) || editorKeptOver(b, a));

/**
 * @rule Resizing the scroll box does not move keyboard focus.
 * @why Keyboard moves and edits start from the focused grid or editor; a
 *   resize that moves focus drops the user's place.
 *
 * The resize counterpart of `focusSurvivesScroll` (`focusKeptOver`): after
 * a `viewport:resize` step, focus is of the same kind, in the same level.
 * A step in which some level's displayed rows changed is not judged.
 */
export const focusKeptAcrossResize = step((b, a, act) => !isResize(act) || focusKeptOver(b, a));

/**
 * Across one step: some level's refetch answer landed (`refreshing` before,
 * `ready` after) under the same sort and filter, and every level kept its
 * displayed order (`levelFacts`), with no level appearing or leaving.
 */
function sameOrderRefetchLanded(b: V, a: V): boolean {
  const paths = Object.keys(a.levelFacts);
  if (paths.length !== Object.keys(b.levelFacts).length) return false;
  let landed = false;
  for (const p of paths) {
    const lb = b.levelFacts[p];
    const la = a.levelFacts[p]!;
    if (!lb || lb.order !== la.order) return false;
    if (lb.status === "refreshing" && la.status === "ready" && lb.query === la.query) landed = true;
  }
  return landed;
}

/**
 * @rule When a refetch answer lands and every level's displayed order is
 *   unchanged, the first visible row stays where it was on screen, within
 *   1 px.
 * @why A refetch that only brings new values (another user's edit on the
 *   server) must not move the view under the reader.
 *
 * Judged on a step whose action is `Wait`, `level:refetch` or
 * `host:refetch`, in which a level went from `refreshing` to `ready` under
 * the same sort and filter, and no level's displayed rows changed order or
 * appeared or left. Values may change. After it, the first fully visible
 * row before the step is at the same top (`anchorHeld`, which also allows
 * the content getting shorter than the offset). With the order and the row
 * heights unchanged that is the same as the offset staying put; if a value
 * change alters a row's height, the anchor is what must hold (anchoring is
 * for rows that change height in place, see `scrollKeptOnSortAndFilter`).
 * A step that starts while the offset may still be moving
 * (`offsetMayBeMoving`) is not judged.
 */
export const scrollKeptOnSameOrderRefetch = always(() => overSameOrderRefetch(true, anchorHeld));

/**
 * Read at a state: `check` of the next state when the step to it is the
 * case `scrollKeptOnSameOrderRefetch` judges (above), else `skipped`. The
 * rule holds `anchorHeld` to it in every state; `reachSameOrderRefetch`
 * asks that the case come up.
 */
function overSameOrderRefetch(skipped: boolean, check: (after: V) => boolean): Formula {
  const b = v();
  const e0 = epoch.current;
  const moving = offsetMayBeMoving();
  return next(() => {
    const a = v();
    if (!a || !b || epoch.current !== e0 || moving) return skipped;
    const act = currentAction();
    const refetchOrWait = act.kind === "Wait" ||
      (act.kind === "Custom" && (act.name === "level:refetch" || act.name === "host:refetch"));
    if (!refetchOrWait || !sameOrderRefetchLanded(b, a)) return skipped;
    return check(a);
  });
}

/**
 * @rule While the cursor is out of view and a sort, refetch, expand or
 *   load lands, the grid does not scroll to the cursor unless asked.
 * @why A window drawn for the wrong offset after a load (bug 28's
 *   pattern) jumps the view to the cursor; the user who scrolled away from
 *   the cursor loses their place.
 *
 * Judged on the steps `overLoadWhileCursorAway` names (below). After such a
 * step it is not the case that all three hold: the offset moved (on either
 * axis, beyond clamping to the new range, more than 1 px: `offsetKept`),
 * the cursor cell is now in view, and the first fully visible row before
 * the step moved on screen (`anchorHeld` fails). That the cursor's row
 * stays mounted is `pinnedRowsMounted`'s claim.
 *
 * The anchor condition: a jump to the cursor carries the visible rows with
 * it, so the first visible row moves. When the grid (or the browser's
 * scroll anchoring) keeps that row in place, the offset may still change
 * and a collapse between that row and the cursor may still bring the
 * cursor into view; the view did not move relative to its content, so that
 * passes. A jump in a step that removes the first visible row is not seen.
 *
 * Narrowed after S5d: an `anchor:toggle-above` step is not judged (it is
 * `scrollAnchorStable`'s step, a known failure that runs from the known
 * specs; drift of the browser's anchoring there is reported once, under
 * that name), and the anchor condition above was added. Host expansions
 * stay judged: drift on one that brings the cursor into view fails here.
 */
export const cursorPinnedThroughLoad = always(() => overLoadWhileCursorAway(true, (b, a) => {
  const moved = !offsetKept(b, a, "top") || !offsetKept(b, a, "left");
  return !(moved && a.cursor!.hidden === null && !anchorHeld(a));
}));

/**
 * Read at a state: `check` of it and the next state when the step to it is
 * the case `cursorPinnedThroughLoad` judges, else `skipped`. That case: the
 * step starts with the cursor's cell out of view
 * (`virt.cursor.hidden !== null`), some level's displayed rows changed in
 * it, and the cursor is the same cell after. A step whose action may reveal
 * the cursor (`revealsCursor`: a key, typing, `host:focus-row`), scrolls
 * (asked for it) or is `anchor:toggle-above` (`scrollAnchorStable`'s step)
 * is not that case, nor one that starts while the offset may still be
 * moving (`offsetMayBeMoving`). `reachLoadWhileScrolledAway` asks that it
 * come up.
 */
function overLoadWhileCursorAway(skipped: boolean, check: (before: V, after: V) => boolean): Formula {
  const b = v();
  const e0 = epoch.current;
  const moving = offsetMayBeMoving();
  return next(() => {
    const a = v();
    if (!a || !b || !b.cursor || epoch.current !== e0 || moving) return skipped;
    if (b.cursor.hidden === null || a.changedLevels.length === 0) return skipped;
    const act = currentAction();
    if (!a.cursor || cursorKey(a) !== cursorKey(b) || revealsCursor(act) || isScroll(act)) return skipped;
    if (act.kind === "Custom" && act.name === TOGGLE_ABOVE_ACTION) return skipped;
    return check(b, a);
  });
}

// ---------------------------------------------------------------------------
// Evidence (spec/reach/viewport-under-structure.ts; see lib/reach.ts): the
// moments these rules and the pinned rules judge come up in a run. Each is
// expected only on a query that can produce it.

/** The page has its scroll box (`vh` and `vw` above 0), which resizes and the viewport moments need. */
function boxed(x: Query): boolean {
  return Number(x.vh || 0) > 0 && Number(x.vw || 0) > 0;
}

/**
 * The scroll box moved or changed size across the step: its offset or its
 * scroll range changed on either axis. A `viewport:resize` that lands
 * changes both the box's height and width (every pair in
 * lib/viewport-actions.ts differs from the others on both), so the range
 * changes whenever the content overflows the box.
 */
function viewportChanged(b: V, a: V): boolean {
  return a.scroll.top !== b.scroll.top || a.scroll.left !== b.scroll.left ||
    a.scroll.maxTop !== b.scroll.maxTop || a.scroll.maxLeft !== b.scroll.maxLeft;
}

/**
 * A scroll or a `viewport:resize` moved or resized the box in a step that
 * `editorFollowsCell` or `editorKeptAcrossResize` judges
 * (`editorStepJudged`).
 */
export function reachScrollWhileEditing(): Formula {
  return reached(boxed, () => overNextStep(false, (b, a, act) =>
    (isScroll(act) || isResize(act)) && editorStepJudged(b, a) && viewportChanged(b, a)));
}

/**
 * With a slow REST source: a level's answer landed (it went from
 * `initialLoading` or `refreshing` to `ready`, the bridge's statuses) in a step `cursorPinnedThroughLoad`
 * judges (`overLoadWhileCursorAway`).
 */
export function reachLoadWhileScrolledAway(): Formula {
  return reached((x) => boxed(x) && slowRest(x), () => overLoadWhileCursorAway(false, (b, a) => {
    for (const p of Object.keys(a.levelFacts)) {
      const before = b.levelFacts[p];
      if (before && (before.status === "initialLoading" || before.status === "refreshing") && a.levelFacts[p]!.status === "ready") {
        return true;
      }
    }
    return false;
  }));
}

/**
 * With `frozen=N`: a `viewport:resize` resized the box while the editor
 * was open on a frozen column (the grid's own `frozenColumns`). That is the
 * moment of `editorKeptAcrossResize` on a frozen cell, of
 * `pinnedColumnsMounted` and of the frozen rules.
 */
export function reachResizeWithFrozenEditor(): Formula {
  return reached((x) => boxed(x) && Number(x.frozen || 0) > 0, () => overNextStep(false, (b, a, act) =>
    isResize(act) && b.editor.open && b.editor.frozenColumn && viewportChanged(b, a)));
}

/** With a slow REST source: `scrollKeptOnSameOrderRefetch`'s judged case came up. */
export function reachSameOrderRefetch(): Formula {
  return reached((x) => boxed(x) && slowRest(x), () => overSameOrderRefetch(false, () => true));
}
