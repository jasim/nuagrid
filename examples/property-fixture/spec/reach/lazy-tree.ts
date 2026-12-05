// Reach run of the lazy-tree spec (spec/lazy-tree.ts: its rules and mix,
// the mount toggle and `leaksUnmountReleasesSources` included) with evidence that its disruptors land while the stateful moments are
// open (properties/lazy-tree.ts): a collapse of a row whose child level was
// on its first load (`reachCollapseDuringChildLoad`), a child level
// released while it fetched (`reachReleaseDuringChildFetch`), a root
// filter, sort or page turn while a child level fetched
// (`reachLoadDisruptedByRootChange`), Retry on a child level's error band
// (`reachRetryOnChildError`) with its focus move judged
// (`reachRetryFocusJudged`), a child level in `refreshError`
// (`reachRefreshErrorChild`), a stored grid delete of a row with a
// registered child level or an applied server delete of a row with open
// children (`reachRemoveParentWithChildLevel`), a refused one with the row
// kept (`reachRefusedRemovalWithChildLevels`), an expand of a row whose
// delete was in flight (`reachExpandDuringRemove`), and, with `replace=1`, a
// replacement dropping the cursor row's ancestor two or more steps up
// (`reachDeepReplaceDropsCursorLevel`). Each holds at once on a query that
// does not call for its case.
//
//   pnpm property:test spec/reach/lazy-tree.ts "?shape=nested&rows=200&source=rest&latency=600&failRate=0.3&childLoadFail=0.4" --port 4780 --time-limit 5m
//   pnpm property:test spec/reach/lazy-tree.ts "?shape=nested&rows=200&source=rest&latency=600&failRate=0.2&childLoadFail=0.3&removeFail=0.3&interaction=ROW_PRIMARY_MASTER_DETAIL&drafts=1" --port 4780 --time-limit 5m
//   pnpm property:test spec/reach/lazy-tree.ts "?shape=nested&rows=200&source=rest&latency=600&pageSize=10&childLoadFail=0.3" --port 4780 --time-limit 5m
//   pnpm property:test spec/reach/lazy-tree.ts "?shape=nested&rows=120&source=memory&memoryLatency=1&latency=300&replace=1" --port 4780 --time-limit 5m
import * as rules from "../properties/lazy-tree.ts";

export * from "../lazy-tree.ts";

export const reachCollapseDuringChildLoad = rules.reachCollapseDuringChildLoad();
export const reachReleaseDuringChildFetch = rules.reachReleaseDuringChildFetch();
export const reachLoadDisruptedByRootChange = rules.reachLoadDisruptedByRootChange();
export const reachRetryOnChildError = rules.reachRetryOnChildError();
export const reachRetryFocusJudged = rules.reachRetryFocusJudged();
export const reachRefreshErrorChild = rules.reachRefreshErrorChild();
export const reachRemoveParentWithChildLevel = rules.reachRemoveParentWithChildLevel();
export const reachRefusedRemovalWithChildLevels = rules.reachRefusedRemovalWithChildLevels();
export const reachExpandDuringRemove = rules.reachExpandDuringRemove();
export const reachDeepReplaceDropsCursorLevel = rules.reachDeepReplaceDropsCursorLevel();
