// Rules module (properties; no actions): basic sanity rules, facts about the
// grid that must hold in every state of every scenario, whatever the shape,
// preset or data source. Reader: extract/structure.ts (`structure`). Used by
// every runnable spec that checks the grid's screen. One line per rule:
// - oneFocusCell, oneEditingCell, oneEditor, activeLevel: at most one cursor
//   cell, editing cell, editor input and active level.
// - focusAndEditingSettle, editorMatchesCell, editorOwnsFocus: a cursor cell
//   and a different editing cell, a cell without its editor, an editor
//   without focus, each clear within a second.
// - focusReturnsToGrid, focusInAllowedPlace: focus returns to the grid
//   within a second of a click or key, and never rests somewhere strange.
// - uniqueRows, completeRows: no row twice; every row and the header have
//   the level's columns in order (expected from the test page's column
//   plan, `__nuagridFixtureColumns`, checkbox column included).
// - emptyState, statusBand: "empty" and "loading" messages never show beside
//   rows or each other.
// - oneActiveRow, activeRowInActiveLevel: one active row, in the active level.
// - bridgeCursorAgrees, bridgeEditingAgrees, bridgeHealthy: the screen agrees
//   with the debug bridge's cursor and open editor (consistency checks of the
//   grid's report against its screen, not independent oracles), and the
//   bridge reads a live grid without errors.
//
// - There is at most one cursor cell, one editing cell and one open editor.
// - At most one level is active, and the cursor is inside it.
// - No row appears twice, and every row has the right columns in order.
// - "Empty" and "loading" messages never show beside rows or beside each
//   other.
// - Keyboard focus never rests somewhere strange, and a key press or a click
//   on a cell inside the grid leaves focus inside the grid.
// - The screen agrees with what the grid itself reports through the
//   peek-inside window (cursor and open editor), and that window is healthy:
//   a faulted runtime or a failing read would make every rule that reads it
//   pass without checking anything.
//
// Strict rules hold in every state (`always`). Windowed rules allow a bad
// state for a moment, because the grid updates the screen in steps (an
// editor mounts over a few renders, a select editor closes on a timer), but
// it must clear within WINDOW_SECONDS (`settles` in lib/formulas.ts). The
// bound is in time, not in states.
//
// Each rule is its own named export: the export name is what a failure
// report shows. The runnable specs choose the actions. Rules that read the
// peek-inside window pass when it is absent (`whenBridge`).
//
// Rules marked "known failure" fail today because of a grid bug and are kept
// out of the runnable specs that must stay green.
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { busyLevels, cursor, epoch, landedLevels, levelStatus, rows } from "../extract/core.ts";
import { debug } from "../extract/debug.ts";
import { structure, type Structure } from "../extract/structure.ts";
import { currentAction, rowIdsOf, settles, whenBridge } from "../lib/formulas.ts";
import { isFixtureActionName } from "../lib/action-names.ts";
import { isFixtureTestId } from "../lib/control-names.ts";
import columnsJson from "../../shared/columns.json";

// Bombadil's four default rules (no console errors, no HTTP error codes, no
// uncaught exceptions, no unhandled promise rejections), re-exported by name
// so a spec that imports this module gets them too.
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "../lib/formulas.ts";

const WINDOW_SECONDS = 1;

function s(): Structure {
  return structure.current as unknown as Structure;
}

// ---------------------------------------------------------------------------
// Cursor and editor

/**
 * @rule At most one cell shows the cursor.
 * @why Keys act on the cursor cell; with two, a key press could land
 *   somewhere you did not mean.
 *
 * Strict. At most one cell on the page has status `focus`. (The strict
 * `oneCursorCell` of properties/interaction.ts is the same count, judged in
 * the interaction specs; `focusAndEditingSettle` is the one that allows a
 * second for an editor opened by a click on another cell.)
 */
export const oneFocusCell = always(() => s().focusCells <= 1);

/**
 * @rule At most one cell is being edited.
 * @why A second open edit could commit a value you have forgotten about.
 *
 * Strict. At most one cell on the page has status `editing`.
 */
export const oneEditingCell = always(() => s().editingCells <= 1);

/**
 * @rule The cursor never sits on one cell while a different cell is being
 *   edited for more than a second.
 * @why If the two disagree, what you type goes into a cell other than the one
 *   you are looking at.
 *
 * Window. A `focus` cell and a different `editing` cell do not coexist for
 * longer than the window (a click on another cell while an editor is open
 * shows both until the editor closes; select and lookup editors close after
 * a timer).
 */
