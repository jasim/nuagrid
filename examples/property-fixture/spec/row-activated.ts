// Runnable spec `row-activated`: which gestures report a `rowActivated`
// event, how often, and for which row. Rules: Bombadil's defaults, basic
// sanity, and the row-activation rules (properties/row-activated.ts). The
// mix leans on the gestures that activate under some preset (a plain press
// and click on a cell, a double click on a cell, Enter on a focused level)
// and on the look-alikes that must not (checkbox clicks, Enter under the
// click preset, the host's `focusRow` and cursor commands, chevron and
// header clicks, modified clicks, other keys), with real Bombadil clicks
// and double clicks on cells too. Exception rule and hold-backs: see
// smoke.ts.
//
//   pnpm property:test spec/row-activated.ts "?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=flat&rows=60" --port 4730 --time-limit 5m
//   pnpm property:test spec/row-activated.ts "?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=tree-mixed" --port 4730 --time-limit 5m
//   pnpm property:test spec/row-activated.ts "?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=grouped" --port 4730 --time-limit 5m
//   pnpm property:test spec/row-activated.ts "?interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&shape=grouped" --port 4730 --time-limit 5m
//   pnpm property:test spec/row-activated.ts "?interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&shape=nested" --port 4730 --time-limit 5m
//   pnpm property:test spec/row-activated.ts "?shape=flat" --port 4730 --time-limit 4m
//
// The grouped click-preset URL puts clicks on group rows, which move the
// cursor and must activate nothing (phase 13 owner ruling 3). The last runs
// the default preset, which has no activation:
// `activationOnlyWhenConfigured` must see the activating gestures there and
// stay quiet. `spec/reach/row-activated.ts` runs this spec with evidence
// that each gesture and look-alike came up under its preset.
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import { cellClicks, cellDoubleClicks, modifiedCellClicks, page, plainKeys, wait, waitWhileBusy } from "./lib/actions.ts";
import { chevronClicks, grid, headerClicks, mountToggle, otherControlClicks, otherFixtureClicks, treeKeys } from "./lib/09-extra.ts";
import { hostCursor } from "./lib/host.ts";
import { checkboxClicks } from "./lib/row-selection-actions.ts";
import { activationClicks, activationDoubleClicks, enterKey, hostFocusRows } from "./lib/row-activated-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export { oneFocusCell, oneEditor, uniqueRows, completeRows, oneActiveRow, bridgeHealthy } from "./properties/structure.ts";
export {
  activationOnlyWhenConfigured, activationFromConfiguredGesture, activationCarriesActiveRow, configuredGestureActivates,
} from "./properties/row-activated.ts";

export const rowActivatedActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [200, waitWhileBusy],
  // The activating gestures, on named rows and as real clicks.
  [200, grid(activationClicks)],
  [120, grid(activationDoubleClicks)],
  [200, grid(enterKey)],
  [80, grid(cellClicks)],
  [40, grid(cellDoubleClicks)],
  // The look-alikes.
  [150, grid(checkboxClicks(["", "shift", "ctrl", "meta"]))],
  [120, grid(hostFocusRows)],
  [40, grid(hostCursor)],
  [60, grid(modifiedCellClicks(["shift", "ctrl", "meta"]))],
  [200, grid(plainKeys)],
  [40, treeKeys],
  [40, chevronClicks],
  [20, otherControlClicks],
  [20, headerClicks],
  [2, mountToggle],
  [3, otherFixtureClicks],
  [2, page],
]);
