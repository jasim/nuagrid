// Runnable spec `host-api`: the grid's public host API called while the user
// works (lib/host.ts). Rules: Bombadil's defaults, basic sanity, the tree
// rules (a host collapse counts as a tree gesture), the editing rules, and
// the host rules (properties/host-api.ts). The mix puts host calls (cursor
// and focus commands, `writeCell`, drafts, expand and collapse, refetch)
// between the user's keys, typing, clicks and chevron clicks, so a host call
// lands mid-edit, mid-save and mid-collapse, including a write into the very
// cell being edited (owner ruling 28). Exception rule and hold-backs:
// see smoke.ts.
//
// The ledger run is the one where cursor commands on a footer and writes to
// opening, subtotal, closing, footer and rollup rows (documented throws)
// come up; the REST draft run is the one where a write meets a saving
// draft. `spec/reach/host-api.ts` runs this spec with evidence that they do.
//
//   pnpm property:test spec/host-api.ts "?shape=flat" --port 4760 --time-limit 4m
//   pnpm property:test spec/host-api.ts "?shape=ledger&rollups=1" --port 4760 --time-limit 4m
//   pnpm property:test spec/host-api.ts "?shape=tree-mixed" --port 4760 --time-limit 4m
//   pnpm property:test spec/host-api.ts "?drafts=1&source=rest&latency=400" --port 4760 --time-limit 4m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellDoubleClicks, chords, filter, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { chevronClicks, chevronNoBlur, grid, headerClicks, mountToggle, treeKeys } from "./lib/09-extra.ts";
import { hostCursor, hostDrafts, hostExpansion, hostRefetch, hostWrite, hostWriteEditorCell } from "./lib/host.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, focusAndEditingSettle, oneEditor, editorMatchesCell, editorOwnsFocus,
  activeLevel, focusReturnsToGrid, focusInAllowedPlace, uniqueRows, completeRows, emptyState,
  statusBand, oneActiveRow, activeRowInActiveLevel, bridgeCursorAgrees, bridgeEditingAgrees,
  bridgeHealthy,
} from "./properties/structure.ts";
export {
  treeDepthSteps, treeCollapsedHidesChildren, treeExpandedShowsChildren, treeSiblingNumbering,
  treeChevronAgreement, treeBridgeAgreement, treeLocalEffect, treeRoundTrip, treeCursorAfterCollapse,
  childCursorAfterCollapse, childExpandedHasWrapper, childCollapsedHasNone, childLeavesLoading,
  childStaysMounted, childLevelsOnScreen,
} from "./properties/tree.ts";
export {
  cursorFollowsKeys, cursorNeverOnFooter, oneCursorCell, rangeIsRectangle, typingStartsEdit, escapeCancelsEdit,
  commitMoves, deleteClears, editorOnlyWhereEditable, writesSettle, rejectedWritesMarked, numberColumnsHoldNumbers,
  editorRowDisplayed, cursorRowDisplayed,
} from "./properties/interaction.ts";
export {
  hostWriteReachesSource, hostWriteShown, hostWriteKeepsOtherEditor, hostWriteSavingDraftRefused,
  hostThrowsOnlyWhenDocumented, hostOutcomeAsDocumented, hostCursorFooterThrows, hostCursorLands,
  hostCursorTakesFocus, hostEditorKeepsCursor, editorCommitAfterHostWrite, hostDraftAddShown,
} from "./properties/host-api.ts";

export const hostApiActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [200, waitWhileBusy],
  [200, grid(plainKeys)],
  [40, treeKeys],
  [80, grid(typeToEdit)],
  [150, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [60, grid(chords)],
  [100, grid(cellClicks)],
  [10, grid(cellDoubleClicks)],
  [20, chevronClicks],
  [10, chevronNoBlur],
  [10, headerClicks],
  [10, grid(filter)],
  [3, mountToggle],
  [120, grid(hostCursor)],
  [140, grid(hostWrite)],
  // A write into the cell being edited (owner ruling 28).
  [60, grid(hostWriteEditorCell)],
  [60, grid(hostDrafts)],
  [80, grid(hostExpansion)],
  [10, grid(hostRefetch)],
]);
