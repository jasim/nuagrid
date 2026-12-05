// Runnable spec `sort-filter`: sorting and filtering. Rules: Bombadil's
// defaults, basic sanity and the sort and filter rules
// (properties/sort-filter.ts). The mix leans on header clicks and
// Shift-clicks (sort, and sort by several columns) and on filter terms
// taken from the words the data is made of. Not for cards, which have no
// header. Exception rule and hold-backs: see smoke.ts.
//
//   pnpm property:test spec/sort-filter.ts "?shape=flat" --port 4630 --time-limit 5m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellDoubleClicks, chords, copy, filter, headerShiftClick, page, paste, plainKeys,
  typeInEditor, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import {
  chevronClicks, grid, headerClicks, mountToggle, otherControlClicks, otherFixtureClicks, wordFilter,
} from "./lib/09-extra.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, focusAndEditingSettle, oneEditor, editorMatchesCell, editorOwnsFocus,
  activeLevel, focusReturnsToGrid, focusInAllowedPlace, uniqueRows, completeRows, emptyState,
  statusBand, oneActiveRow, activeRowInActiveLevel, bridgeCursorAgrees, bridgeEditingAgrees,
  bridgeHealthy,
} from "./properties/structure.ts";
export { editorRowDisplayed, cursorRowDisplayed, rangeIsRectangle } from "./properties/interaction.ts";
export {
  sortedWithinSiblings, sortDirectionReverses, sortIsPermutation, sortCycleRestoresBaseOrder, identityKeptUnderSort,
  headerAgreesWithSort, filterIsSound, filterIsSubset, filterRoundTrip, filterEmptyResult,
  cursorKeptUnderFilter, cursorOffFilteredRow, sortFilterExtractorOk,
} from "./properties/sort-filter.ts";

export const sortFilterActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [300, waitWhileBusy],
  [250, grid(plainKeys)],
  [40, grid(typeToEdit)],
  [120, grid(typeInEditor)],
  [60, grid(chords)],
  [15, grid(paste)],
  [5, grid(copy)],
  [120, grid(cellClicks)],
  [10, grid(cellDoubleClicks)],
  [30, chevronClicks],
  [10, otherControlClicks],
  [60, headerClicks],
  [40, grid(headerShiftClick)],
  [30, grid(filter)],
  [50, wordFilter],
  [3, mountToggle],
  [3, otherFixtureClicks],
  [2, page],
]);
