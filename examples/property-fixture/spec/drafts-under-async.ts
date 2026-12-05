// Runnable spec `drafts-under-async` (plan 13, D3; unmount and dispose while
// a draft saves are spec/drafts-dispose.ts, which shares this rule list,
// lib/drafts-under-async-rules.ts): draft rows saved on a slow, failing
// source (REST with `apply=arrival` and `reorder`, or the in-memory source
// with `memoryLatency=1`) while their level is refetched, filtered, paged
// away, collapsed, or loses its parent row (host `removeRow`, a server
// delete). Oracle: the insert log (what the grid sent, what the source
// answered) against the grid's draft events and rows, and on REST the
// server's ledger: one row per successful save, no `failed` event after a
// successful insert, a saved row that stays.
//
// Which rule targets which race:
// - R7, a draft failed after its insert succeeded because its level left
//   while it saved (bug 33, fixed): `draftEventsMatchInsert`.
// - R9, with the grid's own `draft-N` keys a new draft takes the key of a
//   saved row (bug 30, fixed): `draftNotBesideDataRow`, `draftKeyUnique`,
//   `draftShowingValueNotBlank`, `draftLeftWithValueIsSent` and
//   `draftMarkMatchesSource`. It needs `draftKeys=default`: the last three
//   URLs below use the grid's own keys, the others the test page's own
//   (`d-N`, unique per runtime).
// - R4, a refetch brings the new row before the insert's answer (REST; bug
//   32, fixed): `insertOutcomeMatchesServer`, `serverOneRowPerKey`,
//   `draftFailedKept`, `draftNotBesideDataRow`. Its window, the saving draft
//   shown beside that row until the insert's answer (bug 46, fixed), is
//   `draftNotBesideDataRow`'s too.
// - R3 (a fetch that drops a saved row): `settledShowsServerRows` on REST,
//   `savedInsertHeld` on the in-memory source.
//
// The rules: lib/drafts-under-async-rules.ts (shared with
// drafts-dispose.ts; its header lists the rules left out), and
// `noObserverErrors`.
//
// Latency. With `reorder` a held answer waits up to `REORDER_HOLD_MS` (3 s)
// past its jittered latency, and `writesSettle` bounds a pending write by
// the server's worst answer delay, the hold included (as spec/async-truth.ts).
// The others do not reorder.
//
//   pnpm property:test spec/drafts-under-async.ts "?shape=nested&drafts=1&source=rest&rows=30&latency=500&failRate=0.3&apply=arrival&reorder=0.3" --port 4790 --time-limit 10m
//   pnpm property:test spec/drafts-under-async.ts "?drafts=1&source=rest&pageSize=20&rows=45&latency=800&failRate=0.2&apply=arrival" --port 4790 --time-limit 10m
//   pnpm property:test spec/drafts-under-async.ts "?drafts=1&source=memory&memoryLatency=1&latency=400" --port 4790 --time-limit 10m
//   pnpm property:test spec/drafts-under-async.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=400" --port 4790 --time-limit 10m
//   pnpm property:test spec/drafts-under-async.ts "?drafts=1&draftKeys=default&source=memory&memoryLatency=1&latency=400" --port 4790 --time-limit 3m
//   pnpm property:test spec/drafts-under-async.ts "?shape=nested&drafts=1&draftKeys=default&source=memory&memoryLatency=1&latency=400" --port 4790 --time-limit 3m
//   pnpm property:test spec/drafts-under-async.ts "?drafts=1&draftKeys=default&source=rest&latency=400" --port 4790 --time-limit 3m
//
// The first is R4 and R7 on REST (a draft in a child level, its parent
// removed, collapsed, refetched); the second paging crossed with drafts (a
// draft row only on the last page: 45 rows in pages of 20); the third and
// fourth the in-memory source, where `savedInsertHeld` judges, and on the
// nested one R7 without a server. `spec/reach/drafts-under-async.ts` runs
// those four with evidence that the disruptions land while a draft saves.
// The last three are R9 on the grid's own draft keys, where bug 30's key
// reuse failed within the first two saves of one level.
//
// The mix: the draft and editing mix of `drafts`, the disruptors of
// lib/drafts-async-actions.ts, each offered only while a draft saves (or,
// for the retry, while one has failed), the refetches that bring a server
// delete to the grid, and waits while busy and while quiet.
import { weighted } from "@antithesishq/bombadil/browser";
import {
  cellClicks, chords, filter, paste, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { chevronClicks, grid, headerClicks } from "./lib/09-extra.ts";
import { waitWhileQuiet } from "./lib/async-actions.ts";
import {
  collapseWhileSaving, commitSavingAgain, deleteSavingParent, filterWhileSaving, refetchSavingLevel, refetchSavingParent,
  removeSavingParent, retryFailed, turnWhileSaving,
} from "./lib/drafts-async-actions.ts";
import { draftCellClicks, draftCommit, draftEnter, draftSetCell, levelRefetch } from "./lib/drafts.ts";
import { pageButtons } from "./lib/paging-actions.ts";
import { serverRefetch } from "./lib/server-actions.ts";

export * from "./lib/drafts-under-async-rules.ts";
export { noObserverErrors } from "./lib/09-extra.ts";

export const draftsAsyncActions = weighted([
  [10, wait],
  [250, waitWhileBusy],
  [60, waitWhileQuiet],
  // Disruptors, each only while a draft saves.
  [200, grid(refetchSavingLevel)],
  [120, grid(refetchSavingParent)],
  [120, grid(removeSavingParent)],
  [80, grid(deleteSavingParent)],
  [60, collapseWhileSaving],
  [80, grid(filterWhileSaving)],
  [80, grid(turnWhileSaving)],
  [40, grid(commitSavingAgain)],
  // While a draft has failed.
  [80, grid(retryFailed)],
  // Refetches of the levels a server delete has not reached yet (REST).
  [150, serverRefetch],
  // The base mix.
  [100, grid(draftEnter)],
  [80, grid(draftCellClicks)],
  [120, grid(plainKeys)],
  [60, grid(typeToEdit)],
  [150, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [30, grid(chords)],
  [20, grid(paste)],
  [40, grid(cellClicks)],
  [60, grid(draftCommit)],
  [50, grid(draftSetCell)],
  [30, grid(levelRefetch)],
  [20, chevronClicks],
  [10, headerClicks],
  [10, grid(filter)],
  // Page turns (with `pageSize`; nothing without), enough to reach the last
  // page, where the draft row is.
  [30, pageButtons],
]);
