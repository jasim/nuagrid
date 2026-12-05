// Runnable spec `drafts-dispose` (plan 13, D3's unmount and dispose part,
// piece S2d): the drafts-under-async mix (spec/drafts-under-async.ts) with
// the grid unmounted while a draft saves, on a slow, failing source (REST
// with `apply=arrival`, or the in-memory source with `memoryLatency=1`),
// with and without `strict=1` (`strictSource` fresh and shared), and
// mounted again so the next mount is judged. Oracle: the insert log against
// the server's ledger still holds across the remount, on the old server as
// on the new (no insert the server stored reported refused, one row per
// key); no grid event after dispose; no data source call after its
// release; the next mount shows the server's rows.
//
// A companion spec, not a mix in drafts-under-async.ts: its URLs never
// unmount, and its rules would then see remounts they were not run with
// (its baseline would change meaning).
//
// Which rule targets which race: a draft saving when its runtime is
// disposed (the dispose end; the runtime keeps its data source until the
// save ends, runtime.ts `dispose`, and runtime/drafts.ts skips `draftSaved`
// and the draft's event once disposed):
// - the save the grid forgot, on the server its runtime was made on (a
//   remount builds a new one; extract/async-truth.ts keeps following the
//   old): `insertOutcomeMatchesServer` (the REST level source reported
//   refused an insert the server stored) and `serverOneRowPerKey` (one row
//   per key);
// - the deferred release: `sourceNoCallAfterDispose` (no call once every
//   runtime handed the source has released it), `leaksUnmountReleasesSources`
//   (every source and subscription released within the server's answer
//   bound plus 2 s of the unmount), `leaksUnmountReturnsToBaseline`;
// - the runtime's dispose ordering: `noEventAfterDispose` (no listener
//   outlives `dispose()`; what it can and cannot see is in its doc,
//   properties/lifecycle.ts). R7 (a draft saving when its level
//   unregisters) is drafts-under-async's, below;
// - the next mount: on REST `settledShowsServerRows`, `settledEqualsServer`
//   and `settledNoDuplicateRows` against the new server; on the in-memory
//   source `savedInsertHeld` for its own saves (the source keeps nothing
//   across a remount: extract/drafts-dispose.ts); and the draft rules
//   (`draftsOneUntouchedPerLevel`, `draftKeyUnique`, ...), which pair each
//   event with its own runtime's inserts, `draftEventsMatchInsert` among
//   them. Limit: the fixture builds a fresh server or store on each mount,
//   so the next mount is never compared against the server that holds the
//   forgotten save; that save is judged on the old server only.
// The rest is drafts-under-async's, for the disruptions its mix makes
// between remounts.
//
// Health rules: the shared list's (lib/drafts-under-async-rules.ts) and
// `noObserverErrors`, which drafts-under-async.ts adds and this spec adds
// back: unmounting with a REST call in flight used to record "GridRuntime
// has been disposed." observer errors (bug 36, fixed in 48237ca7), and
// lifecycle.ts runs the rule over the same moment. Watch the
// `strictSource=shared` URLs: their disposed shared source is host misuse
// and may raise "disposed" errors of its own; any failure of the rule
// there is that hazard until triaged.
//
// StrictMode. With `strict=1` the grid's `useGridRuntimeEffect` owns the
// runtime and disposes it on unmount; StrictMode also makes and disposes a
// trial runtime on each mount (React's development build, which
// property.mjs serves for these URLs). With `strictSource=shared` the trial
// disposes the one data source the kept runtime then uses: by the fixture's
// design, and the hazard stream 4's lifecycle spec judges.
// `sourceNoCallAfterDispose` judges such a source only once both runtimes
// have released it (its doc); any other rule
// that fails only on the shared URLs is that hazard until triaged.
//
//   pnpm property:test spec/drafts-dispose.ts "?shape=nested&drafts=1&source=rest&rows=30&latency=500&failRate=0.3&apply=arrival" --port 4793 --time-limit 6m
//   pnpm property:test spec/drafts-dispose.ts "?shape=nested&drafts=1&source=rest&rows=30&latency=500&failRate=0.3&apply=arrival&strict=1" --port 4793 --time-limit 6m
//   pnpm property:test spec/drafts-dispose.ts "?shape=nested&drafts=1&source=rest&rows=30&latency=500&failRate=0.3&apply=arrival&strict=1&strictSource=shared" --port 4793 --time-limit 6m
//   pnpm property:test spec/drafts-dispose.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=400" --port 4793 --time-limit 6m
//   pnpm property:test spec/drafts-dispose.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=400&strict=1" --port 4793 --time-limit 6m
//   pnpm property:test spec/drafts-dispose.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=400&strict=1&strictSource=shared" --port 4793 --time-limit 6m
//
// spec/reach/drafts-dispose.ts runs the same URLs with evidence that a
// dispose lands while a draft saves and that the next mount is compared.
//
// The mix: drafts-under-async's, the unmount while a draft saves (about a
// third of the steps while one does, against that mix's own disruptors),
// and the remount while unmounted (most steps then; the base mix's waits
// let a cut-off save answer while nothing is mounted).
import { weighted } from "@antithesishq/bombadil/browser";
import { draftsAsyncActions } from "./drafts-under-async.ts";
import { remountWhenUnmounted, unmountWhileSaving } from "./lib/drafts-async-actions.ts";

// The drafts-under-async rules (lib/drafts-under-async-rules.ts), then the
// ones this spec adds.
export * from "./lib/drafts-under-async-rules.ts";
export { noObserverErrors } from "./lib/09-extra.ts";
export { noEventAfterDispose, sourceNoCallAfterDispose } from "./properties/lifecycle.ts";
export { leaksUnmountReturnsToBaseline, leaksUnmountReleasesSources } from "./properties/leaks.ts";

export const draftsDisposeActions = weighted([
  [100, draftsAsyncActions],
  [40, unmountWhileSaving],
  [500, remountWhenUnmounted],
]);
