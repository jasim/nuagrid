// Runnable spec `column-types`: the values stored in typed columns. Rules:
// Bombadil's defaults, basic sanity, the keyboard, editing and clipboard
// rules (properties/interaction.ts) and the column-type rules
// (properties/column-types.ts). Run it with `columns=extended`, which adds a
// foreign-key and a static lookup column (shared/extended-columns.json); on
// the default columns the choice rules cover the select column only. The mix
// leans on the select and lookup editors, boolean toggles, date entry and
// pastes of entry labels, values, disabled and shared labels and dates,
// with the edit mix around them. Exception rule and hold-backs: see smoke.ts.
//
//   pnpm property:test spec/column-types.ts "?shape=flat&columns=extended" --port 4740 --time-limit 5m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellDoubleClicks, chords, copy, filter, paste,
  plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { roundTrip } from "./lib/07-extra.ts";
import { chevronClicks, grid, headerClicks, mountToggle } from "./lib/09-extra.ts";
import { columnTypeActions } from "./lib/column-types-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, focusAndEditingSettle, oneEditor, editorMatchesCell, editorOwnsFocus,
  activeLevel, focusReturnsToGrid, focusInAllowedPlace, uniqueRows, completeRows, emptyState,
  statusBand, bridgeCursorAgrees, bridgeEditingAgrees, bridgeHealthy,
} from "./properties/structure.ts";
export {
  cursorFollowsKeys, tabStaysInGrid, oneCursorCell, rangeIsRectangle, escapeCancelsEdit, commitMoves,
  tabFromEditorStaysInGrid, tabFromSelectEditorStaysInGrid, deleteClears, editorOnlyWhereEditable, writesSettle,
  rejectedWritesMarked, numberColumnsHoldNumbers, copyShape, pasteBounds, roundTripUnchanged, editorRowDisplayed,
  cursorRowDisplayed,
} from "./properties/interaction.ts";
export {
  choiceHoldsEntry, booleanHoldsBoolean, dateHoldsCalendarDate, pasteSkipsInvalidDates, pasteSkipsUnreadableBooleans,
  pasteMatchesChoices, pasteWritesOnlyItsBlock, roundTripKeepsValues, booleanToggleFlipsOneCell,
  comboboxTabCommitsChoice, comboboxEnterNeedsChoice, comboboxEscapeKeepsValue,
} from "./properties/column-types.ts";

export const columnTypesActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [300, waitWhileBusy],
  [200, grid(plainKeys)],
  [40, grid(typeToEdit)],
  [80, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select", owner: "lookup", status: "lookup" }))],
  [300, grid(columnTypeActions)],
  [60, grid(chords)],
  [20, grid(paste)],
  [20, grid(copy)],
  [40, grid(roundTrip)],
  [150, grid(cellClicks)],
  [20, grid(cellDoubleClicks)],
  [10, chevronClicks],
  [10, headerClicks],
  [10, grid(filter)],
  [2, mountToggle],
]);
