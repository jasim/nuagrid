// Narrow run spec for the keyboard, selection, editing, copy and paste
// rules, used while writing them. It runs the basic error checks, the rules
// of that area that hold today, and the area's action mix (07-actions.ts).
//
//   node scripts/property.mjs test spec/scratch/07-interaction.ts "?shape=flat" --port 4707 --time-limit 2m
export {
  noActionErrors,
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "../lib/formulas.ts";

export {
  cursorFollowsKeys,
  cursorNeverOnFooter,
  inverseKeysReturn,
  tabStaysInGrid,
  rowListKeys,
  oneCursorCell,
  rangeIsRectangle,
  noRangeFromKeys,
  noRangeWithoutCellSelection,
  plainMoveClearsRange,
  escapeClears,
  rowSelectionMatchesBridge,
  typingStartsEdit,
  escapeCancelsEdit,
  commitMoves,
  tabFromEditorStaysInGrid,
  tabFromSelectEditorStaysInGrid,
  deleteClears,
  editorOnlyWhereEditable,
  writesSettle,
  rejectedWritesMarked,
  numberColumnsHoldNumbers,
  copyShape,
  pasteBounds,
  roundTripUnchanged,
} from "../properties/interaction.ts";

export { interactionActions } from "./07-actions.ts";
