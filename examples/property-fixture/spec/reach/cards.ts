// Reach run of `cards`: its rules and mix (../cards.ts) plus the evidence
// that a paste landed whose run of fields on screen differs from its run in
// the schema (lib/reach.ts), the paste `cardsPasteFollowsScreen` (among
// ../cards.ts's rules) needs to tell the two orders apart:
//
//   pnpm property:test spec/reach/cards.ts "?presentation=cards&vh=400&vw=500" --port 4770 --time-limit 4m
//   pnpm property:test spec/reach/cards.ts "?shape=nested&presentation=cards&columns=extended&seed=3" --port 4770 --time-limit 4m
export * from "../cards.ts";
import { reachCardsPasteOrdersDiffer as reach } from "../properties/cards.ts";

export const reachCardsPasteOrdersDiffer = reach();
