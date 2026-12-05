// Runnable spec `lazy-tree`: child levels that load lazily, fail their first
// load or a refresh, are retried, collapsed while they load, lose their
// parent row (host `removeRow`, a server delete with its children, a
// replacement, a refetch, a page turn) and are expanded while their row is
// being removed. Race R14 from the registration side; a late child fetch
// after its level was released; Retry on a level released mid-fetch; an
// expand while a remove of its row is out.
//
// Rules: Bombadil's defaults; basic structure; the cursor and editor rows;
// the nested-table rules of properties/tree.ts; the leak rules on child
// levels and sources, and on the release after an unmount; the
// server-truth rules (they hold at once on `source=memory`); the host rule
// on `removeRow`'s settling; and the lazy-tree rules
// (properties/lazy-tree.ts). Mix: the disruptors of lib/lazy-tree-actions.ts
// at a high weight while a stateful moment is open (a child level loading,
// failed or refreshing, a removal in flight, the cursor inside a child
// level) and a low one otherwise; keys, clicks, typing, chevrons and, with
// `drafts=1`, the draft actions fill the rest, so editors and drafts are
// open inside child levels. A root filter is cleared again soon after it is
// set (`lazyClearRootFilter`): a filter that left the root with no rows to
// open stranded five of six batch 13 runs on an unchanging page, where
// Bombadil 0.8.0 failed to spawn a thread after about 8,190 such states.
//
// The mount toggle is in the mix at a low weight, so a runtime is also
// disposed while grid operations are in flight (they nearly always are
// here). Such a runtime keeps its sources until its operations settle
// (runtime README "Disposal"), possibly into the next runtime's life; the
// leak balances key on the runtimes not yet released (extract/leaks.ts
// `balanceKey`), `focusReturnsToGrid` closes its window on the toggle,
// `leaksUnmountReleasesSources` judges the release, and `noObserverErrors`
// holds since bug 36 (an observer error from a runtime disposed under an
// operation) was fixed.
//
// Hangs only with a finite `hangMs` short enough for `childLeavesLoading`'s
// bound, never `hangMs=0`. That rule judges each path's own load, so a
// Retry or a re-expand that starts a new load while another path still
// loads does not add the two up, and the hang URL reorders answers too. A
// child level on its first load is refetched only through its parent. 8 to
// 10 minutes each:
//
//   pnpm property:test spec/lazy-tree.ts "?shape=nested&rows=200&source=rest&latency=600&failRate=0.3&childLoadFail=0.4" --port 4780 --time-limit 8m
//   pnpm property:test spec/lazy-tree.ts "?shape=nested&rows=200&source=rest&latency=600&failRate=0.2&childLoadFail=0.3&removeFail=0.3&interaction=ROW_PRIMARY_MASTER_DETAIL&drafts=1" --port 4780 --time-limit 10m
//   pnpm property:test spec/lazy-tree.ts "?shape=nested&rows=200&source=rest&latency=400&childLoadFail=0.3&hang=0.1&hangMs=2500&reorder=0.2&apply=arrival" --port 4780 --time-limit 8m
//   pnpm property:test spec/lazy-tree.ts "?shape=nested&rows=200&source=rest&latency=600&pageSize=10&childLoadFail=0.3" --port 4780 --time-limit 8m
//   pnpm property:test spec/lazy-tree.ts "?shape=nested&rows=120&source=memory&memoryLatency=1&latency=300&replace=1" --port 4780 --time-limit 8m
//   pnpm property:test spec/lazy-tree.ts "?shape=tree-mixed&rows=200&source=memory&replace=1" --port 4780 --time-limit 8m
import { weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, plainKeys, typeInEditor, typeToEdit, wait, waitWhileBusy } from "./lib/actions.ts";
import { chevronClicks, chevronNoBlur, grid, mountToggle, treeKeys } from "./lib/09-extra.ts";
import { draftCellClicks, draftCommit, draftEnter } from "./lib/drafts.ts";
import { lazyClearRootFilter, lazyMomentOpen, lazyTreeDisruptors } from "./lib/lazy-tree-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  statusBand, emptyState, uniqueRows, completeRows, activeLevel, oneEditor, oneFocusCell, oneEditingCell,
  editorMatchesCell, bridgeCursorAgrees, bridgeEditingAgrees, bridgeHealthy, focusReturnsToGrid, focusInAllowedPlace,
} from "./properties/structure.ts";
export { cursorRowDisplayed, editorRowDisplayed } from "./properties/interaction.ts";
export {
  childExpandedHasWrapper, childCollapsedHasNone, childLeavesLoading, childStaysMounted, childLevelsOnScreen,
  childCursorAfterCollapse, treeCursorAfterCollapse,
} from "./properties/tree.ts";
export {
  leaksCollapsedRowHasNoChildLevel, leaksSourceBalance, leaksSubscriptionBalance, leaksRegistrationsMatchCounters,
  leaksUnmountReleasesSources,
} from "./properties/leaks.ts";
export { settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows } from "./properties/server-truth.ts";
export { hostSettlesAsDocumented } from "./properties/host-api.ts";
export {
  lazyRegistrationFollowsRows, lazyBandMatchesStatus, lazyNoStatusAfterRelease, lazyRetryStartsLoad,
  lazyRetryFocusLevel, lazyNoBandForReleasedLevel, lazyRefusedRemovalKeepsChildLevels,
} from "./properties/lazy-tree.ts";

export const lazyTreeActions = weighted([
  [10, wait],
  [150, waitWhileBusy],
  [200, grid(lazyTreeDisruptors).when(lazyMomentOpen)],
  [5, grid(lazyTreeDisruptors).when(() => !lazyMomentOpen())],
  [20, grid(lazyClearRootFilter)],
  [150, grid(plainKeys)],
  [80, treeKeys],
  [40, grid(typeToEdit)],
  [60, grid(typeInEditor)],
  [80, grid(cellClicks)],
  [80, chevronClicks],
  [20, chevronNoBlur],
  [20, grid(draftEnter)],
  [10, grid(draftCellClicks)],
  [10, grid(draftCommit)],
  [3, mountToggle],
]);