export const focusAndEditingSettle: Formula = settles(() => s().focusAndEditing, WINDOW_SECONDS, "seconds");

/**
 * @rule At most one editor input is on the page.
 * @why A stray editor left behind would keep a value, and focus, that belongs
 *   to no cell.
 *
 * Strict. At most one `editor-input` on the page.
 */
export const oneEditor = always(() => s().editorInputs <= 1);

/**
 * @rule A cell shows as being edited exactly when its editor input is open,
 *   give or take a second while the editor mounts.
 * @why An editor without its cell, or a cell stuck in edit mode without an
 *   editor, leaves the level unable to take keys.
 * @bug 02
 *
 * Window. Per level, "a cell is `editing`" and "an editor input exists"
 * agree. A boolean cell edits without an input (its editor commits as it
 * mounts), so it shows `editing` alone for a moment, which the window
 * absorbs; no column list from the test page is consulted.
 * Caught index row 02 (an open editor is not closed when its row is
 * hidden): an editor whose row was filtered out reopened when the row
 * returned, beside a cursor in another row. Fixed in 9f44289.
 */
export const editorMatchesCell: Formula = settles(() => s().editorMismatch.length > 0, WINDOW_SECONDS, "seconds");

/**
 * @rule While an editor is open, keyboard focus is in that editor or in its
 *   open list, give or take a second.
 * @why Otherwise what you type goes to some other element and the edit
 *   silently gets nothing.
 *
 * Window. When an editor input exists, `document.activeElement` is that
 * input or inside an open popup (select list).
 */
export const editorOwnsFocus: Formula = settles(() => s().editorWithoutFocus, WINDOW_SECONDS, "seconds");

/**
 * @rule At most one level of a nested grid is active, and the cursor is
 *   inside it.
 * @why In a grid with tables inside rows, keys must go to exactly one table.
 *
 * Strict. At most one root has `data-active="true"`, and every `focus` or
 * `editing` cell is in that root. (The converse is not checked: a root can
 * be active with no `focus` cell, index row "The cell cursor is not moved…".)
 */
export const activeLevel = always(() => {
  const x = s();
  return x.activeRoots.length <= 1 && x.cursorOutsideActive.length === 0;
});

// ---------------------------------------------------------------------------
// Focus

function inGrid(): boolean {
  const p = s().focus.place;
  return p === "root" || p === "editor" || p === "popup";
}

/**
 * The action that led to this state takes focus out of the grid by design:
 * a click on a fixture control (`fixture-*`: the filter box, the mount
 * toggle, the page buttons), which focuses the control, or a `fixture:`
 * action (the mount toggle pressed from the page), which unmounts or
 * remounts the grid.
 */
function fixtureTookFocus(): boolean {
  const a = currentAction();
  if (a.kind === "Click" || a.kind === "DoubleClick") return isFixtureTestId(a.testId);
  return a.kind === "Custom" && isFixtureActionName(a.name);
}

/** The row of the first cell holding the cell cursor (focus or editing), or null. */
function cursorRowId(): string | null {
  const c = cursor.current as { cells?: Array<{ rowId: string | null }> } | null;
  return c && c.cells && c.cells.length > 0 ? c.cells[0].rowId : null;
}

