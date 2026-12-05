// Reach run of the lifecycle-faults spec (spec/lifecycle-faults.ts: its
// rules and mix) with evidence that a read saw the mounted runtime faulted
// and not disposed, so the refusal probe ran (`reachFaultWhileMounted`),
// that a disruptor disposed a runtime the read before saw mounted and
// faulted (`reachDisposeAfterFault`), and, from E6, that
// each forced fault landed (`reachForcedFaults`) and the grid was remounted
// (`reachRemount`). Each holds at once on a query that does not call for
// its case.
//
//   pnpm property:test spec/reach/lifecycle-faults.ts "?faults=1&source=rest&latency=300&drafts=1" --port 4790 --time-limit 5m
//   pnpm property:test spec/reach/lifecycle-faults.ts "?shape=nested&faults=1&drafts=1" --port 4790 --time-limit 5m
import * as rules from "../properties/lifecycle.ts";

export * from "../lifecycle-faults.ts";

export const reachFaultWhileMounted = rules.reachFaultWhileMounted();
export const reachDisposeAfterFault = rules.reachDisposeAfterFault();
export const reachForcedFaults = rules.reachForcedFaults();
export const reachRemount = rules.reachRemount();
