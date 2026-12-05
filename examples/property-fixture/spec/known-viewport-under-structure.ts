// Runnable spec (kind: known list) `known-viewport-under-structure`: the
// rules that fail on today's grid for a known reason, over the
// `viewport-under-structure` mix (viewport-under-structure.ts). They stay out
// of that spec so that a failure there is news. When a rule's bug is fixed,
// move the rule back into viewport-under-structure.ts and delete it here (and
// this file once nothing is left in it). Not a health spec: it exports none
// of the default health rules.
//
// Hold-back policy (this header is its one statement; other spec headers
// point here). A rule is held back in every spec whose documented URLs hit
// the failure. Each row below names where it was seen (results.tsv) and why
// the specs that still export the rule are expected to pass:
// - `totalHeightTrue`, `cursorMoveScrollsIntoView`: seen only on
//   `?shape=nested&source=rest&latency=200&failRate=0.2&...` (batch 7 runs 5
//   and 8), with levels in `refreshError`, `initialError` or
//   `initialLoading`. spec/virtualization.ts keeps both: its documented URLs
//   use the in-memory source, where no load fails or waits. A run of it on a
//   REST URL with `failRate` is expected to fail the same way and belongs
//   here instead.
// - `frozenEdgeKeyMoves`: seen once, on
//   `?shape=flat&source=rest&latency=300&rows=400&vh=300&vw=400&frozen=2&wide=40`
//   (batch 7 run 7: no `failRate`, no failed load); cause unknown (see the
//   table). spec/virtualization.ts keeps it because none of its documented
//   memory URLs has failed it; a failure there is triaged as this suspected
//   bug.
// - `perfNoRemounts` (bug 28; its ungroup case is fixed, the runs below
//   may have other causes):
//   seen on this mix's nested REST URL (batch 7, known list run 2), and in
//   spec/all.ts on `?shape=nested` (`bl-all-nested`), on the gate URL
//   `?shape=nested&drafts=1&source=rest&...` (`bl-all-gate`,
//   `e1-rg-all-gate`), on `?shape=tree-mixed&interaction=CELL_EDITING_GRID`
//   (`gate-all-6`), on `?shape=nested&interaction=ROW_PRIMARY_MASTER_DETAIL`
//   (`gate-all-12`, sanity pass: a tree toggle in one child level rebuilt a
//   row of the next child level) and on `?shape=grouped` (bug 28's repro).
//   By this policy spec/all.ts holds it back too, in its own known list
//   (spec/known-properties.ts). spec/navigate.ts keeps it: no failure is
//   recorded on its flat URL.
//
// | Property             | Bug                                                                |
// | `editorStaysOnCell`  | known virtualization failure: an open editor stays where its row  |
// |                      | was when the row moves without changing size (a sort, a load above) |
// | `scrollAnchorStable` | known virtualization failure: the grid keeps no anchor of its own, |
// |                      | and the browser's scroll anchoring fails on some shapes            |
// | `perfNoRemounts`     | 28 rows rebuilt from scratch on a load                             |
// | `totalHeightTrue`    | unexplained: the root level in `refreshError` (body 53 px over its |
// |                      | rows, batch 7 run 8) and small differences (+4, +7, +43, +57,      |
// |                      | batch 7 run 5), not rechecked since the reader stopped judging     |
// |                      | child-level blocks that changed while unmounted. Bug 38 (a child   |
// |                      | level in `refreshError`, repro 38 `scroll-range.mjs`) is fixed and |
// |                      | does not account for them; a root level in `refreshError` keeps    |
// |                      | the scroll range on the repro's and the paged URL                  |
// | `cursorMoveScrollsIntoView` | unexplained: two batch 7 run 5 cases with only          |
// |                      | `initialError` or `initialLoading` levels (01:37.280, 04:10.801).  |
// |                      | Bug 38 (a key onto the rows of a child level in `refreshError`,    |
// |                      | repro 38 `key-scroll.mjs`) is fixed and does not account for them: |
// |                      | a level that has not loaded draws no `Grid`, so its box was        |
// |                      | measured right before the fix too                                  |
// | `frozenEdgeKeyMoves` | suspected, not reproduced: Shift+Tab from the first scrolling      |
// |                      | column moved the cursor to another row (batch 7 run 7, 180.6 s);   |
// |                      | plain horizontal keys did the same away from the frozen edge in    |
// |                      | that run (164.3 s ArrowLeft r-375 to r-209, then back to r-375).   |
// |                      | Trace `b7-vus-viewport-under-structure-7.bin`, 160-185 s           |
//
//   pnpm property:test spec/known-viewport-under-structure.ts "?shape=flat&source=rest&latency=300&rows=400&vh=300&vw=400&frozen=2&wide=40" --port 4841 --time-limit 3m
//   pnpm property:test spec/known-viewport-under-structure.ts "?shape=nested&source=rest&latency=200&failRate=0.2&vh=320&vw=480&wide=20&seed=7" --port 4841 --time-limit 3m
//   pnpm property:test spec/known-viewport-under-structure.ts "?shape=tree-mixed&vh=300&vw=400&frozen=1&wide=50" --port 4841 --time-limit 3m
//   pnpm property:test spec/known-viewport-under-structure.ts "?source=rest&latency=250&pageSize=50&vh=300&vw=400&frozen=2" --port 4841 --time-limit 3m
//
// The third is the shape on which `scrollAnchorStable` was seen to fail
// (tree-mixed with `wide=50`), which the main spec's URLs leave out; the
// fourth is the main spec's paged URL, so the rules moved here from the main
// spec keep every URL they ran on there but tree-mixed with `wide=30`.
export { noActionErrors } from "./lib/formulas.ts";
export {
  editorStaysOnCell, scrollAnchorStable, totalHeightTrue, cursorMoveScrollsIntoView, frozenEdgeKeyMoves,
} from "./properties/virtualization.ts";
export { perfNoRemounts } from "./properties/performance.ts";
export { viewportUnderStructureActions } from "./viewport-under-structure.ts";
