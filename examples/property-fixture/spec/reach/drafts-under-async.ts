// Reach run of `drafts-under-async`: its rules and mix (../drafts-under-async.ts)
// plus the evidence (lib/reach.ts) that the disruptors land while a draft
// saves, on the queries that call for them: a refresh of the draft's own
// level (`reachDraftSavingRefetched`, REST), its level leaving after a host
// remove-row or server delete of its parent (`reachDraftSavingParentRemoved`,
// nested), a page turn (`reachDraftSavingPageTurn`, paged), a root filter
// change (`reachDraftSavingFiltered`), all while the insert is pending; a
// draft saved again after a failure (`reachDraftRetryAfterFailure`, failing
// REST); the `draftsAsync` reader pairing a committed and a failed event
// with their inserts (`reachDraftEventMatched`, failing REST; the pairing
// `draftKeyUnique` and `draftEventsMatchInsert` judge);
// `savedInsertHeld` judging a saved insert (`reachSavedInsertJudged`, the
// in-memory source); and, from properties/drafts.ts, a draft held saving
// across states and one marked failed (`reachDraftSaving`,
// `reachDraftFailed`).
//
// The rules are the main spec's own list (`export *` below), so a reach run
// checks exactly what the main spec checks.
//
//   pnpm property:test spec/reach/drafts-under-async.ts "?shape=nested&drafts=1&source=rest&rows=30&latency=500&failRate=0.3&apply=arrival&reorder=0.3" --port 4791 --time-limit 10m
//   pnpm property:test spec/reach/drafts-under-async.ts "?drafts=1&source=rest&pageSize=20&rows=45&latency=800&failRate=0.2&apply=arrival" --port 4791 --time-limit 10m
//   pnpm property:test spec/reach/drafts-under-async.ts "?drafts=1&source=memory&memoryLatency=1&latency=400" --port 4791 --time-limit 10m
//   pnpm property:test spec/reach/drafts-under-async.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=400" --port 4791 --time-limit 10m
//
// R9's shape (a draft holding a saved row's key, bug 30, fixed) needs
// `draftKeys=default` and has no reach rule: the main spec's R9 rules, on its
// `draftKeys=default` URLs, would fail on it within two saves, and
// packages/grid/src/core/runtime/default-draft-keys.test.ts pins it.
export * from "../drafts-under-async.ts";
import * as rules from "../properties/drafts-async.ts";
import * as draftRules from "../properties/drafts.ts";

export const reachDraftSavingRefetched = rules.reachDraftSavingRefetched();
export const reachDraftSavingParentRemoved = rules.reachDraftSavingParentRemoved();
export const reachDraftSavingPageTurn = rules.reachDraftSavingPageTurn();
export const reachDraftSavingFiltered = rules.reachDraftSavingFiltered();
export const reachDraftRetryAfterFailure = rules.reachDraftRetryAfterFailure();
export const reachDraftEventMatched = rules.reachDraftEventMatched();
export const reachSavedInsertJudged = rules.reachSavedInsertJudged();
export const reachDraftSaving = draftRules.reachDraftSaving();
export const reachDraftFailed = draftRules.reachDraftFailed();
