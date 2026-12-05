// Kind of module: runnable spec `re-anchoring` (pass to bombadil). It builds a
// cursor, a cell range, a row selection or a pending boundary load, then
// changes the rows under it (host removeRow, server deletes and refetch,
// in-memory replacements, collapse, filter, sort, regroup, page turns) and
// checks where the cursor, range and selection end up.
//
// Actions: keys, cell clicks, chords, Shift-clicks, checkbox clicks and
// boundary keys on the grid (they build the moments); and, while a moment is
// open (lib/re-anchoring-actions.ts), the disruptors: host `removeRow`,
// server deletes and refetches, in-memory replacements, chevron and host
// collapse, group changes, filters, sorts and page turns on the root level;
// while a boundary load is pending, moves and writes aimed at it.
//
// Rules: health (uncaught exceptions, unhandled rejections, console errors,
// HTTP errors, observer errors, action errors, bridge health); structure
// basics, the filter, collapse, selection, paging, grouping, server-truth
// and row-activation rules that hold under these disruptors; and the ten
// rules in properties/re-anchoring.ts. Nothing is held back.
// Nine URLs below; the reach and broken variants live in reach/ and scratch/.
//
// Runnable spec `re-anchoring` (phase 13, plan D4): the cursor, a cell
// range and the row selection held while removals, in-memory replacements,
// collapses, regroups and boundary loads change the rows under them.
// Rules: health, one owner, focus, model and DOM agreement, the filter and
// collapse cursor rules, selection identity, the paging rules that hold
// under these disruptors, the grouped rules, server truth when quiet, the
// host's `removeRow` settling, the row-activation rules, and the
// re-anchoring rules (properties/re-anchoring.ts): the removed-row landing
// (`cursorToNextSurvivor`), the hidden-row landing
// (`cursorToDisplayedAncestor`), the child-level landing and race R14
// (`cursorToParentRow`), ranges dropped or clamped
// (`rangeDroppedOrClamped`), the selection held to displayed rows
// (`selectionWithinDisplayed`), the cursor kept when its row survives
// (`cursorKeptWhenRowSurvives`), regroup (`regroupKeepsDataCursor`), no
// move without a cause (`cursorMovesOnlyForCause`), race R12
// (`boundaryNeverLeftPending`, quiet only), the Shift-click range
// (`shiftClickKeepsRange`) and the rectangle rule (`rangeIsRectangle`,
// properties/interaction.ts). Exception rule and hold-backs: see smoke.ts.
// Bugs 41 (race R11: a pending boundary load landed on a `ready` it did not
// produce), 42 (a Shift-click on a column with a click activation dropped
// the range) and 45 (a REST `removeRow` moved the cursor off a range it
// left on the removed row until the answer) are fixed, and their cases are
// judged here again.
//
// No known failure runs over this mix any more, so a failure here is news.
// R10 was an owner question; the ruling keeps the boundary landing,
// and the candidate rule
// `userMoveWinsOverLanding` and spec/known-re-anchoring.ts are retired. Bugs 43 (R14 after an in-memory
// replacement) and 44 (an ungrouping with the cursor on a collapsed group
// row) are fixed, and `cursorToParentRow` and `regroupKeepsDataCursor` judge
// their cases again.
//
// The stateful moments are a cursor, a cell range, a stored row selection
// and a pending boundary load (lib/re-anchoring-actions.ts `whileHolding`,
// read from the page). While one is open the disruptors are offered at
// about the combined weight of the keys and clicks that build the moments
// (500 against 510), and a little at any time:
// - host `removeRow` (the cursor's row, a row with open children, a child
//   level's row), and on REST the server's deletes (by role and by index)
//   with the refetch that brings them in;
// - the in-memory replacements (`replace=1`: `dropSubtree` from the cursor
//   up to the top, so a child-level cursor loses its parent row (R14),
//   `replaceChildren`, `replaceLevel`);
// - collapse (chevron clicks, `tree:toggle-no-blur`, host expansion and
//   collapse-all), root filters (host and fixture box), sorts, refetches,
//   page turns, regroup and group collapse on `shape=grouped`;
// - range and selection builders before them: chords, Shift-clicks after a
//   cursor is placed (some aimed at a column with a click activation, where
//   there is one: spread over every column too few land there), checkbox
//   clicks and selection chords;
// - with a boundary load pending (`boundary=1`): Up and Down and host cursor
//   commands (R10), host writes on other root rows (R11), and a root
//   refetch, sort or filter that supersedes the load (R12).
//
// `pageTurnCursor` (paging rules) asserts the edge landing of every boundary
// turn, a landing after the user moved included, as the runtime README
// documents (R10, owner ruling).
//
// R11 (an unrelated `ready` reaching the root while a boundary load waits)
// is not reachable on the plain boundary URL: every other root snapshot
// during a pending boundary load is `refreshing`, and a refetch, sort or
// filter supersedes the load first. The `boundaryDelay=2000` URL makes the
// page wait before it turns the page, so the root stays `ready` while the
// load is pending and a host write's or filter's publish reaches it (R11,
// seen in batch 12).
//
// The controller re-sends a press only for a column whose own activation
// starts on a click: the click-activation URL sets `clickActivation=1`,
// which gives one column such an activation (README, URL parameters).
// `spec/reach/re-anchoring.ts` runs this spec with evidence that each case
// came up; `spec/scratch/re-anchoring-broken.ts` shows each rule can fail.
//
// The mount toggle is not in the mix: a remount inside the window after a
// cell click fails `focusReturnsToGrid` (batch 9, URL 6 and its reach run),
// and remounts are the lifecycle specs' subject.
//
// Expected noise on the `memoryLatency=1` URLs (the sixth and ninth), not a grid bug: a
// filter that matches nothing (`an`, `ing` and `zzqx-no-match` match no name
// on this dataset) answers 200 ms after it is set; a cell or chevron click
// aimed at a row before the answer lands on the empty page under the grid
// once the level is empty, and focus leaves the grid. `focusReturnsToGrid`
// fails (batch 9: URL 6 four times, reach twice); its own comment names this
// limit (a click whose level lands while it is on its way), and it lets off
// only a click in the very step the level settled.
//
//   pnpm property:test spec/re-anchoring.ts "?shape=tree-mixed&rows=80&replace=1" --port 4790 --time-limit 6m
//   pnpm property:test spec/re-anchoring.ts "?shape=nested&interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&replace=1" --port 4790 --time-limit 6m
//   pnpm property:test spec/re-anchoring.ts "?shape=grouped&interaction=CELL_GRID_WITH_ACTIVE_ROW" --port 4790 --time-limit 6m
//   pnpm property:test spec/re-anchoring.ts "?source=rest&pageSize=20&rows=200&boundary=1&latency=400" --port 4790 --time-limit 6m
//   pnpm property:test spec/re-anchoring.ts "?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=flat&rows=60&clickActivation=1" --port 4790 --time-limit 6m
//   pnpm property:test spec/re-anchoring.ts "?interaction=ROW_MULTISELECT_LIST&shape=tree-deep&memoryLatency=1&latency=200&replace=1" --port 4790 --time-limit 6m
//   pnpm property:test spec/re-anchoring.ts "?source=rest&pageSize=20&rows=200&boundary=1&latency=400&boundaryDelay=2000" --port 4790 --time-limit 6m
//   pnpm property:test spec/re-anchoring.ts "?source=rest&pageSize=20&rows=200&boundary=1&latency=400&hang=0.3&hangMs=3000" --port 4790 --time-limit 6m
//   pnpm property:test spec/re-anchoring.ts "?shape=nested&interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&memoryLatency=1&latency=200&replace=1" --port 4790 --time-limit 6m
//
// The eighth URL is the slow-server boundary run: some calls hang for 3 s,
// so a boundary load is pending for a long while with the server still
// busy. `boundaryNeverLeftPending` must hold there (the page is not quiet
// while a call is in flight); a load that stays pending after the server
// went idle is its failing case (scratch/re-anchoring-mutants.mjs
// `boundary-load-never-settles`).
//
// The ninth URL has child levels and in-memory latency: a root filter, sort
// or regroup lands after its wait, in a later Wait step, so a child-level
// cursor's row can leave in a Wait step. That is the case in which
// `cursorMovesOnlyForCause` bounds where a cursor whose row left may go
// (to its level or a level above); without latency every change lands in
// its own action's step.
import { weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, chords, collapseWithoutBlur, filter, plainKeys, wait, waitWhileBusy } from "./lib/actions.ts";
import { chevronClicks, grid, treeKeys } from "./lib/09-extra.ts";
import { groupActions } from "./lib/group-actions.ts";
import { hostCursor, hostExpansion, hostRefetch, hostRemoveRow, hostWrite } from "./lib/host.ts";
import { boundaryKeys, pageTurnKeepFocus } from "./lib/paging-actions.ts";
import {
  boundaryOtherWrites, boundaryRefetch, boundaryUserMoves, shiftClickAfterCursor, shiftClickOnClickActivation,
  whileBoundaryPending, whileHolding,
} from "./lib/re-anchoring-actions.ts";
import { memoryReplace } from "./lib/replace-actions.ts";
import { checkboxClicks, selectionKeys } from "./lib/row-selection-actions.ts";
import { serverDeletes, serverRefetch, serverRoleChanges } from "./lib/server-actions.ts";
import { rootFilters, rootSorts } from "./lib/virtualization-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  bridgeHealthy, oneEditor, oneEditingCell, activeLevel, oneActiveRow, focusInAllowedPlace, focusReturnsToGrid,
  bridgeCursorAgrees, uniqueRows, completeRows,
} from "./properties/structure.ts";
export {
  oneCursorCell, cursorRowDisplayed, cursorNeverOnFooter, rowSelectionMatchesBridge, rangeIsRectangle,
} from "./properties/interaction.ts";
export { cursorKeptUnderFilter, cursorOffFilteredRow } from "./properties/sort-filter.ts";
export { selectionKeptByIdentity } from "./properties/row-selection.ts";
export { treeCursorAfterCollapse, childCursorAfterCollapse } from "./properties/tree.ts";
export {
  pageTurnCursor, pageTurnDropsRange, pageTurnSelectsNothingNew, boundaryKeyRequestsLoad, pageFailureShown,
  pageRetryRecovers, pagingExtractorOk,
} from "./properties/paging.ts";
export {
  groupedRowsUnderTheirGroups, groupCountsMatchRows, groupsInColumnOrder, noGroupRowsWhenUngrouped, groupedReaderHealthy,
} from "./properties/grouped.ts";
export { settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows } from "./properties/server-truth.ts";
export { hostSettlesAsDocumented } from "./properties/host-api.ts";
export {
  activationOnlyWhenConfigured, activationFromConfiguredGesture, activationCarriesActiveRow, configuredGestureActivates,
} from "./properties/row-activated.ts";
export {
  cursorToNextSurvivor, cursorToDisplayedAncestor, cursorToParentRow, rangeDroppedOrClamped, selectionWithinDisplayed,
  cursorKeptWhenRowSurvives, regroupKeepsDataCursor, cursorMovesOnlyForCause, boundaryNeverLeftPending,
  shiftClickKeepsRange,
} from "./properties/re-anchoring.ts";

