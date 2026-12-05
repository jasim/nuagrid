// Runnable spec `navigate`: moving around the grid. Rules: Bombadil's
// defaults, basic sanity, the keyboard, selection, editing and clipboard
// rules (properties/interaction.ts, taken whole), and the speed rules
// (properties/performance.ts). The mix is mostly arrow keys, Tab, chords
// and clicks on cells, so most states follow an arrow key and the speed
// rules have plenty to check. Exception rule and hold-backs: see smoke.ts.
//
//   pnpm property:test spec/navigate.ts "?shape=flat&rows=200" --port 4630 --time-limit 5m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellDoubleClicks, cellShiftClick, chords, copy, filter, page, plainKeys,
  typeInEditor, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { chevronClicks, grid, mountToggle, otherControlClicks, otherFixtureClicks } from "./lib/09-extra.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, focusAndEditingSettle, oneEditor, editorMatchesCell, editorOwnsFocus,
  activeLevel, focusReturnsToGrid, focusInAllowedPlace, uniqueRows, completeRows, emptyState,
  statusBand, oneActiveRow, activeRowInActiveLevel, bridgeCursorAgrees, bridgeEditingAgrees,
  bridgeHealthy,
} from "./properties/structure.ts";
export {
  cursorFollowsKeys, cursorNeverOnFooter, inverseKeysReturn, tabStaysInGrid, rowListKeys, oneCursorCell, rangeIsRectangle, noRangeFromKeys, noRangeWithoutCellSelection, plainMoveClearsRange,
  escapeClears, rowSelectionMatchesBridge, typingStartsEdit, escapeCancelsEdit, commitMoves,
  tabFromEditorStaysInGrid, tabFromSelectEditorStaysInGrid, deleteClears, editorOnlyWhereEditable, writesSettle, rejectedWritesMarked,
  numberColumnsHoldNumbers,
  copyShape, pasteBounds, roundTripUnchanged, editorRowDisplayed, cursorRowDisplayed,
} from "./properties/interaction.ts";
export {
  perfNoRemounts, perfExtractorOncePerState, perfArrowKeyDomWrites, perfArrowKeyRenders,
  perfNothingVisibleNoRowRenders,
} from "./properties/performance.ts";

export const navigateActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [300, waitWhileBusy],
  [600, grid(plainKeys)],
  [120, grid(chords)],
  [20, grid(typeToEdit)],
  [60, grid(typeInEditor)],
  [10, grid(copy)],
  [200, grid(cellClicks)],
  [15, grid(cellDoubleClicks)],
  [20, grid(cellShiftClick)],
  [20, chevronClicks],
  [20, otherControlClicks],
  [10, grid(filter)],
  [3, mountToggle],
  [2, otherFixtureClicks],
  [3, page],
]);