/**
 * @rule After a key press, a click on a cell, a click on Retry, or a chevron
 *   click, keyboard focus is back inside the grid within a second.
 * @why Focus that drops to the page body makes the next key do nothing, which
 *   feels like a frozen grid.
 * @bug 15
 *
 * Transition, window. After a click or double click on a data cell (not the
 * row-selection checkbox, which by design moves neither the cursor nor
 * focus), or a click on a `level-status` band's Retry, wherever focus was
 * before, focus is inside a grid root, in an editor input, or in an open
 * popup within the window. A click on the cell that already holds the cursor counts too: it
 * used to leave focus on a control outside the grid (index row 06, fixed).
 * Retry removes its band while the fetch runs, and focus moves to that
 * level's grid, or the parent row's level for a nested level that never
 * loaded (index row 09, owner question 14a, fixed). If focus was inside a
 * grid root (an editor included) and the next action was a key press (plain
 * or a `key:` chord) or a tree or expand chevron (a click, or
 * `tree:toggle-no-blur`), the same holds. A chevron keeps focus where
 * it was; when the collapse unmounts the child level that held it, focus
 * moves to the root holding the cursor, else the collapsed row's level
 * (bug 13, owner question 17). Passes across a new document. Gives up on a
 * click made in the step a busy level settled and the cursor's row went away
 * (or, with no cursor before, the click placed none and the level it aimed
 * at was one that settled):
 * the rows can land before the click, which then hits the background under
 * the point (suspected, D2 on 2026-11-30, not reproduced). Allows the
 * legitimate `<body>` states: load, Reload, a background click, checkbox
 * clicks, the mount toggle, and Tab or Shift+Tab in a row-list preset (the
 * grid leaves Tab to the browser). Tab in an open select editor used to move
 * focus to the fixture filter or `<body>` (index row 15, fixed). A later
 * action inside the window that takes focus out of the grid by design (a
 * click on a fixture control, the mount toggle pressed from the page)
 * closes the window: focus is where that action put it, and nothing the
 * grid does after it can be judged against the earlier action. Without
 * such an action, focus outside the grid for the whole second still fails.
 *
 * Known limit, kept on purpose: any fixture click or `fixture:` action
 * closes the window, so a focus lost by an earlier action and still lost at
 * the next fixture click passes. The fixture's controls (the filter box, the
 * mount toggle, the page buttons, two of which are disabled at the ends of
 * the page range) leave focus on themselves or on `<body>` by design, and
 * the two cannot be told apart without reading what the click was aimed at.
 * Narrowing it needs runs to see which fixture clicks leave `<body>`
 * focused. Proof: the lazy-tree `focus-escapes` break
 * (scratch/lazy-tree-broken.ts).
 */
export const focusReturnsToGrid: Formula = always(() => {
  const before = s().focus.place;
  const fromGrid = before === "root" || before === "editor";
  const epochBefore = epoch.current;
  // A level busy before the action may land its rows while the click is on
  // its way: the click then hits whatever is under the point now (an empty
  // level's background), not the cell or chevron it was aimed at. Only a
  // click in the very step a busy level settled, with the cursor's row gone,
  // is let off; a click while a level stays busy is judged.
  const busyBefore = busyLevels();
  const cursorRowBefore = cursorRowId();
  return next(() => {
    if (epoch.current !== epochBefore) return true;
    const a = currentAction();
    if ((a.kind === "Click" || a.kind === "DoubleClick") && busyBefore.length > 0) {
      const landed = landedLevels(busyBefore);
      const after = cursorRowId();
      // The cursor's row went away with the rows that landed.
      if (landed.length > 0 && cursorRowBefore !== null && after !== cursorRowBefore) return true;
      // With no cursor before, the click placed none: its target went with
      // the rows that landed on the level it aimed at (a cell's test id,
      // `cell:<path>:<colId>`, names it; any landed level for other clicks).
      const id = a.testId ?? "";
      const aimed = id.indexOf("cell:") === 0 ? id.slice(5, id.lastIndexOf(":")) : null;
      if (cursorRowBefore === null && after === null && (aimed === null ? landed.length > 0 : landed.indexOf(aimed) >= 0)) return true;
    }
    const testId = a.kind === "Click" || a.kind === "DoubleClick" ? (a.testId ?? "") : "";
    const cellClick = testId.indexOf("cell:") === 0;
    // The row-selection checkbox stops the press: it changes the selection
    // and moves neither the cursor nor focus, so it counts only from a root.
    const checkbox = cellClick && testId.endsWith(":" + columnsJson.rowSelectionColumn);
    const retry = a.kind === "Click" && a.testId === "retry";
    if (!((cellClick && !checkbox) || retry || fromGrid)) return true;
    // In row-list presets the grid does not handle Tab, so the browser moves
    // focus on, possibly to <body> past the last control: not a violation.
    const tab = (a.kind === "PressKey" && a.code === 9) || (a.kind === "Custom" && a.name === "key:Shift+Tab");
    if (tab && s().rowList) return true;
    const key = a.kind === "PressKey" || (a.kind === "Custom" && a.name.indexOf("key:") === 0);
    const chevron =
      (a.kind === "Click" && (a.testId === "tree-toggle" || a.testId === "expand-toggle")) ||
      (a.kind === "Custom" && a.name === "tree:toggle-no-blur");
    if (!key && !cellClick && !retry && !chevron) return true;
    return eventually(() => inGrid() || fixtureTookFocus()).within(WINDOW_SECONDS, "seconds");
  });
});

