// Rules (properties/) for a virtualized grid (README, "Virtualization",
// problem statement items 4 to 6). The grid mounts only a window of rows and
// columns and draws frozen columns itself; these rules say what that window
// must still guarantee. Reader: `virt` (extract/virtualization.ts), which
// defines "mounted", "viewport", "pinned" and "frozen". The helpers exported
// here are reused by properties/viewport.ts.
//
// Rules, per state (settled within 1 s unless "strict"):
// - windowContiguous / columnWindowContiguous: mounted rows (cells) form one
//   unbroken run of the displayed (column) order plus pinned ones.
// - pinnedRowsMounted / pinnedColumnsMounted (strict): cursor, editing and
//   anchor rows and columns are always mounted.
// - headerAlignsWithBody: header cells line up with the body's.
// - totalHeightTrue: the body's height stands for its rows.
// - ariaIndexes: aria-rowcount / colcount / rowindex / colindex follow the
//   displayed order and column order (only while the grid virtualizes rows).
// - editorStaysOnCell: an open editor sits on its cell (known failure).
// - frozenColumnsStayInView / frozenCellsAlignWithRows / frozenRangeMarks:
//   frozen cells stay where they are, line up with their row, and show the
//   range marks (vacuous with `frozen=0`).
// - virtStatesCaptured: the reader returned a state at all.
// Rules, across one step (the actions they name):
// - focusSurvivesScroll, editorFollowsCell, columnWidthsStable: a scroll
//   keeps focus, the open editor with its cell, and column widths.
// - cursorMoveScrollsIntoView: a cursor key scrolls the cursor cell into view.
// - scrollKeptOnSortAndFilter: a sort or filter keeps the scroll offset.
// - scrollAnchorStable: an expand above the viewport keeps the first row put
//   (known failure).
// - frozenEdgeKeyMoves: Tab and arrows cross the frozen edge one column at a
//   time.
// - rangeCopyOffscreen: a copy holds one correct field per cell, also for
//   rows that are off screen.
//
// Gating. With `frozen=0` the frozen-column rules have nothing to check and
// pass; they are meant for `frozen=N`, which the page hands the grid as its
// own `frozenColumns`. Under `presentation=cards` the column rules are
// vacuous: cards have no column tracks or header. With `virtualize=0` every
// row and cell is mounted, so `pinnedRowsMounted` and `pinnedColumnsMounted`
// pass trivially and `ariaIndexes` claims nothing (the grid sets those
// attributes only while it virtualizes).
//
// A check over the DOM may fail for up to one second while the grid draws a
// new window in steps (cells may be drawn over several frames), but not
// longer. The pinned rows and columns are strict: an
// unmounted cursor row loses focus at once. An across-step rule compares the
// state before an action with the state after it.
//
// Known failures run from spec/known-virtualization.ts (editorStaysOnCell,
// scrollAnchorStable) and, for the viewport mix, from
// spec/known-viewport-under-structure.ts, which also holds the policy for
// totalHeightTrue, cursorMoveScrollsIntoView and frozenEdgeKeyMoves.
import { always, eventually, next, now, type Formula } from "@antithesishq/bombadil";
import { virt, type Out } from "../extract/virtualization.ts";
import { epoch } from "../extract/core.ts";
import { actionOf, currentAction, type NormalAction } from "../lib/formulas.ts";
import { actionLog, lastAction } from "../extract/core.ts";
import { TOGGLE_ABOVE_ACTION } from "../lib/virtualization-names.ts";
import keys from "../lib/keys.json";

type LevelOut = {
  window: string[];
  columns: string[];
  pinnedRows: string[];
  pinnedColumns: string[];
  header: string[];
  frozenInView: string[];
  frozenRows: string[];
  aria: string[];
  widths: string;
  totalHeight: { body: number; predicted: number; tolerance: number; unmeasured: number; unknownBlocks: number } | null;
};

