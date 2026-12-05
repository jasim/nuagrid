// Reach run of `drafts-dispose`: its rules and mix (../drafts-dispose.ts)
// plus the evidence (lib/reach.ts) that the dispose lands while a draft
// saves and the next mount is judged: a draft's insert still pending after
// its runtime was disposed (`reachDraftSavingDisposed`, every URL: REST and
// in-memory, with and without `strict=1`, where the grid's own hook
// disposes); after such a dispose, the next mount ready and compared
// (`reachNextMountComparedAfterDispose`: on REST by the settled server-truth
// rules against the new server, on the in-memory source ready in a quiet
// state); a refused insert of a runtime no longer live judged against its
// own server's ledger (`reachForgottenInsertJudged`, failing REST); and from
// the lifecycle fixture, a remount (`reachRemount`) and, with `strict=1`, a
// StrictMode trial (`reachStrictTrial`).
//
//   pnpm property:test spec/reach/drafts-dispose.ts "?shape=nested&drafts=1&source=rest&rows=30&latency=500&failRate=0.3&apply=arrival" --port 4794 --time-limit 6m
//   pnpm property:test spec/reach/drafts-dispose.ts "?shape=nested&drafts=1&source=rest&rows=30&latency=500&failRate=0.3&apply=arrival&strict=1" --port 4794 --time-limit 6m
//   pnpm property:test spec/reach/drafts-dispose.ts "?shape=nested&drafts=1&source=rest&rows=30&latency=500&failRate=0.3&apply=arrival&strict=1&strictSource=shared" --port 4794 --time-limit 6m
//   pnpm property:test spec/reach/drafts-dispose.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=400" --port 4794 --time-limit 6m
//   pnpm property:test spec/reach/drafts-dispose.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=400&strict=1" --port 4794 --time-limit 6m
//   pnpm property:test spec/reach/drafts-dispose.ts "?shape=nested&drafts=1&source=memory&memoryLatency=1&latency=400&strict=1&strictSource=shared" --port 4794 --time-limit 6m
export * from "../drafts-dispose.ts";
import * as rules from "../properties/drafts-async.ts";
import * as lifecycleRules from "../properties/lifecycle.ts";

export const reachDraftSavingDisposed = rules.reachDraftSavingDisposed();
export const reachNextMountComparedAfterDispose = rules.reachNextMountComparedAfterDispose();
export const reachForgottenInsertJudged = rules.reachForgottenInsertJudged();
export const reachRemount = lifecycleRules.reachRemount();
export const reachStrictTrial = lifecycleRules.reachStrictTrial();