/**
 * @rule Keyboard focus is only ever on the page body, inside the grid, on a
 *   Retry button, on a control outside the grid, or in an open list.
 * @why Focus on a hidden or detached element is invisible to the user and
 *   swallows key presses.
 *
 * Strict. Focus rests only on `<body>`, inside a grid root (cells' root,
 * row header controls, header buttons, resize handles, editors), on a
 * `level-status` band's Retry, on a fixture control, or inside an open
 * popup (recognised by ARIA role, lib/dom.ts `SEL.popover`).
 */
export const focusInAllowedPlace = always(() => s().focus.place !== "other");

// ---------------------------------------------------------------------------
// Rows and levels

/**
 * @rule No row appears twice on the page.
 * @why A duplicated row means the grid's view of the data is out of step with
 *   the data.
 *
 * Strict. `data-row-id` values are unique across the whole page.
 */
export const uniqueRows = always(() => s().duplicateRows.length === 0);

/**
 * @rule Every row has one cell per column, in the column order, in both the
 *   table and the card layout.
 * @why A missing or shuffled cell would put values under the wrong heading.
 *
 * Strict. Every row of every kind has its `[data-grid-part="cell"]`s
 * (scoped to its level) for the level's columns in the level's order. In a
 * tabular level the header must show that order too; the order is the one
 * the test page built the level with (its column plan,
 * `__nuagridFixtureColumns`, written by src/schema.ts `buildSchema`: the
 * row-selection checkbox column under presets that store row selection,
 * then shared/columns.json, `columns=extended` and `wide=N`), not the grid's
 * `columns()`. In cards, which have no header, the first row seen is the
 * reference.
 *
 * Windowed (README, "Windowed rules"): the header and every row hold a
 * window of that order: one contiguous run plus pinned columns (cursor,
 * editing, selection anchor, row selection, any the page declares, from the
 * bridge's pinned list). With no column window declared the window is the
 * whole order, which implies the old claim.
 *
 * Proof: scratch/05-broken.ts `missing-cell` (its cell is the last one, so a
 * column window cannot excuse it).
 */
export const completeRows = always(() => s().incompleteCount === 0);

/**
 * @rule A level never shows its "empty" message beside rows.
 * @why Both at once would contradict each other.
 *
 * Strict. `level-empty` and rendered rows never show for the same level.
 */
export const emptyState = always(() => s().emptyWithRows.length === 0);

/**
 * @rule A level that is loading shows neither an error nor the "empty"
 *   message.
 * @why Mixed messages leave the user unsure whether data is still on its way.
 *
 * Strict. A level with a loading band shows neither an error band nor
 * `level-empty`. The grid renders one status band per level, so only a grid
 * that draws the empty message while a first load is pending breaks it
 * (proved by the `loading-with-empty` mutant, scratch/interaction-mutants.mjs). (An error band and `level-empty` may show together: a
 * level whose refresh failed shows the error band and keeps its last
 * result, which may be empty.)
 */
export const statusBand = always(() => s().loadingConflicts.length === 0);

// ---------------------------------------------------------------------------
// Active rows (row-list presets, and cell-grid presets with an active row)

/**
 * @rule At most one row is the active row.
 * @why The active row drives things like a side panel; two would mean two
 *   answers to "which row am I on".
 *
 * Strict. At most one row on the page has `data-row-active="true"`.
 */
export const oneActiveRow = always(() => s().activeRowCount <= 1);

/**
 * @rule The active row is in the active level.
 * @why A highlighted row in a table that does not take keys would mislead the
 *   user.
 *
 * Strict. The active row's root has `data-active="true"`.
 */
export const activeRowInActiveLevel = always(() => s().activeRows.every((r) => r.split("|")[2] === "true"));

// ---------------------------------------------------------------------------
// Bridge agreement (debug bridge; pass when it is absent)

type Coord = { path: string; rowId: string; colId: string };
type DomCursorCell = { path: string; rowId: string | null; colId: string | null; status: string | null };

function rendered(path: string, rowId: string): boolean {
  const r = rows.current as Record<string, { idPrefix: string; ids: string }> | null;
  const entry = r ? r[path] : null;
  return !!entry && rowIdsOf(entry).indexOf(rowId) >= 0;
}

function domCursorCells(): DomCursorCell[] {
  const c = cursor.current as { cells?: DomCursorCell[] } | null;
  return (c && c.cells) || [];
}

/**
 * True when the bridge's cell cursor and the DOM's `focus` cell agree:
 * if the cursor's row is rendered, a `focus` or `editing` cell has that
 * path, row and column, and every `focus` cell does; with no cursor, no
 * cell is `focus`.
 */
