// Runnable spec `edit` (pass to bombadil): changing data. Rules: Bombadil's
// defaults, the basic sanity rules (properties/structure.ts), the keyboard,
// selection, editing and clipboard rules (properties/interaction.ts) and the
// stored-value rules (properties/data.ts: committed text, Escape, rejected
// writes, paste, display against the stored value, server against grid). The
// action mix leans on starting edits, typing into an open editor, Escape,
// paste, paste-again and copy-then-paste-back, with sorting and filtering
// mixed in so rows move while they are being edited. Exception rule and
// hold-backs: see smoke.ts.
//
//   pnpm property:test spec/edit.ts "?shape=flat&rows=200" --port 4630 --time-limit 5m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellDoubleClicks, cellShiftClick, chords, copy, filter, headerShiftClick, page, paste,
  plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { roundTrip } from "./lib/07-extra.ts";
import { pasteAgain } from "./lib/data-actions.ts";
import {
  chevronClicks, grid, headerClicks, mountToggle, otherControlClicks, otherFixtureClicks,
} from "./lib/09-extra.ts";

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
  commitShowsTyped, dateCommitStoresShownValue, escapeKeepsStored, rejectedRestoresStored, pasteShowsPastedText, pasteAgainChangesNothing,
  displayMatchesStored, serverMatchesGrid, dataReaderSeesGrid,
} from "./properties/data.ts";

export const editActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [300, waitWhileBusy],
  [250, grid(plainKeys)],
  [80, grid(typeToEdit)],
  [200, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [150, grid(chords)],
  [40, grid(paste)],
  [300, grid(pasteAgain)],
  [20, grid(copy)],
  [20, grid(roundTrip)],
  [150, grid(cellClicks)],
  [20, grid(cellDoubleClicks)],
  [10, grid(cellShiftClick)],
  [15, chevronClicks],
  [15, otherControlClicks],
  [20, headerClicks],
  [10, grid(headerShiftClick)],
  [15, grid(filter)],
  [3, mountToggle],
  [2, otherFixtureClicks],
  [2, page],
]);
