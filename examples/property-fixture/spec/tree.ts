// Runnable spec `tree`: expanding and collapsing. Rules: Bombadil's
// defaults, basic sanity, the tree and nested-table rules
// (properties/tree.ts) and the leak rules (properties/leaks.ts), since
// opening and closing levels is where leaks would show. The mix leans on
// chevron clicks, collapsing without moving focus, Space/Left/Right on the
// grid, arrows, opening and closing select editors, and removing the grid
// from the page. Exception rule and hold-backs: see smoke.ts.
//
// Use a tree shape or `nested`. The list-style key rules only apply with
// `interaction=ROW_PRIMARY_MASTER_DETAIL` (or its `_WITH_ACTIVATION` form).
//
//   pnpm property:test spec/tree.ts "?shape=tree-mixed" --port 4630 --time-limit 5m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, chords, filter, page, plainKeys, selectEditorOpenClose, typeInEditor, typeToEdit, wait,
  waitWhileBusy,
} from "./lib/actions.ts";
import {
  chevronClicks, chevronNoBlur, grid, mountToggle, otherControlClicks, otherFixtureClicks, treeKeys,
} from "./lib/09-extra.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, focusAndEditingSettle, oneEditor, editorMatchesCell, editorOwnsFocus,
  activeLevel, focusReturnsToGrid, focusInAllowedPlace, uniqueRows, completeRows, emptyState,
  statusBand, oneActiveRow, activeRowInActiveLevel, bridgeCursorAgrees, bridgeEditingAgrees,
  bridgeHealthy,
} from "./properties/structure.ts";
export { editorRowDisplayed, cursorRowDisplayed } from "./properties/interaction.ts";
export {
  treeDepthSteps, treeCollapsedHidesChildren, treeExpandedShowsChildren, treeSiblingNumbering,
  treeChevronAgreement, treeContextRowsHaveChildren, treeContextRowsLeadToMatch, treeBridgeAgreement,
  treeLocalEffect, treeRoundTrip, treeCursorAfterCollapse, childCursorAfterCollapse, treeKeyRightExpands,
  treeKeyRightMovesToChild, treeKeyRightLeafNoop, treeKeyLeftCollapses, treeKeyLeftMovesToParent,
  treeKeySpaceToggles, treeKeySpaceLeafNoop, rowListChildRightExpands, rowListChildLeftCollapses,
  cellGridSpaceToggles, cellGridArrowsKeepExpansion, childExpandedHasWrapper, childCollapsedHasNone,
  childLeavesLoading, childStaysMounted, childLevelsOnScreen,
} from "./properties/tree.ts";
export {
  leaksElementsReturnToBaseline, leaksDomNodesCeiling, leaksListenersCeiling, leaksLayoutCeiling,
  leaksListenerGrowth, leaksNoOrphanEditorOverlay, leaksPopupsClose, leaksCollapsedRowHasNoChildLevel,
  leaksTooltipsClose, leaksUnmountReturnsToBaseline, leaksUnmountReleasesSources,
  leaksSourceBalance, leaksSubscriptionBalance, leaksRegistrationsMatchCounters,
} from "./properties/leaks.ts";

export const treeActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [300, waitWhileBusy],
  [200, grid(plainKeys)],
  [250, treeKeys],
  [20, grid(typeToEdit)],
  [60, grid(typeInEditor)],
  [30, grid(chords)],
  [150, grid(cellClicks)],
  [20, otherControlClicks],
  [100, chevronClicks],
  [40, chevronNoBlur],
  [20, grid(selectEditorOpenClose(["color"], 3))],
  [40, grid(filter)],
  [6, mountToggle],
  [3, otherFixtureClicks],
  [2, page],
]);
