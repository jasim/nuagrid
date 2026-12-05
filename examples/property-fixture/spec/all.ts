// Runnable spec `all`: the catch-all. It exports nearly every rule file
// (structure, tree, interaction, row selection, row activation, sort and
// filter, performance, leaks, column types, paging, drafts, data, host API,
// grouping) except the rules that fail today because of a known grid bug
// (kept in known-*.ts: `perfNoRemounts`, bug 28, is in known-properties.ts),
// over one action mix with every kind of action: keys, typing, clicks,
// chevrons, sort, filter, paste, copy-then-paste-back, select editors,
// drafts, host API calls (lib/host.ts) at a modest weight, the mount toggle
// and scrolling. The slowest spec, because every reader runs in every state; used for long runs
// and swarm fuzzing. Exception rule and hold-backs: see smoke.ts. The URL
// sets below are the matrix it is run over.
//
// The runs are grouped by the URL sets of the fixture README ("URL sets for
// phase 13"); a new spec copies a URL from a set here and changes its seed.
// General:
//
//   pnpm property:test spec/all.ts "?shape=nested" --port 4630 --time-limit 5m
//   pnpm property:fuzz spec/all.ts "?shape=tree-mixed" --port 4630 --time-limit 25m -- --swarm --time-limit-run 60s
//
// REST async:
//
//   pnpm property:test spec/all.ts "?shape=tree-mixed&source=rest&latency=300&failRate=0.1&reorder=0.2&seed=4" --port 4630 --time-limit 5m
//
// Paged:
//
//   pnpm property:test spec/all.ts "?source=rest&pageSize=20&boundary=1&latency=200&seed=21" --port 4630 --time-limit 5m
//   pnpm property:test spec/all.ts "?source=rest&pageSize=20&boundary=1&drafts=1&latency=200&seed=9" --port 4630 --time-limit 5m
//
// Boxed:
//
//   pnpm property:test spec/all.ts "?shape=nested&wide=30&vh=400&vw=700&seed=7" --port 4630 --time-limit 5m
//   pnpm property:test spec/all.ts "?shape=flat&rows=2000&vh=300&vw=500&seed=13" --port 4630 --time-limit 5m
//
// Presets (every preset but the default, which General runs):
//
//   pnpm property:test spec/all.ts "?shape=tree-mixed&interaction=CELL_EDITING_GRID&seed=2" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=nested&interaction=CELL_EDITING_NO_SELECTION_GRID&seed=3" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=tree-mixed&interaction=CELL_GRID_WITH_ACTIVE_ROW&seed=5" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=flat&interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&seed=8" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=nested&interaction=CELL_PRIMARY_WITH_SIDE_PANEL_ROW&seed=10" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=flat&interaction=CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW&seed=18" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=nested&interaction=ROW_PRIMARY_MASTER_DETAIL&seed=19" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=tree-mixed&interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&seed=12" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=tree-mixed&interaction=ROW_MULTISELECT_LIST&seed=20" --port 4630 --time-limit 4m
//
// Cards:
//
//   pnpm property:test spec/all.ts "?presentation=cards&seed=14" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=nested&presentation=cards&vh=400&vw=500&seed=15" --port 4630 --time-limit 4m
//
// Rollups:
//
//   pnpm property:test spec/all.ts "?rollups=1&seed=16" --port 4630 --time-limit 4m
//   pnpm property:test spec/all.ts "?shape=ledger&rollups=1&seed=17" --port 4630 --time-limit 4m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellDoubleClicks, cellShiftClick, chords, copy, filter, headerShiftClick, page, paste,
  plainKeys, resizeDrag, selectEditorOpenClose, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { roundTrip } from "./lib/07-extra.ts";
