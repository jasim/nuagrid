// Runnable spec `async-truth` (plan 13, D1): a REST server that takes each
// call into its store when it arrives and answers late and out of order
// (`apply=arrival`, `reorder`), that fails some calls (`failRate`), and
// that other users change out of band. Oracle: the server's store and
// ledger. Once quiet the grid equals the server; what the grid reports
// about each save matches what the server did with it.
//
// Rules: health and structure, the editing and draft rules that hold under
// these faults, the server-truth rules (properties/server-truth.ts) and the
// async-truth rules (properties/async-truth.ts). Which rule targets which
// race:
// - R5, two writes to one cell answered in reverse, the earlier one's late
//   answer overwriting the later value: `settledEqualsServer`.
// - R3, a fetch read before an insert or a delete and answered after it:
//   the inserted row is dropped (`settledShowsServerRows`) or the deleted
//   row comes back (`settledEqualsServer`, "not on server").
// - R4, a fetch that brings a new row before its insert is answered, so the
//   grid's source refuses the insert as a duplicate: `insertOutcomeMatchesServer`
//   (the draft shows failed although the server stored it), and on the retry
//   `serverOneRowPerKey`; the failed draft and the fetched row shown together
//   trip `draftNotBesideDataRow` too, as does the saving draft shown beside
//   that row until the insert's answer (bug 46, fixed).
// - `reconcileMatchesLedger`: the host's `saved` and `failed` events on
//   sets agree with the server's outcome for every write.
//
// Left out: `draftFailedKept`. The mix creates rows through the host
// (`async:create-row`, lib/async-actions.ts) with no draft behind them, and
// that rule fails any refused insert whose draft the grid does not hold.
// `insertOutcomeMatchesServer` and `draftMarkMatchesSource` cover a failed
// draft's mark against the source. Unmounts are left out too (piece E6).
//
// The mix: the draft and editing mix of `drafts` at a moderate weight, the
// out-of-band changes low, and the disruptors of lib/async-actions.ts, each
// offered while its moment is open (`openMoments`, extract/async-truth.ts):
// a host write to a cell whose write is still unanswered (R5), a refetch
// of a level with an insert unanswered (R4), a host row create on a level
// with a fetch unanswered (R3 insert half; a draft commit is refused while
// its level refreshes), a host row removal while a fetch is unanswered (R3
// delete half), an out-of-band write to a cell with a write unanswered,
// and, while the page is quiet, the refetches of levels that have not been
// told of an out-of-band change, so the settled rules can compare them.
// Everything but the waits, the disruptors and those quiet refetches is
// held back while a race is in flight (`betweenRaces`), so each race
// settles into a quiet state; waits while busy and while quiet let quiet
// states last.
//
// Latency. A held answer (`reorder`) waits for a later call to its level to
// be answered, at most `REORDER_HOLD_MS` past its jittered latency
// (src/sources/rest.ts, src/random.ts). `writesSettle` (properties/
// interaction.ts) bounds a pending write by the server's worst answer
// delay, the hold included, so the URLs use a moderate latency (500). No
// `hang`: a hung write would trip `writesSettle` by design.
//
//   pnpm property:test spec/async-truth.ts "?source=rest&drafts=1&rows=60&latency=500&failRate=0.2&apply=arrival&reorder=0.5" --port 4780 --time-limit 10m
//   pnpm property:test spec/async-truth.ts "?shape=nested&source=rest&drafts=1&rows=40&latency=500&failRate=0.2&apply=arrival&reorder=0.5" --port 4780 --time-limit 10m
//   pnpm property:test spec/async-truth.ts "?source=rest&drafts=1&pageSize=20&rows=90&latency=500&failRate=0.2&apply=arrival&reorder=0.3" --port 4780 --time-limit 10m
//   pnpm property:test spec/async-truth.ts "?source=rest&drafts=1&rows=60&latency=400&apply=answer" --port 4780 --time-limit 10m
//
// The last is the control: today's server order (take in on answer, no
// reordering, no failures), where R3, R4 and R5 cannot happen.
// `spec/reach/async-truth.ts` runs this spec with evidence that the races'
// shapes come up.
import { weighted } from "@antithesishq/bombadil/browser";
import {
  cellClicks, filter, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { chevronClicks, grid, headerClicks } from "./lib/09-extra.ts";
import {
  betweenRaces, createRowWhileFetching, outsideWritePending, refetchUntoldWhenQuiet, refetchWhileInserting, removeWhileFetching,
  rewritePending, waitWhileQuiet,
} from "./lib/async-actions.ts";
import { draftCellClicks, draftCommit, draftEnter } from "./lib/drafts.ts";
import { pageButtons } from "./lib/paging-actions.ts";
import { serverChanges } from "./lib/server-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, oneEditor, editorMatchesCell, uniqueRows, completeRows, statusBand,
  bridgeCursorAgrees, bridgeEditingAgrees, bridgeHealthy,
} from "./properties/structure.ts";
export { cursorRowDisplayed, writesSettle, rejectedWritesMarked } from "./properties/interaction.ts";
export { displayMatchesStored } from "./properties/data.ts";
export { draftMarkMatchesSource, draftNoDuplicateRows, draftNotBesideDataRow } from "./properties/drafts.ts";
export { settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows } from "./properties/server-truth.ts";
export { insertOutcomeMatchesServer, serverOneRowPerKey, reconcileMatchesLedger } from "./properties/async-truth.ts";

export const asyncTruthActions = weighted([
  [10, wait],
  [250, waitWhileBusy],
  [60, waitWhileQuiet],
  // Disruptors, each while its moment is open.
  [300, grid(rewritePending)],
  [250, grid(refetchWhileInserting)],
  [200, grid(createRowWhileFetching)],
  [100, grid(removeWhileFetching)],
  [80, grid(outsideWritePending)],
  // Out-of-band changes brought to the grid, while quiet (so no race is in flight).
  [200, refetchUntoldWhenQuiet],
  // The base mix, held back while a race is in flight.
  [80, betweenRaces(grid(draftEnter))],
  [60, betweenRaces(grid(draftCellClicks))],
  [30, betweenRaces(grid(draftCommit))],
  [100, betweenRaces(grid(plainKeys))],
  [60, betweenRaces(grid(typeToEdit))],
  [120, betweenRaces(grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" })))],
  [60, betweenRaces(grid(cellClicks))],
  [20, betweenRaces(chevronClicks)],
  // Out-of-band changes (their refetches are the quiet ones above).
  [20, betweenRaces(serverChanges)],
  [10, betweenRaces(headerClicks)],
  [10, betweenRaces(grid(filter))],
  // Page turns (with `pageSize`; nothing without): a draft row is offered
  // only on the last page, and a turn is a root fetch for the disruptors.
  [15, betweenRaces(pageButtons)],
]);