export type V = {
  ready: boolean;
  params: { viewport: boolean; frozen: number; virtualize: boolean; cards: boolean };
  scroll: { top: number; left: number; maxTop: number; maxLeft: number; idleMs: number; wheelMs: number };
  view: Out["view"];
  levels: Record<string, LevelOut>;
  focus: { kind: string; path: string | null; rowId: string | null; colId: string | null };
  cursor: { path: string; rowId: string; colId: string | null; mounted: boolean; hidden: string | null; frozen: boolean } | null;
  editor: { open: boolean; path: string | null; rowId: string | null; colId: string | null; value: string | null; misaligned: string | null; cellMounted: boolean; frozenColumn: boolean };
  anchor: { prevRowId: string | null; prevTop: number | null; nowTop: number | null; stillDisplayed: boolean; levelChanged: boolean; rowId: string | null };
  changedLevels: string[];
  rowsChangedLevels: string[];
  valuesChangedLevels: Out["valuesChangedLevels"];
  levelFacts: Out["levelFacts"];
  /** The root's displayed rows landed under a new sort or filter in this step. */
  rootQueryLanded: boolean;
  copy: { checked: boolean; offscreenRows: number; mismatches: string[] } | null;
  rangeMarks: { crossesFrozenEdge: boolean; offenders: string[] } | null;
  frozenEdge: { path: string; lastFrozen: string | null; firstScrolling: string | null } | null;
};

export function v(): V | null {
  const x = virt.current as unknown as V | null;
  return x && x.ready ? x : null;
}

/** True when any level reports an offender in `pick`. */
function anyLevel(pick: (l: LevelOut) => boolean): () => boolean {
  return () => {
    const x = v();
    if (!x) return false;
    for (const k of Object.keys(x.levels)) if (pick(x.levels[k]!)) return true;
    return false;
  };
}

/** Whenever `bad` holds it stops holding within one second. */
function settled(bad: () => boolean): Formula {
  return always(now(bad).implies(eventually(() => !bad()).within(1, "seconds")));
}

/** A wheel scroll or one of the custom scroll actions. */
export function isScroll(a: NormalAction): boolean {
  if (a.kind === "Custom") return a.name.indexOf("scroll:") === 0;
  if (a.kind === "other") {
    const raw = a.raw as Record<string, unknown> | null;
    return !!raw && typeof raw === "object" && ("ScrollUp" in raw || "ScrollDown" in raw);
  }
  return false;
}

/**
 * How long after the last scroll event an offset counts as settled. Chrome's
 * animated wheel scroll runs for about 100 to 200 ms; Bombadil's next action
 * starts after about 60 to 90 ms, while it may still be running.
 */
const WHEEL_SETTLE_MS = 250;

/**
 * Read at a state: a wheel event (Bombadil's `ScrollUp` or `ScrollDown`)
 * came less than `WHEEL_SETTLE_MS` before the capture, so the wheel's
 * animation may still be running. The
 * offset may then move during the next step whatever the grid does, and
 * the user's wheel should win over the grid's own scroll. Rules that judge
 * drift across that step skip it. Drift long after a wheel, or after a key,
 * a click, a sort or a load alone, is still judged.
 */
function wheelStillMoving(): boolean {
  const x = v();
  // Not "and the page scrolled since": the first scroll event of an
  // animated wheel scroll can come a frame after the capture.
  return !!x && x.scroll.wheelMs < WHEEL_SETTLE_MS;
}

const K = keys.plain as Record<string, number>;
const MOVE_CODES = [K.ArrowDown, K.ArrowUp, K.ArrowLeft, K.ArrowRight, K.Tab, K.Home, K.End, K.PageUp, K.PageDown, K.Enter];

/** A key that may move the cursor: a plain navigation key, Enter, or a chord. */
function isMoveKey(a: NormalAction): boolean {
  if (a.kind === "PressKey") return MOVE_CODES.indexOf(a.code) >= 0;
  return a.kind === "Custom" && a.name.indexOf("key:") === 0;
}

/**
 * The action may start a reveal of the cursor: a key press (a plain key or
 * a chord), typing (the browser keeps the caret of an open editor in view),
 * or the host's `focusRow` (`host:focus-row`, which reveals the row). The
 * host's `moveCellCursorTo`, `moveRowCursorTo` and `focus` do not reveal.
 */
export function revealsCursor(a: NormalAction): boolean {
  if (a.kind === "PressKey" || a.kind === "TypeText") return true;
  return a.kind === "Custom" && (a.name.indexOf("key:") === 0 || a.name === "host:focus-row");
}