import { columnTypeActions } from "./lib/column-types-actions.ts";
import { hostActions } from "./lib/host.ts";
import { checkboxClicks } from "./lib/row-selection-actions.ts";
import { pasteAgain } from "./lib/data-actions.ts";
import {
  chevronClicks, chevronNoBlur, grid, headerClicks, mountToggle, otherControlClicks, otherFixtureClicks,
  treeKeys, wordFilter,
} from "./lib/09-extra.ts";
import { pageTurnKeepFocus, whenRootIdle } from "./lib/paging-actions.ts";
import { draftCellClicks, draftCommit, draftEnter, draftSetCell, levelRefetch } from "./lib/drafts.ts";
import { groupActions } from "./lib/group-actions.ts";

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
  treeChevronAgreement, treeContextRowsHaveChildren, treeContextRowsLeadToMatch, treeBridgeAgreement,
  treeLocalEffect, treeRoundTrip, treeCursorAfterCollapse, childCursorAfterCollapse, treeKeyRightExpands,
  treeKeyRightMovesToChild, treeKeyRightLeafNoop, treeKeyLeftCollapses, treeKeyLeftMovesToParent,
  treeKeySpaceToggles, treeKeySpaceLeafNoop, rowListChildRightExpands, rowListChildLeftCollapses,
  cellGridSpaceToggles, cellGridArrowsKeepExpansion, childExpandedHasWrapper, childCollapsedHasNone,
  childLeavesLoading, childStaysMounted, childLevelsOnScreen,
} from "./properties/tree.ts";
export {
  cursorFollowsKeys, cursorNeverOnFooter, inverseKeysReturn, tabStaysInGrid, rowListKeys, oneCursorCell, rangeIsRectangle, noRangeFromKeys, noRangeWithoutCellSelection, plainMoveClearsRange,
  escapeClears, rowSelectionMatchesBridge, typingStartsEdit, escapeCancelsEdit, commitMoves,
  tabFromEditorStaysInGrid, tabFromSelectEditorStaysInGrid, deleteClears, editorOnlyWhereEditable, writesSettle, rejectedWritesMarked,
  numberColumnsHoldNumbers,
  copyShape, pasteBounds, roundTripUnchanged, editorRowDisplayed, cursorRowDisplayed,
} from "./properties/interaction.ts";
export {
  noSelectionWithoutConfig, singleSelectionAtMostOne, toggleFlipsOnlyThatRow, extendSelectsRun,
  listShiftClickExtendsFromCursor, gestureStaysInItsLevel, extendFromTickFillsRange, shiftKeysMoveOneEnd,
  selectionKeptByIdentity, extendKeepsEarlierTicks,
} from "./properties/row-selection.ts";
export {
  activationOnlyWhenConfigured, activationFromConfiguredGesture, activationCarriesActiveRow, configuredGestureActivates,
} from "./properties/row-activated.ts";
export {
  sortedWithinSiblings, sortDirectionReverses, sortIsPermutation, sortCycleRestoresBaseOrder, identityKeptUnderSort,
  headerAgreesWithSort, filterIsSound, filterIsSubset, filterRoundTrip, filterEmptyResult,
  cursorKeptUnderFilter, cursorOffFilteredRow, sortFilterExtractorOk,
} from "./properties/sort-filter.ts";
export {
  perfExtractorOncePerState, perfArrowKeyDomWrites, perfArrowKeyRenders,
  perfNothingVisibleNoRowRenders,
} from "./properties/performance.ts";
export {
  leaksElementsReturnToBaseline, leaksDomNodesCeiling, leaksListenersCeiling, leaksLayoutCeiling,
  leaksListenerGrowth, leaksNoOrphanEditorOverlay, leaksPopupsClose, leaksCollapsedRowHasNoChildLevel,
  leaksTooltipsClose, leaksUnmountReturnsToBaseline, leaksUnmountReleasesSources,
  leaksSourceBalance, leaksSubscriptionBalance, leaksRegistrationsMatchCounters,
} from "./properties/leaks.ts";
export {
  choiceHoldsEntry, booleanHoldsBoolean, dateHoldsCalendarDate, pasteSkipsInvalidDates, pasteSkipsUnreadableBooleans,
  pasteMatchesChoices, pasteWritesOnlyItsBlock, roundTripKeepsValues, booleanToggleFlipsOneCell,
  comboboxTabCommitsChoice, comboboxEnterNeedsChoice, comboboxEscapeKeepsValue,
} from "./properties/column-types.ts";
export {
  pageShowsFetchedRows, pageWalkShowsEveryRowOnce, pageTurnCursor, pageTurnDropsRange, pageTurnSelectsNothingNew,
  boundaryKeyRequestsLoad, pageFailureShown, pageRetryRecovers, pageValuesMatchServer, pagingExtractorOk,
} from "./properties/paging.ts";
export {
  draftsOnlyWhenEnabled, draftsOneUntouchedPerLevel, draftOnEmptyLevel, draftMarkMatchesSource, draftCommitAddsOneRow,
  draftBlankNotSaved, draftLeftWithValueIsSent, draftSavingUnchanged, draftHostWriteAnswer,
  draftFailedKept, draftNoDuplicateRows, draftNotBesideDataRow, draftsOneBlankPerLevel, draftHostWriteNeverThrows, draftShowingValueNotBlank,
} from "./properties/drafts.ts";

