// Runnable spec `edit-under-motion` (phase 13, plan D2): an open editor of
// each column kind, holding typed text, hit by what moves or removes its
// row. Rules: health, one owner, focus, model and DOM agreement, the editing
// and host rules, server truth when quiet, the tree, grouped and paging
// rules (each holds without checking on the shapes it does not apply to;
// `treeLocalEffect` is left out, see below),
// the row-activation rules, and the edit-under-motion rules
// (properties/edit-under-motion.ts): how a close the grid makes ends
// (`editCloseOutcome`), that a close writes its cell at most once
// (`editCommitsOnce`), that focus stays in the grid (`editorCloseKeepsFocusInGrid`)
// and that an editor whose row stays displayed follows it
// (`editorFollowsRowThroughMotion`). Exception rule and hold-backs: see
// smoke.ts.
//
// The stateful moment is an open editor: text (`name`), number (`qty`,
// `price`), date (`due`), select (`color`) and, with `columns=extended`, the
// lookup and foreign-key editors (`status`, `owner`), opened by a typed key
// or Enter and fed typed text, dates and combobox keys. The disruptors are
// offered through `whileEditing` (lib/edit-motion-actions.ts: only while
// the page has an editor open) at about three times the typing weight, and
// again ungated at a low weight:
// - query changes that do not blur: a root sort and filter through the host
//   API (`anchor:sort`, `anchor:filter`), the fixture's filter box set
//   without a click (`filter`), each of which saves the open edit first;
//   and the user's path, which blurs and so commits first: header clicks
//   and clicks on the fixture's controls;
// - a page turn that keeps focus (`page:turn`), host refetches, and the
//   refetch of a level a server change has not reached;
// - collapse without a blur (`tree:toggle-no-blur`), host expand and
//   collapse (the editor's branch too), real chevron clicks, and on
//   `shape=grouped` regroup and group collapse-all (`group:set`,
//   `group:all`);
// - host writes, into another cell of the editor's row and into its own
//   cell (ruling 28);
// - `removeRow` of the editor's row, of a row with open children and of the
//   row above the cursor;
// - server-side changes and deletes of the editor's row (REST), brought in
//   by a refetch;
// - Enter, Tab and Shift+Tab in an editor on a column the sort or filter
//   reads, whose commit moves or hides the row (the nested `beforeNotify`
//   case), a root sort by the editor's own column that saves the open edit
//   and makes the next editor on that column one (`sortOnEditorColumn`),
//   and host cursor moves.
//
// Left out on purpose. `treeLocalEffect` (properties/tree.ts) is not
// exported: it explains a step's row changes by the fixture's filter box
// (`filter`) but not by the host's `anchor:filter`, which this mix offers
// mostly while an editor is open, so a host filter that reveals a context row
// fails it (batch 8, URL 3); its meaning in the specs that run it stays as it
// is. Its collapse branch also fails without consulting `explained` when the
// step's own commit moved a row into another group (batch 8 reach, URL 4).
// The mount toggle is not in the mix: remounts are the lifecycle specs'
// subject. (A remount inside the window after a cell click used to fail
// `focusReturnsToGrid`, batch 8, URL 5; since S4d the toggle closes that
// window.) A group collapse that closes an edit is judged on its write by
// `editCloseOutcome` and on the collapsed groups staying collapsed by
// `groupCollapseHidesEditRow` (bug 37, fixed).
//
// The REST URLs are the ones where a sort, page turn or refetch is pending
// across states while the editor stays open, and where a removal or a write
// can fail; the in-memory tree URL with `memoryLatency=1` makes the
// in-memory source's loads and writes pending too. A paged REST sort, page
// turn or refetch that takes the edited row off the page saves the typed
// text first, as a filter does (phase 13 owner ruling 2), and the rules
// expect that commit. `spec/reach/edit-under-motion.ts`
// runs this spec with evidence that each disruptor landed with an editor
// open.
//
// No URL turns on `boundary=1`. With `boundaryDelay`, the page makes a
// boundary page turn from a timer (src/App.tsx `deferredTurn`), so its
// refetch saves and closes an editor in a `Wait` step while the row is
// still displayed, which `closeKind` would judge `displayed` and fail.
// Adding such a URL needs `closeKind` to read a due boundary turn from the
// paging probe (`turnDue`) as a query step.
//
//   pnpm property:test spec/edit-under-motion.ts "?source=rest&latency=300&pageSize=20&rows=120&columns=extended" --port 4780 --time-limit 6m
//   pnpm property:test spec/edit-under-motion.ts "?source=rest&latency=300&failRate=0.2&shape=nested" --port 4780 --time-limit 6m
//   pnpm property:test spec/edit-under-motion.ts "?shape=tree-mixed&columns=extended" --port 4780 --time-limit 6m
//   pnpm property:test spec/edit-under-motion.ts "?shape=grouped" --port 4780 --time-limit 6m
//   pnpm property:test spec/edit-under-motion.ts "?interaction=CELL_EDITING_GRID&shape=tree-deep&memoryLatency=1&latency=200" --port 4780 --time-limit 6m
import { weighted } from "@antithesishq/bombadil/browser";
import {
  cellClicks, chords, collapseWithoutBlur, filter, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { chevronClicks, grid, headerClicks, otherFixtureClicks } from "./lib/09-extra.ts";
import { comboboxKeys, dateEntry, openOrToggle } from "./lib/column-types-actions.ts";
import { commitOnMovingColumn, editorRowRemovals, sortOnEditorColumn, whileEditing } from "./lib/edit-motion-actions.ts";
import { groupActions } from "./lib/group-actions.ts";
import { hostCursor, hostExpansion, hostRefetch, hostWrite, hostWriteEditorCell } from "./lib/host.ts";
import { pageTurnKeepFocus } from "./lib/paging-actions.ts";
import { serverEditorRowChanges, serverRefetch } from "./lib/server-actions.ts";
import { rootFilters, rootSorts } from "./lib/virtualization-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  bridgeHealthy, oneEditor, oneEditingCell, editorMatchesCell, editorOwnsFocus, focusInAllowedPlace, focusReturnsToGrid,
  bridgeCursorAgrees, bridgeEditingAgrees, uniqueRows, completeRows,
} from "./properties/structure.ts";
export {
  oneCursorCell, editorOnlyWhereEditable, editorRowDisplayed, cursorRowDisplayed, cursorNeverOnFooter, writesSettle,
  rejectedWritesMarked,
} from "./properties/interaction.ts";
export { displayMatchesStored, commitShowsTyped, escapeKeepsStored, rejectedRestoresStored } from "./properties/data.ts";
export { sortedWithinSiblings, filterIsSound } from "./properties/sort-filter.ts";
export { hostWriteKeepsOtherEditor, editorCommitAfterHostWrite, hostSettlesAsDocumented } from "./properties/host-api.ts";
export { settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows } from "./properties/server-truth.ts";
export {
  treeDepthSteps, treeCollapsedHidesChildren, treeExpandedShowsChildren, treeSiblingNumbering, treeChevronAgreement,
  treeBridgeAgreement, treeRoundTrip, treeCursorAfterCollapse, childCursorAfterCollapse,
  childExpandedHasWrapper, childCollapsedHasNone, childLeavesLoading, childStaysMounted, childLevelsOnScreen,
} from "./properties/tree.ts";
export {
  groupedRowsUnderTheirGroups, groupCountsMatchRows, groupsInColumnOrder, noGroupRowsWhenUngrouped, groupedReaderHealthy,
} from "./properties/grouped.ts";
export {
  pageTurnCursor, pageTurnDropsRange, pageTurnSelectsNothingNew, pageFailureShown, pageRetryRecovers, pagingExtractorOk,
} from "./properties/paging.ts";
export {
  activationOnlyWhenConfigured, activationFromConfiguredGesture, activationCarriesActiveRow, configuredGestureActivates,
} from "./properties/row-activated.ts";
export {
  editCloseOutcome, editCommitsOnce, editorCloseKeepsFocusInGrid, editorFollowsRowThroughMotion,
  groupCollapseHidesEditRow,
} from "./properties/edit-under-motion.ts";

