// Rules for row selection: what a user's gesture does to the set of
// selected rows.
//
// Where the rules come from. Each rule rests on the presets' public
// documentation (the doc comments on the exported presets and on
// `SelectedRowsSync`, core/types/interaction.ts) or on what a checkbox
// means to a user. None restates how the grid computes a selection, routes
// a press, or keeps its Shift anchor: the rules read the screen before and
// after a gesture and relate the two. Gestures the documentation does not
// describe (a Shift press on a data cell, a Ctrl-click on a cell-grid row)
// make no claim. In particular:
//
// - Two attributes the grid derives from one value are never compared with
//   each other (a row's `aria-selected` and its checkbox's tick both come
//   from the row's interaction status; `data-row-selectable` and the
//   checkbox's `disabled` both come from the row kind's capability). Such a
//   check can only fail by editing the DOM.
// - The selection a preset derives from the active row is not re-derived
//   here.
// - Whether a row a filter or collapse hid is selected again when it shows
//   again is an open question for the owner (RS-1 in the plan); no rule
//   claims either way.
//
// The documented gestures:
//
// - A checkbox click toggles its row; a Shift-click on a checkbox extends
//   the selection to its row (the usual checkbox-list convention).
// - Shift+Space toggles the selection from the current cell or row cursor
//   (`SelectedRowsSync`).
// - `ROW_MULTISELECT_LIST`: Cmd-click or Ctrl-click toggles a row,
//   Shift-click extends the selection from the row cursor, Shift+arrows
//   extend the selection. (After a checkbox tick or a Shift key the grid
//   extends from its Shift anchor, not the cursor; the rules claim only the
//   case where the two agree, see RS-5.)
// - Moving the cursor does not replace the selected rows
//   (`CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`; `RowCursor` and
//   `RowSelection` are separate values, core/types/row-selection.ts).
//
// Runs in Bombadil's engine (plain ES2021, no DOM). Reads the `rs` reader
// (extract/row-selection.ts), `epoch` and `lastAction`.
import { always, next, type Formula } from "@antithesishq/bombadil";
import { epoch } from "../extract/core.ts";
import { rs, type Rs } from "../extract/row-selection.ts";
import { currentAction, rowsWindowed, type NormalAction } from "../lib/formulas.ts";
import { reached } from "../lib/reach.ts";
import columnsJson from "../../shared/columns.json";

const SELECT_COL = columnsJson.rowSelectionColumn;

// What the grid is configured to do comes from the mounted runtime's live
// `selectedRows` (`x.sel`, extract/row-selection.ts), not from a copy of the
// presets kept here. The preset name is read only for `ROW_MULTISELECT_LIST`,
// whose mouse and Shift-key gestures are documented on that preset alone.
const LIST = "ROW_MULTISELECT_LIST";

/** `selectedRows: { kind: "none" }`. */
function noSelection(x: Rs): boolean {
  return x.sel.kind === "none";
}

/** `selectedRows: { mode: "single" }`, whatever its sync. */
function single(x: Rs): boolean {
  return x.sel.kind === "enabled" && x.sel.mode === "single";
}

/** `selectedRows: { mode: "multi", sync: "independent" }`. */
function multi(x: Rs): boolean {
  return x.sel.kind === "enabled" && x.sel.mode === "multi" && x.sel.sync === "independent";
}

/**
 * A selection the user's gestures store (`sync: "independent"`). With
 * `follows-active-row` the selection is derived from the active row and the
 * stored one is ignored (`SelectedRowsSync`), so the gesture rules make no
 * claim there.
 */
function isStored(x: Rs): boolean {
  return x.sel.kind === "enabled" && x.sel.sync === "independent";
}

// ---------------------------------------------------------------------------
// Reading a state (Boa side)

type Level = { order: string[]; flags: Record<string, string> };

function cur(): Rs {
  return rs.current as unknown as Rs;
}