/**
 * Read at a state: the action that led to it may have started a reveal of
 * the cursor (`revealsCursor`). The grid keeps the revealed row in view for
 * a few follow-up frames, which Bombadil runs in the next step.
 */
function revealStillPending(): boolean {
  return revealsCursor(currentAction());
}

/**
 * Read at the state a step starts from: the offset may still move during
 * the step whatever the grid does (a wheel animation or a reveal still
 * running). Rules that judge offset drift across the step skip it.
 */
export function offsetMayBeMoving(): boolean {
  return wheelStillMoving() || revealStillPending();
}

/** After a step, the offset on `axis` is the one before, clamped to the new scroll range, within 1 px. */
export function offsetKept(b: V, a: V, axis: "top" | "left"): boolean {
  const max = axis === "top" ? a.scroll.maxTop : a.scroll.maxLeft;
  return Math.abs(a.scroll[axis] - Math.min(b.scroll[axis], max)) <= 1;
}

export function cursorKey(x: V | null): string {
  const c = x?.cursor;
  return c ? c.path + "|" + c.rowId + "|" + (c.colId ?? "") : "";
}

/**
 * Compares the state before an action with the state after it, in every
 * step. Passes across a new document (reload, remount).
 */
export function step(check: (before: V, after: V, action: NormalAction) => boolean): Formula {
  return always(() => overNextStep(true, check));
}

/**
 * Read at a state: `check` of it, the next state and the action between.
 * Gives `skipped` when either state has no grid or a new document came
 * between (reload, remount). `step` holds the rules to it in every state;
 * the reach rules (properties/viewport.ts) ask that it hold in some state.
 */
export function overNextStep(skipped: boolean, check: (before: V, after: V, action: NormalAction) => boolean): Formula {
  const b = v();
  const e0 = epoch.current;
  return next(() => {
    const a = v();
    if (!b || !a || epoch.current !== e0) return skipped;
    return check(b, a, currentAction());
  });
}

// ---------------------------------------------------------------------------

/**
 * @rule The mounted rows of each level are one unbroken run of its
 *   displayed order, plus pinned rows, in order, each once.
 * @why A window with a hole or rows out of order shows the user rows that
 *   are not where they belong, or blanks between rows.
 *
 * Per level, from the bridge's displayed order: every mounted row is a
 * displayed row, mounted once, in displayed order, and the mounted rows
 * that are not pinned cover every displayed index between the first and the
 * last of them. Today every row is mounted, so the run is the whole list.
 * Settled within one second.
 */
export const windowContiguous = settled(anyLevel((l) => l.window.length > 0));

/**
 * @rule In the header and every mounted row, the mounted cells are one
 *   unbroken run of the column order plus pinned columns, in order, and
 *   each cell sits in its own column's track.
 * @why A cell left out of a row without explicit placement lets the cells
 *   after it slide into the wrong columns.
 *
 * Column order and track offsets come from the bridge (`columns`,
 * `columnGeometry`). Placement is checked on rows in the viewport, for
 * cells that are not frozen (a frozen cell is checked by
 * `frozenColumnsStayInView`). Vacuous under cards. Settled within one
 * second.
 */
export const columnWindowContiguous = settled(anyLevel((l) => l.columns.length > 0));

/**
 * @rule The cursor row, the editing row and the selection-anchor row are
 *   always mounted, wherever the view is scrolled.
 * @why The keyboard, the editor and Shift-extension act on these rows; if
 *   one unmounts, focus drops to the page or the edit is lost.
 *
 * Strict. Rows that are not displayed (a collapsed branch, a hidden child
 * level) are not claimed. Passes trivially while every row is mounted.
 */
export const pinnedRowsMounted = always(() => !anyLevel((l) => l.pinnedRows.length > 0)());

/**
 * @rule The cursor column, the editing column, the selection-anchor column,
 *   the row-header column and the frozen columns are always mounted, in the
 *   header and in every mounted row of their level.
 * @why Keyboard moves and edits start from these columns, and frozen and
 *   row-header columns must stay on screen.
 *
 * Strict. A column being resized is meant to count too, but a resize is
 * one drag inside one action, so no captured state is mid-resize; see the
 * lane report's Open list.
 */
export const pinnedColumnsMounted = always(() => !anyLevel((l) => l.pinnedColumns.length > 0)());

