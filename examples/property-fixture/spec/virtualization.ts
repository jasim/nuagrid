// Runnable spec `virtualization`: the virtualization rules
// (properties/virtualization.ts, README, "Virtualization") over scrolling
// on both axes, cursor keys and chords, edits, copies, chevrons, sorts and
// the `anchor:*` changes above the viewport. Run it in a small viewport, so
// that the default 200 rows and the wide shapes overflow on both axes.
//
// Actions, all on the grid unless said: `scrolls` (the scroll box, wheel and
// keys), plain keys and chords, typing to edit and in the editor, copy, cell
// clicks, chevron and header clicks in the viewport, `anchorChanges` (expand
// or collapse above the viewport), the filter box, and `frozenEdgeKeys`
// (Tab and arrows at the frozen edge).
//
// Rules: the virtualization rules, `ariaIndexes` among them, the default
// health rules (uncaught exceptions, rejections, console, HTTP, observer and
// action errors) and `bridgeHealthy`. Held back: `editorStaysOnCell` and
// `scrollAnchorStable` (known failures, spec/known-virtualization.ts).
// `totalHeightTrue`, `cursorMoveScrollsIntoView` and `frozenEdgeKeyMoves` run
// here although the viewport mix holds them back: the hold-back policy, the
// URLs they failed on and why these URLs are expected to pass are in
// spec/known-viewport-under-structure.ts.
//
//   pnpm property:test spec/virtualization.ts "?shape=flat&vh=300&vw=400" --port 4830 --time-limit 3m
//   pnpm property:test spec/virtualization.ts "?shape=nested&vh=300&vw=400&wide=50" --port 4830
//   pnpm property:test spec/virtualization.ts "?shape=tree-mixed&vh=300&vw=400&frozen=2" --port 4830
//
// URL parameters it reads (src/params.ts): `vh`, `vw`, `frozen`,
// `virtualize` (on unless `virtualize=0`, as in the grid), `wide`, plus
// every shape and source parameter.
import { weighted } from "@antithesishq/bombadil/browser";
import { chords, copy, filter, plainKeys, typeInEditor, typeToEdit, wait, waitWhileBusy } from "./lib/actions.ts";
import { grid } from "./lib/09-extra.ts";
import {
  anchorChanges, frozenEdgeKeys, scrolls, viewportCellClicks, viewportChevronClicks, viewportHeaderClicks,
} from "./lib/virtualization-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export { bridgeHealthy } from "./properties/structure.ts";
export {
  windowContiguous, columnWindowContiguous, pinnedRowsMounted, pinnedColumnsMounted, headerAlignsWithBody,
  focusSurvivesScroll, cursorMoveScrollsIntoView, editorFollowsCell, columnWidthsStable,
  totalHeightTrue, ariaIndexes, rangeCopyOffscreen, frozenColumnsStayInView, frozenCellsAlignWithRows,
  frozenEdgeKeyMoves, frozenRangeMarks, scrollKeptOnSortAndFilter, virtStatesCaptured,
} from "./properties/virtualization.ts";

export const virtualizationActions = weighted([
  [10, wait],
  [200, waitWhileBusy],
  [300, grid(scrolls)],
  [300, grid(plainKeys)],
  [150, grid(chords)],
  [40, grid(typeToEdit)],
  [120, grid(typeInEditor)],
  [40, grid(copy)],
  [120, grid(viewportCellClicks)],
  [25, grid(viewportChevronClicks)],
  [15, grid(viewportHeaderClicks)],
  [40, grid(anchorChanges)],
  [10, grid(filter)],
  [150, grid(frozenEdgeKeys)],
]);