function cursorAgreesNow(d: Record<string, any>): boolean {
  const c = d.interaction && (d.interaction.cellCursor as Coord | null);
  const cells = domCursorCells();
  if (!c) return cells.every((x) => x.status !== "focus");
  if (!rendered(c.path, c.rowId)) return true;
  const at = (x: DomCursorCell) => x.path === c.path && x.rowId === c.rowId && x.colId === c.colId;
  return cells.some(at) && cells.every((x) => x.status !== "focus" || at(x));
}

/** True when the cursor level's `editing` (bridge) shows as an `editing` cell, if its row is rendered. */
function editingAgreesNow(d: Record<string, any>): boolean {
  const c = d.interaction && (d.interaction.cellCursor as Coord | null);
  if (!c) return true;
  const per = d.interaction.perLevel && d.interaction.perLevel[c.path];
  const e = per && (per.editing as { rowId: string; colId: string } | null);
  if (!e || !rendered(c.path, e.rowId)) return true;
  return domCursorCells().some((x) => x.path === c.path && x.rowId === e.rowId && x.colId === e.colId && x.status === "editing");
}

/**
 * @rule The cursor drawn on screen is the cursor the grid holds internally,
 *   give or take a second.
 * @why If they drift apart, keys act on a cell other than the highlighted
 *   one.
 *
 * Window. Bridge `cellCursor` and the DOM cursor cell agree (see `cursorAgreesNow`).
 */
export const bridgeCursorAgrees: Formula = settles(() => !whenBridge(cursorAgreesNow)(), WINDOW_SECONDS, "seconds");

/**
 * @rule When the grid holds an open edit on a row that is on screen, the
 *   screen shows that cell being edited, give or take a second.
 * @why An edit the user cannot see could be committed or lost without them
 *   knowing.
 *
 * Window. Bridge `editing` for the cursor's level shows in the DOM when its row is rendered.
 */
export const bridgeEditingAgrees: Formula = settles(() => !whenBridge(editingAgreesNow)(), WINDOW_SECONDS, "seconds");

/**
 * @rule Every read of the peek-inside window succeeds.
 * @why Every rule that reads the window passes when it reads nothing; a
 *   failing read would turn those rules into silent passes.
 *
 * Strict. With the bridge on the page: the bridge's `bridgeErrors()` and the
 * reader's own call errors (extract/debug.ts `errors`) are empty. A runtime
 * that is disposed or faulted is not a read error (the bridge reports that
 * as the runtime's state, `bridgeRuntimeLive`'s), so this rule holds on a
 * disposed runtime. The specs that dispose or fault a runtime on purpose
 * (lifecycle.ts, lifecycle-faults.ts, reach/e6-lifecycle.ts) export it in
 * place of `bridgeHealthy`, and judge the runtime's state with the
 * lifecycle rules (properties/lifecycle.ts) instead of
 * `bridgeRuntimeLive`. Passes when the bridge is absent.
 */
export const bridgeReadsClean = always(() => {
  const d = debug.current as Record<string, any> | null;
  if (d === null) return true;
  if (Array.isArray(d.errors) && d.errors.length > 0) return false;
  if (Array.isArray(d.bridgeErrors) && d.bridgeErrors.length > 0) return false;
  return true;
});

/**
 * @rule The peek-inside window reads a live grid, or the grid is
 *   deliberately removed from the page.
 * @why A rule that reads the window passes on a disposed or faulted grid
 *   as on an empty one; a spec that never disposes a runtime wants that
 *   state to fail.
 *
 * Strict. With the bridge on the page: `runtime()` is `live`, or
 * `unmounted` while no grid root is on the page (before the first mount,
 * and while the mount toggle has removed the grid). `disposed` and
 * `faulted` always fail, as does `unmounted` beside a rendered grid.
 * Passes when the bridge is absent.
 */
export const bridgeRuntimeLive = always(() => {
  const d = debug.current as Record<string, any> | null;
  if (d === null) return true;
  if (d.runtime === "live") return true;
  return d.runtime === "unmounted" && !s().ready;
});

/**
 * @rule The peek-inside window is reading a live grid without errors, or the
 *   grid is deliberately removed from the page.
 * @why The two rules above as one: every rule that reads the window passes
 *   when it reads nothing, and a faulted grid or a failing read would turn
 *   those rules into silent passes.
 *
 * Strict: `bridgeReadsClean` and `bridgeRuntimeLive` both hold.
 */
export const bridgeHealthy = bridgeReadsClean.and(bridgeRuntimeLive);