/**
 * @rule Each mounted header cell has the same left edge and width as the
 *   body cells of its column, within 1 px.
 * @why A header out of line with its column labels the wrong data.
 *
 * Checked on rows in the viewport. Vacuous under cards. Settled within one
 * second.
 */
export const headerAlignsWithBody = settled(anyLevel((l) => l.header.length > 0));

/**
 * @rule Scrolling does not move keyboard focus.
 * @why A keyboard user who scrolls with the wheel and then types must
 *   still be typing into the grid, at the same place.
 *
 * After a scroll action, focus is of the same kind, in the same level, as
 * before (the grid root, an editor, a control or the page). The grid keeps
 * focus on its root and shows the cursor with `data-cell-status`, so a
 * design that unpins the cursor row by design still keeps focus on the
 * root, which this allows. Never on `<body>` unless it was there before.
 *
 * A step in which some level's displayed rows also changed (a load, sort
 * or filter answer landing during the scroll, with `source=rest`) is not
 * judged: the grid may close an edit when its data changes, and that is
 * not the scroll's doing.
 */
export const focusSurvivesScroll = step((b, a, act) => !isScroll(act) || focusKeptOver(b, a));

/**
 * Across one step: focus is of the same kind, in the same level. Holds when
 * some level's displayed rows (or their expansion) changed in the step; a
 * level's status flipping alone, `refreshing` and back with the same rows,
 * does not excuse a lost focus. The rules that call it
 * (`focusSurvivesScroll`, `focusKeptAcrossResize` in properties/viewport.ts)
 * choose which steps it judges.
 */
export function focusKeptOver(b: V, a: V): boolean {
  if (a.rowsChangedLevels.length > 0) return true;
  return a.focus.kind === b.focus.kind && a.focus.path === b.focus.path;
}

/**
 * @rule After a key that moves the cursor, the cursor cell is mounted and
 *   inside the viewport, clear of frozen columns, within one second.
 * @why The user must see where the keyboard took them; under a window the
 *   target may not exist in the DOM until the grid scrolls to it.
 *
 * Applies to plain navigation keys, Enter and the key chords (Ctrl+End,
 * Shift+PageDown and so on) when the cursor lands on another cell. "Inside"
 * on an axis means the visible part is at least the smaller of the cell's
 * size and the viewport's, so a cell wider than the viewport passes once it
 * fills it. A cell that is not frozen must also be clear of the frozen
 * columns' right edge; one wider than the area right of that edge passes
 * when its left edge sits at the frozen edge (the grid aligns it there). "After" is the state Bombadil captures once the
 * page has settled and painted a frame, or, if the grid is still drawing,
 * a state reached from there by `Wait` alone within one second; any other
 * action in between (a click, a scroll, another key) ends the chance. A
 * step in which the cursor's level got new displayed rows (a sort or filter
 * answer landing) is not judged, nor one that starts while a wheel scroll
 * may still be animating (`wheelStillMoving`).
 */
export const cursorMoveScrollsIntoView = always(() => {
  const k0 = cursorKey(v());
  const e0 = epoch.current;
  const moving = wheelStillMoving();
  return next(() => {
    const x = v();
    if (!x || epoch.current !== e0 || !x.cursor || moving) return true;
    if (!isMoveKey(currentAction())) return true;
    const k1 = cursorKey(x);
    if (k1 === k0) return true;
    // New rows landed in the cursor's level in the same step (a REST sort
    // or filter answer): they move the row after the key revealed it, as
    // they do with virtualization off.
    if (x.changedLevels.indexOf(x.cursor.path) >= 0) return true;
    const shown = (y: V | null) => !y || epoch.current !== e0 || !y.cursor || y.cursor.hidden === null;
    if (shown(x)) return true;
    const follow = (): boolean | Formula => {
      const y = v();
      if (shown(y)) return true;
      if (currentAction().kind !== "Wait") return false;
      return next(follow);
    };
    return eventually(() => shown(v()) || currentAction().kind !== "Wait").within(1, "seconds").and(next(follow));
  });
});

