// Runnable spec (kind: known list) `known-virtualization`: the virtualization
// rules that fail on today's grid for a reason the design lanes must fix, over
// the `virtualization` action mix. Not a health spec: it exports none of the
// default health rules, only the rules it holds, so a failure here is a known
// one. Run it with `--keep-going`: the two rules below fail on different
// shapes, and without it the first failure ends the run.
//
// - `ariaIndexes` is not here any more: the grid now writes `aria-rowcount`,
//   `aria-colcount`, `aria-rowindex` and `aria-colindex` while it virtualizes
//   (virtualization/aria-rows.ts), so it runs from spec/virtualization.ts.
//
// - `scrollAnchorStable`: an expand or collapse just above the viewport can
//   move the first visible row (the grid relies on the browser's scroll
//   anchoring, which fails on some shapes, e.g. tree-mixed with wide=50).
// - `editorStaysOnCell`: an open editor stays where its row was when the row
//   moves without changing size (a sort while editing, a load above it).
//
//   pnpm property:test spec/known-virtualization.ts "?shape=flat&vh=300&vw=400" --port 4830 --time-limit 1m --keep-going
export { noActionErrors } from "./lib/formulas.ts";
export {
  editorStaysOnCell, scrollAnchorStable, virtStatesCaptured,
} from "./properties/virtualization.ts";
export { virtualizationActions } from "./virtualization.ts";