export {
  commitShowsTyped, dateCommitStoresShownValue, escapeKeepsStored, rejectedRestoresStored, pasteShowsPastedText, pasteAgainChangesNothing,
  displayMatchesStored, serverMatchesGrid, dataReaderSeesGrid,
} from "./properties/data.ts";

export {
  hostWriteReachesSource, hostWriteShown, hostWriteKeepsOtherEditor, hostWriteSavingDraftRefused,
  hostThrowsOnlyWhenDocumented, hostOutcomeAsDocumented, hostCursorFooterThrows, hostCursorLands,
  hostCursorTakesFocus, hostEditorKeepsCursor, editorCommitAfterHostWrite, hostDraftAddShown,
} from "./properties/host-api.ts";
export {
  groupedRowsUnderTheirGroups, groupCountsMatchRows, groupsInColumnOrder, noGroupRowsWhenUngrouped,
  groupedReaderHealthy,
} from "./properties/grouped.ts";

export const allActions = weighted([
  // Grouping (`shape=grouped`); a miss on a level that cannot group.
  [10, groupActions],
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [400, waitWhileBusy],
  [300, grid(plainKeys)],
  [80, treeKeys],
  [60, grid(typeToEdit)],
  [200, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select", owner: "lookup", status: "lookup" }))],
  [120, grid(chords)],
  [30, grid(paste)],
  [200, grid(pasteAgain)],
  [15, grid(copy)],
  [10, grid(roundTrip)],
  [150, grid(cellClicks)],
  [20, grid(cellDoubleClicks)],
  [40, chevronClicks],
  [10, chevronNoBlur],
  [20, otherControlClicks],
  [10, headerClicks],
  [10, grid(headerShiftClick)],
  [10, grid(cellShiftClick)],
  [10, grid(resizeDrag)],
  [20, grid(filter)],
  [10, wordFilter],
  [10, grid(selectEditorOpenClose(["color"], 3))],
  [40, grid(columnTypeActions)],
  [5, mountToggle],
  [3, otherFixtureClicks],
  [3, page],
  [10, whenRootIdle(grid(pageTurnKeepFocus))],
  // Draft rows (`drafts=1`; offered only where drafts exist) and refetches (REST).
  [20, grid(draftEnter)],
  [20, grid(draftCellClicks)],
  [10, grid(draftCommit)],
  [10, grid(draftSetCell)],
  [10, grid(levelRefetch)],
  // The host API called mid-edit, mid-save and mid-collapse (lib/host.ts).
  [40, grid(hostActions)],
  [20, grid(checkboxClicks(["", "shift", "ctrl", "meta"]))],
]);