/**
 * @rule Scrolling neither closes an open editor, nor moves it off its
 *   cell, nor changes its text.
 * @why An editor that drifts off its cell, or closes on scroll and drops
 *   the draft, loses the user's typing (D6: the editing row stays mounted
 *   and the editor stays open).
 *
 * After a scroll action, at once: an editor open before is still open, on
 * the same cell, with the same text, its cell is mounted, and its overlay
 * sits where it sat before relative to the cell (the left, top, width and
 * height offsets from the cell, within 1 px, are the same as before the
 * scroll; on today's grid they are all 0 unless the row moved for another
 * reason, see `editorStaysOnCell`). A scroll that puts an overlay that was
 * already off its cell back onto it passes: the misplacement is
 * `editorStaysOnCell`'s failure, not this step's. Steps in which some
 * level's displayed rows also changed are not judged, as in
 * `focusSurvivesScroll`.
 *
 * An editor on a frozen cell is judged in full: the grid draws frozen
 * columns itself (`frozen=N` is the grid's `frozenColumns`), and its overlay
 * must stay with the cell.
 */
export const editorFollowsCell = step((b, a, act) => !isScroll(act) || editorKeptOver(b, a));

/**
 * Across one step: the editor rules judge it (`editorKeptOver`). An editor
 * was open before and no level's displayed rows changed in the step (an
 * editor on a frozen cell is judged too).
 * `reachScrollWhileEditing` (properties/viewport.ts) asks that it come up.
 */
export function editorStepJudged(b: V, a: V): boolean {
  return b.editor.open && a.changedLevels.length === 0;
}

/**
 * Across one step: an editor open before is still open on the same cell,
 * with the same text, its cell mounted and its overlay at the same offsets
 * from the cell (or back on it). Holds on a step it does not judge
 * (`editorStepJudged`). The rules that call it (`editorFollowsCell`,
 * `editorKeptAcrossResize` in properties/viewport.ts) choose which actions
 * it judges.
 */
export function editorKeptOver(b: V, a: V): boolean {
  if (!editorStepJudged(b, a)) return true;
  return a.editor.open && a.editor.path === b.editor.path && a.editor.rowId === b.editor.rowId &&
    a.editor.colId === b.editor.colId && a.editor.value === b.editor.value &&
    a.editor.cellMounted && (a.editor.misaligned === b.editor.misaligned || a.editor.misaligned === null);
}

/**
 * @rule While an editor is open, its overlay has the left, top, width and
 *   height of its cell, within 1 px.
 * @why An editor left where its row used to be types into what looks like
 *   another row.
 *
 * Settled within one second. Fails today (grid bug, see the r0-props
 * report): the overlay is placed by measuring the cell and is measured
 * again only on the level root's own scroll, a window resize, or a resize
 * of the cell or the root. When the editing row moves without changing size
 * (a child level loading or expanding above it, a regroup; a host sort or
 * refetch of the level now saves and closes the edit first), the overlay
 * stays where the row was. Runs from the known specs
 * (spec/known-*.ts), not the main ones.
 */
export const editorStaysOnCell = settled(() => {
  const x = v();
  return !!x && x.editor.open && (x.editor.misaligned !== null || !x.editor.cellMounted);
});

/**
 * @rule Column widths do not change across a scroll, in either direction.
 * @why Columns that resize as you scroll make the grid jitter and the text
 *   jump under the reader (problem statement item 5).
 *
 * Widths come from the bridge's column geometry, which covers columns that
 * are off screen too. After a scroll action, each level present before and
 * after has the same widths (to 0.1 px). Steps in which some level's
 * displayed rows or their values also changed are not judged (new content
 * may size a content-sized column, core/geometry/content-width.ts), as in
 * `focusSurvivesScroll`; nor are steps in which the viewport's width
 * changed (a vertical scrollbar came or went as rows landed or left): `fill`
 * columns share that width.
 */
export const columnWidthsStable = step((b, a, act) => {
  if (!isScroll(act) || a.changedLevels.length > 0 || a.valuesChangedLevels.length > 0) return true;
  if (b.view.right - b.view.left !== a.view.right - a.view.left) return true;
  for (const path of Object.keys(b.levels)) {
    const lb = b.levels[path]!;
    const la = a.levels[path];
    if (!la || lb.widths === "" || la.widths === "") continue;
    if (lb.widths !== la.widths) return false;
  }
  return true;
});

/** Per custom-action name, how many dispatches found their target (extract/core.ts `actionLog`). */
function hits(): Record<string, number> {
  const log = actionLog.current as { hits?: Record<string, number> } | null;
  return (log && log.hits) || {};
}

