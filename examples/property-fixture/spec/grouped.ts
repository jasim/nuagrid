// Runnable spec `grouped`: row grouping. Rules: Bombadil's defaults, basic
// sanity, the grouping rules (properties/grouped.ts), the cursor staying on
// a displayed row (`cursorRowDisplayed`) and copying a range and pasting it
// back changing nothing (`roundTripUnchanged`). The mix leans on changing
// the grouping, collapsing and expanding groups (carets, Space and Enter,
// expand and collapse all), editing values that rows are grouped by, and
// sorting and filtering while grouped. Exception rule and hold-backs: see
// smoke.ts.
//
// Use `shape=grouped` with the memory source:
//
//   pnpm property:test spec/grouped.ts "?shape=grouped&rows=200" --port 4630 --time-limit 5m
//   pnpm property:test spec/grouped.ts "?shape=grouped&rows=60" --port 4630 --time-limit 5m
//   pnpm property:test spec/grouped.ts "?shape=grouped&rows=60&virtualize=0" --port 4630 --time-limit 5m
//
// The grouping rules read the screen, so they judge a group's count in full
// only when all its rows are on screen: with `rows=200` a group is larger
// than the row window, and its count is checked only for not being
// outnumbered by the rows shown; `rows=60` puts whole groups on screen.
// `virtualize=0` turns the row window off (every row in the DOM).
// `spec/reach/grouped.ts` shows each rule judged a case. The grid mutants
// that break them are in scratch/tree-grouped-mutants.mjs.
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, chords, copy, filter, paste, plainKeys, selectEditorOpenClose, typeInEditorByColumn,
  typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { roundTrip } from "./lib/07-extra.ts";
import {
  chevronClicks, grid, headerClicks, mountToggle, otherControlClicks,
} from "./lib/09-extra.ts";
import { groupActions } from "./lib/group-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, focusAndEditingSettle, oneEditor, editorMatchesCell, editorOwnsFocus,
  activeLevel, focusReturnsToGrid, focusInAllowedPlace, uniqueRows, completeRows, emptyState,
  statusBand, oneActiveRow, activeRowInActiveLevel, bridgeCursorAgrees, bridgeEditingAgrees,
  bridgeHealthy,
} from "./properties/structure.ts";
export { cursorRowDisplayed, roundTripUnchanged, editorRowDisplayed } from "./properties/interaction.ts";
export {
  groupedRowsUnderTheirGroups, groupCountsMatchRows, groupsInColumnOrder, noGroupRowsWhenUngrouped,
  groupedReaderHealthy,
} from "./properties/grouped.ts";

export const groupedActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [300, waitWhileBusy],
  [250, grid(plainKeys)],
  [60, grid(typeToEdit)],
  [120, grid(typeInEditorByColumn({ name: "text", due: "date", color: "select" }))],
  [30, grid(selectEditorOpenClose(["color"], 3))],
  [100, grid(chords)],
  [30, grid(paste)],
  [15, grid(copy)],
  [30, grid(roundTrip)],
  [150, grid(cellClicks)],
  [100, chevronClicks],
  [80, groupActions],
  [20, otherControlClicks],
  [20, headerClicks],
  [15, grid(filter)],
  [3, mountToggle],
]);
