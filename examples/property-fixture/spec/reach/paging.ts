// Reach run of `paging`: its rules and mix (../paging.ts) plus the evidence
// that a walk of every page under a filter completed (lib/reach.ts):
//
//   pnpm property:test spec/reach/paging.ts "?source=rest&pageSize=20&rows=200" --port 4750 --time-limit 4m
export * from "../paging.ts";
import * as rules from "../properties/paging.ts";

export const reachFilteredWalk = rules.reachFilteredWalk();