function anchorRule(names: string[], withWait: boolean): Formula {
  return always(() => {
    const e0 = epoch.current;
    const h0 = hits();
    const moving = wheelStillMoving();
    return next(() => {
      const x = v();
      if (!x || epoch.current !== e0 || moving) return true;
      const act = currentAction();
      const isWait = withWait && act.kind === "Wait";
      const named = act.kind === "Custom" && names.indexOf(act.name) >= 0;
      if (!named && !isWait) return true;
      // An anchor action that found no target changed nothing; any small
      // drift in that step is the tail of an earlier (animated) wheel
      // scroll, not this rule's concern.
      if (named && act.kind === "Custom" && (hits()[act.name] ?? 0) <= (h0[act.name] ?? 0)) return true;
      const an = x.anchor;
      // A Wait in which the anchor row's own level got new rows is a sort,
      // filter or refetch answer landing (with `source=rest`): that is the
      // known rule's case, not a load above the viewport.
      if (isWait && an.levelChanged) return true;
      return anchorHeld(x);
    });
  });
}

/**
 * Read at the state after a step: the previous state's first fully visible
 * row, if still displayed, is mounted at the same top within 1 px, unless
 * the scroll range no longer reaches the offset that would need (the
 * content got shorter than the offset). The rules that call it choose the
 * steps it judges.
 */
export function anchorHeld(x: V): boolean {
  const an = x.anchor;
  if (an.prevRowId === null || an.prevTop === null || !an.stillDisplayed) return true;
  if (an.nowTop === null) return false;
  const drift = an.nowTop - an.prevTop;
  if (Math.abs(drift) <= 1) return true;
  const needed = x.scroll.top + drift;
  return needed < -1 || needed > x.scroll.maxTop + 1;
}

/**
 * @rule When rows above the viewport expand, collapse or load, the first
 *   fully visible row stays where it was on screen (within 1 px).
 * @why A view that jumps when something off screen changes loses the
 *   user's place (problem statement item 5).
 *
 * Applies to `anchor:toggle-above` (host-API expand or collapse of a root
 * row wholly above the viewport) and `Wait` (a load landing). The first
 * fully visible row before the action must, if still displayed, be mounted
 * at the same top within 1 px, unless the scroll range no longer reaches
 * the offset that would need. A `Wait` in which the anchor row's own level
 * got new displayed rows (a sort, filter or refetch answer) is left to
 * `scrollKeptOnSortAndFilter`, as are sorts and filters.
 *
 * Known failure on today's grid (it runs from the known specs,
 * spec/known-*.ts): the grid keeps no anchor of its own. The
 * browser's scroll anchoring (`overflow-anchor`) holds on most shapes, but
 * not all: on a tree-mixed level with `wide=50`, an expand or collapse just
 * above the viewport moves the row by one or more row heights. A windowed
 * grid will not get the browser's anchoring for free either.
 */
export const scrollAnchorStable = anchorRule([TOGGLE_ABOVE_ACTION], true);

/**
 * @rule When the level is sorted or filtered, the scroll offset stays where
 *   it was, clamped to the new scroll range. The view shows the new first
 *   rows at the same offset; it does not follow the row that was first.
 * @why Owner ruling (round 3): a sort at the top of the list must show the
 *   new top rows, as the grid without virtualization does. Anchoring is
 *   for rows that change height or count in place (`scrollAnchorStable`).
 *
 * Applies to the step in which the root's displayed rows land under a new
 * sort or filter (the extractor's `rootQueryLanded`). With the memory
 * source that is the `anchor:sort` or `anchor:filter` step itself; with
 * `source=rest` the answer lands 100 ms or more after the request, usually
 * in a `Wait` or another action two or three steps later, and that step is
 * the one judged (f3b-scroll-tests: judging the request step, a grid that
 * jumped on sort passed every REST run). The step's action must not scroll
 * on its own: a `Wait`, `anchor:sort` or `anchor:filter`; a landing during
 * a key, click or wheel step is not judged. After the step, the scroll
 * offset is the one before, or the new maximum when the content got
 * shorter, within 1 px. A step that starts while the offset is still moving
 * (the tail of an animated wheel scroll from the step before) is not judged.
 *
 * Nor is a step that comes straight after an action that may reveal the
 * cursor (`revealStillPending`: a key, typing, `host:focus-row`). A key
 * that moves the cursor, opens or closes an editor reveals the cursor's
 * row, and the grid keeps that row in view for the next few frames while
 * rows drawn around it are measured. Bombadil runs no frame between
 * two actions, so those frames run in the sort's step, and the scroll they
 * make lands in it (d1-default: every failure 30 to 60 ms after a key).
 * A sort or filter after any other action (a click, a wait, another host
 * call, a wheel scroll that has settled) is judged in full.
 */
