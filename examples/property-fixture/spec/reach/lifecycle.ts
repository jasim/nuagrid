// Reach run of the lifecycle spec (spec/lifecycle.ts: its rules and mix)
// with evidence that its disruptors land while the stateful moments are
// open (properties/lifecycle.ts, from the moments the lifecycle reader saw
// at the read before each dispose): a dispose while a draft saved
// (`reachDisposeWhileDraftSaving`), while a cell write was pending
// (`reachDisposeWhileWritePending`), while a grid delete was unanswered on
// the REST server (`reachDisposeWhileRemovalPending`), with an operation in
// flight that keeps a disposed runtime alive, bug 36's moment
// (`reachDisposeWithOperationInFlight`), and while a loaded-boundary load
// was pending (`reachDisposeWhileBoundaryPending`); an unmount while an
// editor was open (`reachUnmountWhileEditorOpen`) and while a child level
// loaded (`reachUnmountWhileChildLoading`); a host dispose
// (`reachHostDispose`); and, from E6, a StrictMode trial
// (`reachStrictTrial`) and a remount (`reachRemount`). Each holds at once
// on a query that does not call for its case. The forced faults' evidence
// is spec/reach/lifecycle-faults.ts; a shared source's is
// spec/reach/e6-lifecycle.ts.
//
//   pnpm property:test spec/reach/lifecycle.ts "?drafts=1&source=rest&latency=500&failRate=0.2" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/lifecycle.ts "?shape=nested&drafts=1&source=rest&latency=500" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/lifecycle.ts "?shape=nested&strict=1&strictSource=fresh&source=rest&latency=300" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/lifecycle.ts "?strict=1&strictSource=fresh&drafts=1&source=memory&memoryLatency=1&latency=300" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/lifecycle.ts "?source=rest&pageSize=20&boundary=1&latency=400" --port 4790 --time-limit 5m
import * as rules from "../properties/lifecycle.ts";

export * from "../lifecycle.ts";

export const reachDisposeWhileDraftSaving = rules.reachDisposeWhileDraftSaving();
export const reachDisposeWhileWritePending = rules.reachDisposeWhileWritePending();
export const reachDisposeWhileRemovalPending = rules.reachDisposeWhileRemovalPending();
export const reachDisposeWithOperationInFlight = rules.reachDisposeWithOperationInFlight();
export const reachDisposeWhileBoundaryPending = rules.reachDisposeWhileBoundaryPending();
export const reachUnmountWhileEditorOpen = rules.reachUnmountWhileEditorOpen();
export const reachUnmountWhileChildLoading = rules.reachUnmountWhileChildLoading();
export const reachHostDispose = rules.reachHostDispose();
export const reachStrictTrial = rules.reachStrictTrial();
export const reachRemount = rules.reachRemount();
