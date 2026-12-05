// Narrow run spec for the structure rules, used while writing them (the
// runnable specs in spec/ are the real ones). It runs the structure rules
// that are not known failures with one weighted action mix. The strict
// probes of the windowed rules are in 05-probes.ts.
//
//   node scripts/property.mjs test spec/scratch/05-structure.ts "?shape=flat" --port 4705
import { weighted } from "@antithesishq/bombadil/browser";
import {
  cellClicks, cellDoubleClicks, cellShiftClick, chords, collapseWithoutBlur, controlClicks, copy,
  filter, fixtureClicks, headerShiftClick, page, paste, plainKeys, resizeDrag, typeInEditor,
  typeToEdit, wait, waitWhileBusy,
} from "../lib/actions.ts";
export { noActionErrors } from "../lib/formulas.ts";
export {
  noConsoleErrors, noHttpErrorCodes, noUncaughtExceptions, noUnhandledPromiseRejections,
  oneFocusCell, oneEditingCell, focusAndEditingSettle, oneEditor, editorMatchesCell, editorOwnsFocus,
  activeLevel, focusReturnsToGrid, focusInAllowedPlace, uniqueRows, completeRows, emptyState,
  statusBand, oneActiveRow, activeRowInActiveLevel, bridgeCursorAgrees, bridgeEditingAgrees,
} from "../properties/structure.ts";

export const structureActions = weighted([
  [10, wait],
  [400, waitWhileBusy],
  [300, plainKeys],
  [60, typeToEdit],
  [200, typeInEditor],
  [120, chords],
  [30, paste],
  [15, copy],
  [150, cellClicks],
  [20, cellDoubleClicks],
  [40, controlClicks],
  [10, headerShiftClick],
  [10, cellShiftClick],
  [10, resizeDrag],
  [20, filter],
  [5, collapseWithoutBlur],
  [5, fixtureClicks],
  [3, page],
]);