export const scrollKeptOnSortAndFilter = always(() => {
  const e0 = epoch.current;
  const b = v();
  const moving = offsetMayBeMoving();
  return next(() => {
    const a = v();
    if (!a || !b || epoch.current !== e0 || moving) return true;
    if (!a.rootQueryLanded) return true;
    const act = currentAction();
    const keepsOffset =
      act.kind === "Wait" ||
      (act.kind === "Custom" && (act.name === "anchor:sort" || act.name === "anchor:filter"));
    if (!keepsOffset) return true;
    return offsetKept(b, a, "top");
  });
});

/**
 * @rule Each level's body is as tall as the rows it stands for: the sum of
 *   its displayed rows' heights and its open child levels, within a
 *   tolerance that is 2 px once every row has been measured.
 * @why A wrong total height makes the scrollbar lie and the last rows
 *   unreachable or followed by blank space.
 *
 * Heights are measured whenever a row (or a child level's block) is
 * mounted and remembered by row id; a row never mounted counts at the
 * median measured height of the rows of its own kind (data, group, footer,
 * ...), and adds that kind's spread of measured heights to the tolerance.
 * Where rows of one kind differ in height (wide content) and many are
 * unmounted, the tolerance still grows with them: the rule is loosest on
 * long levels of mixed row heights and exact where every row of a kind has
 * one height. A level with an open child level never measured is not
 * claimed, nor one whose child-level block has changed (the status,
 * displayed rows or expansion of a level in it) since it was last mounted. Settled within one second. With every row mounted, as today,
 * nothing is estimated and the tolerance is 2 px.
 */
export const totalHeightTrue = settled(anyLevel((l) => {
  const t = l.totalHeight;
  return !!t && t.unknownBlocks === 0 && Math.abs(t.body - t.predicted) > t.tolerance;
}));

/**
 * @rule Each grid's `aria-rowcount` and `aria-colcount`, each row's
 *   `aria-rowindex` and each cell's `aria-colindex` agree with the
 *   displayed order and the column order.
 * @why A screen reader under a window can only learn the true size and the
 *   position of what it reads from these attributes (problem statement
 *   item 4).
 *
 * Header rows count first (indexes 1 to h); a displayed row at index i has
 * `aria-rowindex` h + i + 1; a cell's `aria-colindex` is its column's
 * position, 1-based (plus the row-header gutter track). The grid writes these
 * itself while it virtualizes rows (virtualization/aria-rows.ts, column
 * layout), so the rule claims nothing for a level whose root has no
 * `data-grid-virtualized`. Proof: `aria-off-by-one` in scratch/virt-broken.ts.
 * Settled within one second.
 */
export const ariaIndexes = settled(anyLevel((l) => l.aria.length > 0));

/**
 * @rule Copying a range gives one field per cell, and each data cell's
 *   field stands for its stored value, also for rows that are off screen.
 * @why Copy must not depend on what is mounted: under a window most of a
 *   large range is not in the DOM.
 *
 * Checked on the state where a new copy arrived, against the bridge's
 * range (or the cursor cell), displayed order, column order and stored
 * values. A field stands for a value as a reader reads it: a number read
 * back from its text, a select's label, other values as stored, nothing as
 * an empty field. Row-selection and lookup columns and structural rows are
 * not claimed. The extractor counts the range's rows that were off screen,
 * as evidence the case was reached.
 *
 * Two grid outputs (the clipboard text and the model) are compared; the
 * range itself is the grid's model, so the rule does not check which cells a
 * copy should cover. Accepted: the same limit holds for every range rule.
 */
export const rangeCopyOffscreen = always(() => {
  const x = v();
  return !x || !x.copy || !x.copy.checked || x.copy.mismatches.length === 0;
});

