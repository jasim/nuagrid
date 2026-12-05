// Runnable spec `row-selection`: what selecting rows does. Rules: Bombadil's
// defaults, basic sanity, the row-selection rules (properties/
// row-selection.ts, taken whole), and the two selection rules from
// properties/interaction.ts (the screen agrees with the bridge; Escape
// clears). The mix is mostly checkbox clicks with and without Shift, Ctrl
// and Meta, modified clicks on rows, the selection chords and plain keys,
// with sorts, filters, chevrons and waits in between so the identity rule
// sees the selection survive them. Exception rule and hold-backs: see
// smoke.ts.
//
//   pnpm property:test spec/row-selection.ts "?shape=flat&rows=60" --port 4730 --time-limit 4m
//   pnpm property:test spec/row-selection.ts "?shape=tree-mixed&interaction=ROW_MULTISELECT_LIST" --port 4730 --time-limit 4m
//   pnpm property:test spec/row-selection.ts "?shape=tree-mixed&interaction=CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW" --port 4730 --time-limit 4m
//   pnpm property:test spec/row-selection.ts "?shape=flat&rows=60&interaction=ROW_PRIMARY_MASTER_DETAIL" --port 4730 --time-limit 4m
//
// The last two are the single-row runtimes (stored, and following the
// active row) that `singleSelectionAtMostOne` and the single-row branch of
// `toggleFlipsOnlyThatRow` need; `spec/reach/row-selection.ts` runs this
// spec with evidence that those cases come up.
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import { cellClicks, modifiedCellClicks, page, plainKeys, wait, waitWhileBusy } from "./lib/actions.ts";
import { chevronClicks, grid, headerClicks, mountToggle, otherFixtureClicks, wordFilter } from "./lib/09-extra.ts";
import { checkboxClicks, selectionKeys } from "./lib/row-selection-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export { oneFocusCell, oneEditor, uniqueRows, completeRows, oneActiveRow, bridgeHealthy } from "./properties/structure.ts";
export { escapeClears, rowSelectionMatchesBridge } from "./properties/interaction.ts";
export {
  noSelectionWithoutConfig, singleSelectionAtMostOne, toggleFlipsOnlyThatRow, extendSelectsRun,
  listShiftClickExtendsFromCursor, gestureStaysInItsLevel, extendFromTickFillsRange, shiftKeysMoveOneEnd,
  selectionKeptByIdentity, extendKeepsEarlierTicks,
} from "./properties/row-selection.ts";

export const rowSelectionActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [200, waitWhileBusy],
  [200, grid(checkboxClicks([""]))],
  [80, grid(checkboxClicks(["shift"]))],
  [60, grid(checkboxClicks(["ctrl", "meta"]))],
  [80, grid(modifiedCellClicks(["shift", "ctrl", "meta"]))],
  [220, grid(selectionKeys)],
  [200, grid(plainKeys)],
  [80, grid(cellClicks)],
  [30, headerClicks],
  [30, wordFilter],
  [30, chevronClicks],
  [2, mountToggle],
  [3, otherFixtureClicks],
  [2, page],
]);