function levelOf(x: Rs, path: string): Level | null {
  const l = x.levels[path];
  if (!l) return null;
  const order: string[] = [];
  const flags: Record<string, string> = {};
  if (l.rows !== "") {
    for (const line of l.rows.split("\n")) {
      const t = line.indexOf("\t");
      const id = t < 0 ? line : line.slice(0, t);
      order.push(id);
      flags[id] = t < 0 ? "" : line.slice(t + 1);
    }
  }
  return { order, flags };
}

function has(l: Level, id: string, flag: string): boolean {
  const f = l.flags[id];
  return f !== undefined && f.indexOf(flag) >= 0;
}
const sel = (l: Level, id: string) => has(l, id, "S");
const selectable = (l: Level, id: string) => has(l, id, "s");
const shown = (l: Level, id: string) => l.flags[id] !== undefined;

function selectedIds(l: Level): string[] {
  return l.order.filter((id) => sel(l, id));
}

/** The row marked `data-row-active` in a level: the row the cursor is on. */
function activeIn(l: Level | null): string | null {
  if (!l) return null;
  for (const id of l.order) if (has(l, id, "a")) return id;
  return null;
}

/** Rows from `a` to `b`, both included, in `l`'s order; [] when either is missing. */
function between(l: Level, a: string, b: string): string[] {
  const i = l.order.indexOf(a), j = l.order.indexOf(b);
  if (i < 0 || j < 0) return [];
  return l.order.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/** The unbroken run of selected rows around `id`; rows that cannot be selected do not break it. */
function runAround(l: Level, id: string): string[] {
  const i = l.order.indexOf(id);
  if (i < 0) return [];
  const inRun = (k: number) => sel(l, l.order[k]) || !selectable(l, l.order[k]);
  let lo = i, hi = i;
  while (lo > 0 && inRun(lo - 1)) lo--;
  while (hi < l.order.length - 1 && inRun(hi + 1)) hi++;
  return l.order.slice(lo, hi + 1);
}

/**
 * `la`'s flags in each order a gesture may have used: the order after it,
 * and the order before it (rows still on screen). A REST refetch landing in
 * the same step can re-sort the level, so the grid may have taken a range in
 * either order (as `inSomeOrder` in properties/interaction.ts).
 */
function inEitherOrder(lb: Level, la: Level): Level[] {
  return [la, { order: lb.order.filter((id) => shown(la, id)), flags: la.flags }];
}

// ---------------------------------------------------------------------------
// Which documented gesture an action was. Only the action itself is read
// (its name, the row it names, the key), plus where the cursor was.

type Gesture =
  /** Toggle `rowId` in `path`. */
  | { kind: "toggle"; path: string; rowId: string; by: "checkbox" | "row" | "key" }
  /** Extend to `rowId` in `path`; `from` is the row cursor before, when the gesture is documented to extend from it. */
  | { kind: "extend"; path: string; rowId: string; by: "checkbox" | "row" | "key"; from: string | null }
  /** Does not select: waits, sorts, filters, chevrons, paging, resizing, plain cursor keys. */
  | { kind: "neutral"; cursorKey?: boolean }
  /** `ROW_MULTISELECT_LIST`: a plain press on a row (not on its checkbox). Puts the row cursor there; what it does to the selection is not documented. */
  | { kind: "press"; path: string }
  | { kind: "other" };

const CURSOR_KEYS = [33, 34, 35, 36, 37, 38, 39, 40]; // PageUp, PageDown, End, Home, arrows
const SHIFT_MOVES = [
  "key:Shift+ArrowUp", "key:Shift+ArrowDown", "key:Shift+Home", "key:Shift+End", "key:Shift+PageUp", "key:Shift+PageDown",
  "key:Ctrl+Shift+ArrowUp", "key:Ctrl+Shift+ArrowDown", "key:Meta+Shift+ArrowUp", "key:Meta+Shift+ArrowDown",
];

function gestureOf(b: Rs, a: Rs, act: NormalAction): Gesture {
  if (act.kind === "Wait" || act.kind === "SetViewport" || act.kind === "MouseDrag") return { kind: "neutral" };
  if (act.kind === "PressKey") {
    return CURSOR_KEYS.indexOf(act.code) >= 0 && b.focusPath !== null ? { kind: "neutral", cursorKey: true } : { kind: "other" };
  }
  if (act.kind === "Click") {
    const id = act.testId || "";
    if (b.preset === LIST && id.indexOf("cell:") === 0 && id.slice(id.lastIndexOf(":") + 1) !== SELECT_COL) {
      return { kind: "press", path: id.slice(5, id.lastIndexOf(":")) };
    }
    const neutral = id.indexOf("header:") === 0 || id === "tree-toggle" || id === "expand-toggle" || id.indexOf("fixture-page-") === 0;
    return neutral && !pressedACell(b, a) ? { kind: "neutral" } : { kind: "other" };
  }
  if (act.kind !== "Custom") return { kind: "other" };
  const n = act.name;
  const s = (i: number) => String(act.args[i] ?? "");
  if (n === "select:checkbox" || n === "select:ctrl-checkbox" || n === "select:meta-checkbox") {
    return { kind: "toggle", path: s(0), rowId: s(1), by: "checkbox" };
  }
  if (n === "select:shift-checkbox") return { kind: "extend", path: s(0), rowId: s(1), by: "checkbox", from: null };
  if (n === "filter" || n === "click:shift-header") return { kind: "neutral" };
  if (n === "key:Shift+Space" && b.focusPath !== null) {
    const r = activeIn(levelOf(b, b.focusPath));
    return r !== null ? { kind: "toggle", path: b.focusPath, rowId: r, by: "key" } : { kind: "other" };
  }
  if (b.preset !== LIST) return { kind: "other" };
  // ROW_MULTISELECT_LIST's documented mouse and key gestures.
  if (n === "click:ctrl-cell" || n === "click:meta-cell") return { kind: "toggle", path: s(0), rowId: s(1), by: "row" };
  if (n === "click:shift-cell") {
    return { kind: "extend", path: s(0), rowId: s(1), by: "row", from: activeIn(levelOf(b, s(0))) };
  }
  if (SHIFT_MOVES.indexOf(n) >= 0 && b.focusPath !== null) {
    const from = activeIn(levelOf(b, b.focusPath));
    const to = activeIn(levelOf(a, b.focusPath));
    if (from === null || to === null || from === to) return { kind: "other" };
    return { kind: "extend", path: b.focusPath, rowId: to, by: "key", from };
  }
  return { kind: "other" };
}

/**
 * A `Click` aimed at a control that owns its press (a chevron, a header, a
 * page button: none moves the cursor) moved the active row of the focused
 * level although that row is still on screen: the press landed on a cell.
 * The page moved under the click's point within the step (a REST answer
 * adding an error band above it), and a plain cell press clears row
 * selection, as documented. A refresh that removes the cursor's row moves
 * the cursor too, but then that row is gone, so this does not excuse it.
 */
function pressedACell(b: Rs, a: Rs): boolean {
  // Focus outside the grid before: the press shows as the active row moving
  // in the level that took focus (that row still on screen).
  if (b.focusPath === null) {
    if (a.focusPath === null) return false;
    const was0 = activeIn(levelOf(b, a.focusPath));
    const la0 = levelOf(a, a.focusPath);
    return was0 !== null && !!la0 && shown(la0, was0) && activeIn(la0) !== was0;
  }
  const was = activeIn(levelOf(b, b.focusPath));
  const la = levelOf(a, b.focusPath);
  if (was === null || !la || !shown(la, was)) return false;
  return a.focusPath !== b.focusPath || activeIn(la) !== was;
}

/** A transition rule over consecutive states of one document, both ready. */
function step(check: (b: Rs, a: Rs, g: Gesture) => boolean): Formula {
  return always(() => {
    const b = cur();
    const e0 = epoch.current;
    return next(() => {
      const a = cur();
      if (epoch.current !== e0 || !b.ready || !a.ready || a.preset !== b.preset) return true;
      return check(b, a, gestureOf(b, a, currentAction()));
    });
  });
}

/** Two consecutive transitions of one document: `check(s1, g1, s2, g2, s0)`. */
function twoSteps(check: (s1: Rs, g1: Gesture, s2: Rs, g2: Gesture, s0: Rs) => boolean): Formula {
  return always(() => {
    const s0 = cur();
    const e0 = epoch.current;
    return next(() => {
      const s1 = cur();
      if (epoch.current !== e0 || !s0.ready || !s1.ready) return true;
      const g1 = gestureOf(s0, s1, currentAction());
      if (g1.kind === "other") return true;
      const e1 = epoch.current;
      return next(() => {
        const s2 = cur();
        if (epoch.current !== e1 || !s2.ready) return true;
        return check(s1, g1, s2, gestureOf(s1, s2, currentAction()), s0);
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Configuration (strict)

/**
 * @rule A preset without row selection never marks a row as selected.
 * @why A grid configured without row selection must not show one.
 *
 * When the mounted runtime's `selectedRows` is `{ kind: "none" }` (today
 * `CELL_EDITING_GRID`, `CELL_EDITING_NO_SELECTION_GRID`,
 * `CELL_GRID_WITH_ACTIVE_ROW`): no row has `aria-selected="true"`.
 *
 * The grid refuses every public way to store a selection under such a
 * preset, so scratch/rs-broken.ts can only edit the DOM; the grid break is the
 * `selection-without-config` mutant (scratch/tree-grouped-mutants.mjs).
 */
export const noSelectionWithoutConfig = always(() => {
  const x = cur();
  if (!x.ready || !noSelection(x)) return true;
  for (const p of Object.keys(x.levels)) if (selectedIds(levelOf(x, p)!).length > 0) return false;
  return true;
});

/**
 * @rule A single-row selection never marks two rows in one level.
 * @why "Single" means one operation target; two would act on a row the user
 *   did not mean.
 *
 * When the mounted runtime's `selectedRows` has `mode: "single"` (today
 * `CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW`, and, following the active
 * row, `CELL_PRIMARY_WITH_SIDE_PANEL_ROW`, `ROW_PRIMARY_MASTER_DETAIL` and
 * its activation variant): at most one row per level is marked selected.
 *
 * The grid normalizes a stored single-row selection at every write, so
 * scratch/rs-broken.ts can only edit the DOM; the grid break is the
 * `single-selects-two` mutant (scratch/tree-grouped-mutants.mjs).
 */
export const singleSelectionAtMostOne = always(() => {
  const x = cur();
  if (!x.ready || !single(x)) return true;
  for (const p of Object.keys(x.levels)) if (selectedIds(levelOf(x, p)!).length > 1) return false;
  return true;
});

// ---------------------------------------------------------------------------
// Gestures (transition)

/**
 * @rule A toggle flips the selection of the row it names, and selects no
 *   other row.
 * @why Ticking one row must not tick any row the user did not touch, and in
 *   a multi-row selection must not untick one either.
 *
 * Toggles: a plain, Ctrl or Meta click on a row's checkbox; Shift+Space on
 * the focused level's cursor row; in `ROW_MULTISELECT_LIST`, a Ctrl or Meta
 * click on a row. Runtimes whose selection the gestures store (`sync:
 * "independent"`, read live). The named row's selected
 * state flips, unless its checkbox is disabled or the row cannot be
 * selected, in which case nothing changes. No other row becomes selected. In
 * a multi-row preset, no other row of the level on screen before and after
 * becomes unselected either.
 *
 * Windowed: under a declared row window, rows that were not mounted before
 * the gesture are not judged (their earlier state is not on screen). Weaker:
 * a row the gesture wrongly selects while it scrolls into view is missed.
 */
export const toggleFlipsOnlyThatRow = step((b, a, g) => {
  if (g.kind !== "toggle" || !isStored(b)) return true;
  const lb = levelOf(b, g.path), la = levelOf(a, g.path);
  if (!lb || !la || !shown(lb, g.rowId) || !shown(la, g.rowId)) return true;
  const can = selectable(lb, g.rowId) && !has(lb, g.rowId, "d");
  const many = multi(b);
  // Under a declared row window a row mounted by this step was not on
  // screen before, so its earlier state is unknown: no claim on it.
  const windowed = rowsWindowed();
  for (const id of la.order) {
    if (windowed && id !== g.rowId && !shown(lb, id)) continue;
    const before = shown(lb, id) && sel(lb, id);
    const after = sel(la, id);
    if (id === g.rowId && can) {
      if (after === before) return false;
      continue;
    }
    if (after && !before) return false;
    if (many && before && !after) return false;
  }
  return true;
});

/**
 * @rule An extending gesture selects the row it reaches, and every row it
 *   adds lies in one unbroken run of selected rows with that row.
 * @why Shift-click and Shift+arrow select a contiguous block; a gap or a
 *   stray row far away would act on rows the user never chose.
 *
 * Extends: a Shift-click on a checkbox; in `ROW_MULTISELECT_LIST`, a
 * Shift-click on a row and Shift with the vertical arrows, Home, End or the
 * Page keys (the head is the row cursor after the key; no claim when the
 * cursor did not move). The head is selected, and every row selected after
 * but not before lies in the run of selected rows around the head (rows that
 * cannot be selected do not break a run). No claim when the head cannot be
 * selected or is not on screen. Runs and spans are taken in the order shown
 * after the gesture or the order before it, since a refetch can re-sort the
 * level in the same step (this applies to every range rule below).
 *
 * Windowed: under a declared row window, rows that were not mounted before
 * the gesture are not counted as added, and the run is taken over mounted
 * rows. Weaker: a stray row selected while it scrolls into view is missed.
 */
export const extendSelectsRun = step((b, a, g) => {
  if (g.kind !== "extend" || !isStored(b)) return true;
  const lb = levelOf(b, g.path), la = levelOf(a, g.path);
  if (!lb || !la || !shown(la, g.rowId) || !selectable(la, g.rowId)) return true;
  if (g.by !== "key" && !shown(lb, g.rowId)) return true;
  if (!sel(la, g.rowId)) return false;
  // Under a declared row window a row mounted by this step was not on
  // screen before: it is not counted as added.
  const windowed = rowsWindowed();
  return inEitherOrder(lb, la).some((l) => {
    const run = runAround(l, g.rowId);
    return la.order.every((id) => (windowed && id !== g.rowId && !shown(lb, id)) ||
      !(sel(la, id) && !(shown(lb, id) && sel(lb, id))) || run.indexOf(id) >= 0);
  });
});

/**
 * @rule In a row list, right after a plain click or a plain arrow key puts
 *   the row cursor on row R, a Shift-click on row H selects every row from R
 *   to H.
 * @why The preset documents Shift-click as extending the selection from the
 *   row cursor; when the cursor was just placed by a plain gesture, every
 *   list convention agrees the block starts there.
 *
 * `ROW_MULTISELECT_LIST`: a plain press on a row, or a plain arrow, Home,
 * End or Page key that moved the row cursor, leaving it on R; then a Shift-click on row H of
 * the same level. Afterwards every selectable row between R and H (both
 * included, in the order shown) is selected. After a checkbox tick or a
 * Shift key the grid extends from its Shift anchor instead of the cursor,
 * which the documentation does not settle (RS-5); no claim there.
 */
export const listShiftClickExtendsFromCursor = twoSteps((s1, g1, s2, g2, s0) => {
  if (s1.preset !== LIST || (g1.kind !== "press" && !(g1.kind === "neutral" && g1.cursorKey))) return true;
  if (g2.kind !== "extend" || g2.by !== "row" || g2.from === null) return true;
  // The cursor must have been placed by the first gesture: it is on R now and the second gesture started there.
  if (g1.kind === "neutral" && (s1.focusPath !== g2.path || activeIn(levelOf(s0, g2.path)) === g2.from)) return true;
  if (g1.kind === "press" && g1.path !== g2.path) return true;
  const l1 = levelOf(s1, g2.path), l2 = levelOf(s2, g2.path);
  if (!l1 || !l2 || !shown(l2, g2.from) || !shown(l2, g2.rowId)) return true;
  return inEitherOrder(l1, l2).some((l) => between(l, g2.from!, g2.rowId).every((id) => !selectable(l, id) || sel(l, id)));
});

/**
 * @rule A toggle or extend in one level leaves every other level's selection
 *   alone.
 * @why Nested tables and their parents hold separate selections; ticking a
 *   child row must not change what is selected in the parent.
 *
 * After any gesture `toggleFlipsOnlyThatRow` or `extendSelectsRun` covers,
 * in every other level on screen in both states, each row on screen in both
 * keeps its selected state.
 */
export const gestureStaysInItsLevel = step((b, a, g) => {
  if ((g.kind !== "toggle" && g.kind !== "extend") || !isStored(b)) return true;
  for (const p of Object.keys(a.levels)) {
    if (p === g.path) continue;
    const lb = levelOf(b, p), la = levelOf(a, p);
    if (!lb || !la) continue;
    for (const id of la.order) if (shown(lb, id) && sel(lb, id) !== sel(la, id)) return false;
  }
  return true;
});

/**
 * @rule After ticking row A's checkbox, a Shift-click on row H's checkbox in
 *   the same level selects every selectable row from A to H.
 * @why "Tick the first, Shift-tick the last" is how users select a block in
 *   a checkbox list.
 *
 * Multi-row presets: a checkbox toggle that left row A selected, then a
 * Shift-click on the checkbox of row H in the same level. Afterwards every
 * selectable row between A and H (both included, in the order shown) is
 * selected. No claim if A or H is not on screen afterwards.
 */
export const extendFromTickFillsRange = twoSteps((s1, g1, s2, g2) => {
  if (!multi(s1) || g1.kind !== "toggle" || g1.by !== "checkbox") return true;
  if (g2.kind !== "extend" || g2.by !== "checkbox" || g2.path !== g1.path) return true;
  const l1 = levelOf(s1, g1.path), l2 = levelOf(s2, g1.path);
  if (!l1 || !l2 || !sel(l1, g1.rowId) || !shown(l2, g1.rowId) || !shown(l2, g2.rowId)) return true;
  return inEitherOrder(l1, l2).some((l) => between(l, g1.rowId, g2.rowId).every((id) => !selectable(l, id) || sel(l, id)));
});

/**
 * @rule A Shift-click on a checkbox right after a checkbox tick keeps every
 *   row of its level that was selected before it.
 * @why Ticked rows must survive a Shift-click; losing them silently drops
 *   rows from the bulk action the user is building.
 * @bug 21
 *
 * Multi-row presets: a checkbox toggle in any level, then a Shift-click on a
 * checkbox in level P. Every row of P that was selected after the toggle,
 * and is still on screen and selectable, is selected after the Shift-click.
 * The toggle in another level is the case bug 21 broke: each level keeps its
 * own Shift anchor, so P's earlier ticks stay.
 */
export const extendKeepsEarlierTicks = twoSteps((s1, g1, s2, g2) => {
  if (!multi(s1) || g1.kind !== "toggle" || g1.by !== "checkbox") return true;
  if (g2.kind !== "extend" || g2.by !== "checkbox") return true;
  const l1 = levelOf(s1, g2.path), l2 = levelOf(s2, g2.path);
  if (!l1 || !l2) return true;
  for (const id of selectedIds(l1)) if (shown(l2, id) && selectable(l2, id) && !sel(l2, id)) return false;
  return true;
});

/**
 * @rule In a row list, a Shift key that follows another Shift key changes
 *   only rows between the old and the new cursor.
 * @why Shift+Down then Shift+Up must grow and shrink the block at its
 *   moving end, never elsewhere.
 *
 * `ROW_MULTISELECT_LIST`: two consecutive Shift keys in one level that both
 * moved the row cursor, from R0 to R1 and then from R1 to R2. Every row on
 * screen in both states whose selected state the second key changed lies
 * between R1 and R2 (both included, in the order shown).
 */
export const shiftKeysMoveOneEnd = twoSteps((s1, g1, s2, g2) => {
  if (s1.preset !== LIST || g1.kind !== "extend" || g1.by !== "key") return true;
  if (g2.kind !== "extend" || g2.by !== "key" || g2.path !== g1.path || g2.from !== g1.rowId) return true;
  const la = levelOf(s1, g1.path), lb = levelOf(s2, g1.path);
  if (!la || !lb) return true;
  const changed = lb.order.filter((id) => shown(la, id) && sel(la, id) !== sel(lb, id));
  return inEitherOrder(la, lb).some((l) => {
    const span = between(l, g1.rowId, g2.rowId);
    return span.length === 0 || changed.every((id) => span.indexOf(id) >= 0);
  });
});

/**
 * @rule Sorting, filtering, refetching, paging, collapsing and moving the
 *   cursor neither add a row to the selection nor drop a row that stays on
 *   screen.
 * @why Users select rows, not positions; a sort or a refresh must not move
 *   the ticks onto other rows or lose them.
 *
 * Presets that store a selection. After a Wait, a header click (sort), a
 * filter, a tree or expand chevron click, a page button, a resize drag, a
 * viewport change, or a plain arrow, Home, End or Page key in a focused
 * grid: in each level on screen in both states, every row on screen in both
 * states keeps its selected state, unless it cannot be selected any more.
 * Rows that come on screen in the step (a cleared filter, an expand) make no
 * claim: whether a row hidden while selected comes back selected is open
 * (RS-1).
 */
export const selectionKeptByIdentity = step((b, a, g) => {
  if (g.kind !== "neutral" || !isStored(b)) return true;
  for (const p of Object.keys(a.levels)) {
    const lb = levelOf(b, p), la = levelOf(a, p)!;
    if (!lb) continue;
    for (const id of la.order) {
      if (!shown(lb, id)) continue;
      if (sel(la, id) && !sel(lb, id)) return false;
      if (sel(lb, id) && selectable(la, id) && !sel(la, id)) return false;
    }
  }
  return true;
});

// ---------------------------------------------------------------------------
// Evidence (spec/reach/row-selection.ts; see lib/reach.ts). Whether the case
// should come up is read from the live configuration, like the rules.

function liveSel(): Rs["sel"] {
  const x = cur();
  return x && x.sel ? x.sel : { kind: "unknown", mode: null, sync: null };
}

/** `singleSelectionAtMostOne` met a single-row runtime with a row selected. */
export function reachSingleSelected(): Formula {
  return reached(
    () => liveSel().kind === "enabled" && liveSel().mode === "single",
    () => {
      const x = cur();
      return x.ready && single(x) && Object.keys(x.levels).some((p) => selectedIds(levelOf(x, p)!).length > 0);
    },
  );
}

/**
 * `toggleFlipsOnlyThatRow` met a toggle on a selectable row in a single-row
 * runtime that stores its selection, and the row flipped (the rule's main
 * branch, not one of its early returns).
 */
export function reachSingleToggle(): Formula {
  return reached(
    () => liveSel().kind === "enabled" && liveSel().mode === "single" && liveSel().sync === "independent",
    () => {
      const b = cur();
      const e0 = epoch.current;
      if (!b.ready || !single(b) || !isStored(b)) return false;
      return next(() => {
        const a = cur();
        if (epoch.current !== e0 || !a.ready) return false;
        const g = gestureOf(b, a, currentAction());
        if (g.kind !== "toggle") return false;
        const lb = levelOf(b, g.path), la = levelOf(a, g.path);
        if (!lb || !la || !shown(lb, g.rowId) || !shown(la, g.rowId)) return false;
        if (!selectable(lb, g.rowId) || has(lb, g.rowId, "d")) return false;
        return sel(lb, g.rowId) !== sel(la, g.rowId);
      });
    },
  );
}