// ---------------------------------------------------------------------------
// Frozen columns (problem statement item 6). Vacuous with `frozen=0`.

/**
 * @rule Frozen header and body cells stay where they are at horizontal
 *   scroll 0, whatever the horizontal scroll.
 * @why Frozen columns are there to keep the row's identity in view while
 *   the rest scrolls.
 *
 * A frozen cell's left edge equals the level's content left plus the
 * scroll offset plus its track offset, within 1 px, on rows in the
 * viewport. Settled within one second.
 */
export const frozenColumnsStayInView = settled(anyLevel((l) => l.frozenInView.length > 0));

/**
 * @rule Frozen cells stay lined up with their rows: the same top and
 *   bottom as the row they belong to, within 1 px.
 * @why A frozen part drawn apart from the scrolling part can drift and
 *   label the wrong row.
 *
 * Settled within one second.
 */
export const frozenCellsAlignWithRows = settled(anyLevel((l) => l.frozenRows.length > 0));

/**
 * @rule Tab and ArrowRight from the last frozen column go to the first
 *   scrolling column of the same row; Shift+Tab and ArrowLeft from there
 *   come back.
 * @why The frozen edge must not swallow or skip a column for the keyboard.
 *
 * Only with no editor open before the key, and with DOM focus on the
 * cursor's level (keys act on the focused level), and not in a step where
 * that level's displayed rows changed (a load landed and may have re-anchored
 * the cursor first). Visibility of the target
 * (clear of the frozen part) is `cursorMoveScrollsIntoView`'s job.
 */
export const frozenEdgeKeyMoves = always(() => {
  const b = v();
  const e0 = epoch.current;
  const edge = b?.frozenEdge;
  const c = b?.cursor;
  if (!b || !edge || !c || !c.colId || b.editor.open || !edge.lastFrozen || !edge.firstScrolling) return true;
  // The key acts on the level that holds DOM focus. With focus on another
  // level (a click on a nested header moves it there and leaves the cursor
  // behind), the key is not a move from this cursor.
  if (b.focus.kind !== "grid" || b.focus.path !== c.path) return true;
  const atLast = c.colId === edge.lastFrozen;
  const atFirst = c.colId === edge.firstScrolling;
  if (!atLast && !atFirst) return true;
  return next(() => {
    const a = v();
    if (!a || epoch.current !== e0 || !a.cursor) return true;
    // A load that landed in the same step (a REST refetch's answer) may
    // re-anchor the cursor to another row before the key acts.
    if (a.rowsChangedLevels.indexOf(c.path) >= 0) return true;
    const act = actionOf(lastAction.current);
    const fwd = (act.kind === "PressKey" && (act.code === K.Tab || act.code === K.ArrowRight));
    const back = (act.kind === "PressKey" && act.code === K.ArrowLeft) || (act.kind === "Custom" && act.name === "key:Shift+Tab");
    if (atLast && fwd) return a.cursor.rowId === c.rowId && a.cursor.colId === edge.firstScrolling;
    if (atFirst && back) return a.cursor.rowId === c.rowId && a.cursor.colId === edge.lastFrozen;
    return true;
  });
});

/**
 * @rule A range that crosses the frozen edge marks every mounted cell in it,
 *   on both sides of the edge.
 * @why Range selection and copy must work across the frozen edge.
 *
 * Every mounted cell inside the bridge's range in the cursor's level shows
 * `in-selection` (or is the cursor). Strict: the grid draws range marks in
 * the same render as the range, and a range across the edge often lasts
 * only a few states.
 *
 * Consistency check, not a correctness check: the range comes from the
 * bridge (`interaction().perLevel[path].cellSelection`) and the marks from the
 * grid's own `data-cell-status`, both from one controller state, so a wrong
 * anchor or head passes if the grid draws it consistently. No independent
 * record of which cells the user selected exists in the reader; what it
 * proves is the drawing step across the frozen edge (mode `frozen-range-marks`
 * in scratch/virt-broken.ts wipes the marks from frozen cells).
 */
export const frozenRangeMarks = always(() => {
  const x = v();
  return !x || !x.rangeMarks || x.rangeMarks.offenders.length === 0;
});

/** Never fails: keeps a run going once every other rule is decided. */
export const virtStatesCaptured = always(() => true);
