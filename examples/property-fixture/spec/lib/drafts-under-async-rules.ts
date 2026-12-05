// The rules the drafts-under-async specs share: spec/drafts-under-async.ts
// and spec/drafts-dispose.ts each `export *` from here and add their own
// (both `noObserverErrors`; drafts-dispose also its lifecycle and leak
// rules). Rules only: the mixes stay in the specs. Which race each rule
// targets is in drafts-under-async.ts's header.
//
// Rules left out:
// - `draftCommitAddsOneRow`: it requires every level's data-row count to
//   change only by its saves in a step where the level stays ready, and a
//   host `removeRow` of a parent row (these mixes' disruptor) takes a row out
//   of a ready level with no save. Its "one row per save" half stays with
//   `draftNoDuplicateRows`, `settledShowsServerRows` (REST) and
//   `savedInsertHeld` (in-memory).
// - `pageShowsFetchedRows`: a draft saved on the last page adds a row no page fetch
//   returned until the next fetch, by design. `pageRetryRecovers` waits for
//   that same check and the mixes click no Retry; `boundaryKeyRequestsLoad`
//   needs `boundary=1`.
// - `pageTurnCursor`: a turn with the cursor on the last page's draft row
//   (the page-turn moment) is a case the rule's landing claims were not
//   written for; left out rather than judged blind.
// - `reconcileMatchesLedger` and the host-write rules: the mixes make no
//   host cell writes beyond `draftSetCell`.
export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./formulas.ts";
export { noNewUncaughtExceptions } from "./09-extra.ts";
export {
  oneFocusCell, oneEditingCell, oneEditor, editorMatchesCell, uniqueRows, completeRows, statusBand,
  bridgeCursorAgrees, bridgeEditingAgrees, bridgeHealthy,
} from "../properties/structure.ts";
export { cursorRowDisplayed, writesSettle, rejectedWritesMarked } from "../properties/interaction.ts";
export { displayMatchesStored } from "../properties/data.ts";
export {
  draftsOnlyWhenEnabled, draftsOneUntouchedPerLevel, draftOnEmptyLevel, draftMarkMatchesSource, draftBlankNotSaved,
  draftLeftWithValueIsSent, draftSavingUnchanged, draftHostWriteAnswer, draftFailedKept,
  draftNoDuplicateRows, draftNotBesideDataRow, draftsOneBlankPerLevel, draftHostWriteNeverThrows, draftShowingValueNotBlank,
} from "../properties/drafts.ts";
export { settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows } from "../properties/server-truth.ts";
export { insertOutcomeMatchesServer, serverOneRowPerKey } from "../properties/async-truth.ts";
export { hostSettlesAsDocumented } from "../properties/host-api.ts";
export {
  pageWalkShowsEveryRowOnce, pageTurnDropsRange, pageTurnSelectsNothingNew, pageFailureShown, pageValuesMatchServer,
  pagingExtractorOk,
} from "../properties/paging.ts";
export { draftEventsMatchInsert, draftKeyUnique, savedInsertHeld } from "../properties/drafts-async.ts";
