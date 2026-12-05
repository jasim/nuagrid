// Runnable spec `smoke`: Bombadil's default rules plus the basic sanity
// rules (properties/structure.ts), over a light mix of every kind of
// action. The quickest check that nothing is badly broken.
//
//   pnpm property:test spec/smoke.ts "?shape=flat" --port 4630 --time-limit 2m
//
// What every runnable spec does:
// - It exports its rules by name and exactly ONE composed `weighted([...])`
//   action generator (generators exported separately would all get equal
//   weight). The numbers are relative weights: how often each kind of
//   action is picked.
// - It uses `noNewUncaughtExceptions` in place of Bombadil's
//   `noUncaughtExceptions`, which leaves out the crashes of known grid bugs
//   (`KNOWN_EXCEPTIONS` in spec/lib/09-extra.ts);
//   `known-crashes.ts` keeps Bombadil's version.
// - Grid actions stop when the test page's error box shows (only Wait,
//   Reload and SetViewport stay). See spec/lib/09-extra.ts.
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellDoubleClicks, cellShiftClick, chords, copy, filter, headerShiftClick, page, paste,
  plainKeys, resizeDrag, typeInEditor, typeToEdit, wait, waitWhileBusy,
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
export { cursorRowDisplayed } from "./properties/interaction.ts";

export const smokeActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [400, waitWhileBusy],
  [300, grid(plainKeys)],
  [60, grid(typeToEdit)],
  [200, grid(typeInEditor)],
  [120, grid(chords)],
  [30, grid(paste)],
  [15, grid(copy)],
  [150, grid(cellClicks)],
  [20, grid(cellDoubleClicks)],
  [20, chevronClicks],
  [20, otherControlClicks],
  [10, grid(headerShiftClick)],
  [10, grid(cellShiftClick)],
  [10, grid(resizeDrag)],
  [20, grid(filter)],
  [3, mountToggle],
  [2, otherFixtureClicks],
  [3, page],
]);
