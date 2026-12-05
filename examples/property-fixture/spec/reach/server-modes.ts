// Reach run of the server modes (spec/server-modes.ts): evidence that the
// mode's situations come up, so a pass of the rules there means something.
// Its evidence (lib/reach.ts): with `derived=1`, a displayed footer was
// compared with the server's total in a quiet state
// (`reachDerivedFooterCompared`); with `clients=2`, the second client's
// insert reached the grid through a refetch (`reachPeerInsertLanded`).
// Each rule expects its evidence only on its own URL and holds at once on
// the other; run both.
//
//   pnpm property:test spec/reach/server-modes.ts "?shape=nested&source=rest&latency=300&rows=60&drafts=1&derived=1" --port 4790 --time-limit 4m
//   pnpm property:test spec/reach/server-modes.ts "?source=rest&latency=300&rows=60&drafts=1&clients=2" --port 4790 --time-limit 4m
import * as rules from "../properties/server-truth.ts";

export * from "../server-modes.ts";

export const reachDerivedFooterCompared = rules.reachDerivedFooterCompared();
export const reachPeerInsertLanded = rules.reachPeerInsertLanded();