/** What lands on a cursor, range or selection, each family weighted within. */
const disruptors = weighted([
  // Removals: host `removeRow`, server deletes and the refetch that brings them.
  [40, grid(hostRemoveRow)],
  [15, grid(serverRoleChanges)],
  [10, grid(serverDeletes)],
  [30, grid(serverRefetch)],
  // In-memory replacements.
  [40, grid(memoryReplace)],
  // Collapse and regroup.
  [25, chevronClicks],
  [25, grid(collapseWithoutBlur)],
  [25, grid(hostExpansion)],
  [25, groupActions],
  // Filters, sorts, refetches, page turns.
  [20, grid(rootFilters)],
  [10, grid(filter)],
  [10, grid(rootSorts)],
  [10, grid(hostRefetch)],
  [15, grid(pageTurnKeepFocus)],
]);

/** What lands on a pending boundary load. */
const boundaryDisruptors = weighted([
  [40, grid(boundaryUserMoves)],
  [25, grid(boundaryOtherWrites)],
  [15, grid(boundaryRefetch)],
  [10, grid(rootSorts)],
  [10, grid(rootFilters)],
]);

export const reAnchoringActions = weighted([
  [10, wait],
  [120, waitWhileBusy],
  // Building the moments: the cursor, ranges, selections, boundary requests.
  [120, grid(plainKeys)],
  [60, treeKeys],
  [80, grid(cellClicks)],
  [40, grid(chords)],
  [60, grid(shiftClickAfterCursor)],
  [20, grid(shiftClickOnClickActivation)],
  [40, grid(checkboxClicks(["", "shift", "ctrl"]))],
  [30, grid(selectionKeys)],
  [40, grid(boundaryKeys)],
  [10, grid(hostCursor)],
  [10, grid(hostWrite)],
  // The disruptors: about twice the builders' weight while a moment is open.
  [500, whileHolding(disruptors)],
  [300, whileBoundaryPending(boundaryDisruptors)],
  [20, disruptors],
]);
