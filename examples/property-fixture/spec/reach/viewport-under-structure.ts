// Reach run of `viewport-under-structure`: its rules and mix
// (../viewport-under-structure.ts) plus the evidence that the moments the
// viewport rules judge come up (properties/viewport.ts, lib/reach.ts):
//
// - an editor open while a scroll or a resize moves or resizes the scroll
//   box (`reachScrollWhileEditing`);
// - with a slow REST source, a level's answer landing while the cursor's
//   cell is out of view (`reachLoadWhileScrolledAway`);
// - with `frozen=N`, a resize with the editor on a frozen column
//   (`reachResizeWithFrozenEditor`);
// - with a slow REST source, `scrollKeptOnSameOrderRefetch`'s judged case:
//   a refetch answer landing with every level's order unchanged
//   (`reachSameOrderRefetch`).
//
//   pnpm property:test spec/reach/viewport-under-structure.ts "?shape=flat&source=rest&latency=300&rows=400&vh=300&vw=400&frozen=2&wide=40" --port 4842 --time-limit 5m
//   pnpm property:test spec/reach/viewport-under-structure.ts "?shape=nested&source=rest&latency=200&failRate=0.2&vh=320&vw=480&wide=20&seed=7" --port 4842 --time-limit 5m
//   pnpm property:test spec/reach/viewport-under-structure.ts "?shape=tree-mixed&vh=300&vw=400&frozen=1&wide=30" --port 4842 --time-limit 4m
//
// The first URL expects all four; the second all but the frozen one (no
// `frozen=N`); the third (memory source, `frozen=1`) the editor and frozen
// ones, which need no REST answer.
//
// Health rules: as in ../viewport-under-structure.ts (all of them, HTTP
// errors and `bridgeHealthy` included). The `reach*` formulas below only
// report that a situation came up.
export * from "../viewport-under-structure.ts";
import * as rules from "../properties/viewport.ts";

export const reachScrollWhileEditing = rules.reachScrollWhileEditing();
export const reachLoadWhileScrolledAway = rules.reachLoadWhileScrolledAway();
export const reachResizeWithFrozenEditor = rules.reachResizeWithFrozenEditor();
export const reachSameOrderRefetch = rules.reachSameOrderRefetch();