/** What lands on an open editor, each family weighted within. */
const disruptors = weighted([
  // Query changes: through the host and the filter box without a blur, and
  // the user's header click and fixture controls (which blur first).
  [30, grid(rootSorts)],
  [20, grid(rootFilters)],
  [10, grid(filter)],
  [10, headerClicks],
  [5, otherFixtureClicks],
  // Page turn keeping focus, refetches.
  [25, grid(pageTurnKeepFocus)],
  [10, grid(hostRefetch)],
  [15, grid(serverRefetch)],
  // Collapse and regroup.
  [25, grid(collapseWithoutBlur)],
  [20, grid(hostExpansion)],
  [10, chevronClicks],
  [15, groupActions],
  // Host writes, into the editor's row and its own cell (ruling 28).
  [15, grid(hostWrite)],
  [10, grid(hostWriteEditorCell)],
  // Removals: host `removeRow` and a server delete of the editor's row.
  [25, grid(editorRowRemovals)],
  [20, grid(serverEditorRowChanges)],
  // A commit that moves or hides the row, and cursor moves.
  [20, grid(commitOnMovingColumn)],
  [10, grid(sortOnEditorColumn)],
  [10, grid(hostCursor)],
]);

export const editUnderMotionActions = weighted([
  [10, wait],
  [150, waitWhileBusy],
  // Opening editors and typing into them.
  [120, grid(plainKeys)],
  [80, grid(typeToEdit)],
  [150, grid(typeInEditorByColumn({
    name: "text", qty: "number", price: "number", due: "date", color: "select", status: "lookup", owner: "lookup",
  }))],
  [40, grid(openOrToggle)],
  [40, grid(comboboxKeys)],
  [20, grid(dateEntry)],
  [60, grid(cellClicks)],
  [20, grid(chords)],
  // The disruptors: about three times the typing weight while an editor is
  // open, and a little at any time.
  [450, whileEditing(disruptors)],
  [30, disruptors],
]);
