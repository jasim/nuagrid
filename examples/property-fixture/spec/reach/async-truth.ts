// Reach run of `async-truth`: its rules and mix (../async-truth.ts) plus the
// evidence (lib/reach.ts) that the disruptors land while their moment is
// open and the races' shapes come up on the queries that call for them:
// two grid writes to one cell in flight at once (`reachOverlappingCellWrites`)
// and answered in reverse (`reachReversedWrites`, R5); a fetch read before an
// insert and answered after it (`reachFetchReadBeforeInsertAnsweredAfter`,
// R3 insert half); a fetch read before a delete and answered, with the
// deleted row, after it (`reachFetchReadBeforeDeleteAnsweredAfter`, R3
// delete half); a fetch answered with the key of an insert not yet answered
// (`reachFetchHasKeyBeforeInsertAnswer`, R4); the settled rules comparing a
// level that raced in a quiet state after it (`reachQuietCompared`); an
// out-of-band change reaching the grid through a refetch and a level with
// one compared (`reachOutsideLanded`, `reachComparedAfterOutside`,
// properties/server-truth.ts); and the two ledger-matching rules judging
// something (`reachRefusedInsertJudged`, `reachReconcileMatched`).
//
//   pnpm property:test spec/reach/async-truth.ts "?source=rest&drafts=1&rows=60&latency=500&failRate=0.2&apply=arrival&reorder=0.5" --port 4781 --time-limit 10m
//   pnpm property:test spec/reach/async-truth.ts "?shape=nested&source=rest&drafts=1&rows=40&latency=500&failRate=0.2&apply=arrival&reorder=0.5" --port 4781 --time-limit 10m
//   pnpm property:test spec/reach/async-truth.ts "?source=rest&drafts=1&pageSize=20&rows=90&latency=500&failRate=0.2&apply=arrival&reorder=0.3" --port 4781 --time-limit 10m
export * from "../async-truth.ts";
import * as rules from "../properties/async-truth.ts";
import * as serverRules from "../properties/server-truth.ts";

export const reachOverlappingCellWrites = rules.reachOverlappingCellWrites();
export const reachReversedWrites = rules.reachReversedWrites();
export const reachFetchReadBeforeInsertAnsweredAfter = rules.reachFetchReadBeforeInsertAnsweredAfter();
export const reachFetchReadBeforeDeleteAnsweredAfter = rules.reachFetchReadBeforeDeleteAnsweredAfter();
export const reachFetchHasKeyBeforeInsertAnswer = rules.reachFetchHasKeyBeforeInsertAnswer();
export const reachQuietCompared = rules.reachQuietCompared();
export const reachRefusedInsertJudged = rules.reachRefusedInsertJudged();
export const reachReconcileMatched = rules.reachReconcileMatched();
export const reachOutsideLanded = serverRules.reachOutsideLanded();
export const reachComparedAfterOutside = serverRules.reachComparedAfterOutside();
