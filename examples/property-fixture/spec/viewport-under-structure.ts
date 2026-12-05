// Runnable spec `viewport-under-structure` (plan D7): the viewport while the
// structure under it changes. The `virtualization` mix (scrolls on both
// axes, cursor keys and chords, edits, copies, clicks in the viewport, the
// `anchor:*` changes above it), with `waitWhileBusy` lowered so loads overlap
// other actions instead of being waited out, plus host resizes of the scroll
// box and refetches, and the three moment generators of
// lib/viewport-actions.ts (`whileEditing`, `whileScrolledAway`,
// `whileLoading`; what each offers is stated there). Each offers nothing
// while its moment is closed, so each is weighted high.
//
// Rules: health, one owner, focus, model and DOM agreement, the data rules,
// server truth (quiet only), identity under sort, the virtualization rules
// (with the strict `pinnedRowsMounted` and `pinnedColumnsMounted`, which are
// what judge the pinned rows and columns through a resize or a load), and
// the four viewport rules (properties/viewport.ts).
//
// `escapeKeepsStored` is left out: it compares the stored value across one
// step and would read an out-of-band server change, landing with a refetch
// in the step of an Escape, as the grid's doing. Data truth here comes from
// `settledEqualsServer` and its siblings through the quiet gate.
//
// `completeRows` is left out: its column window pins only the frozen
// columns the page declares, and the page declares none since the grid draws
// frozen columns itself, so with `frozen=N` every row scrolled past the
// frozen columns reads as a gap after them. `columnWindowContiguous` judges
// the same rows and header (within a second rather than in every state) with
// the frozen columns pinned. It comes back once the page declares them.
//
//   pnpm property:test spec/viewport-under-structure.ts "?shape=flat&source=rest&latency=300&rows=400&vh=300&vw=400&frozen=2&wide=40" --port 4840 --time-limit 4m
//   pnpm property:test spec/viewport-under-structure.ts "?shape=tree-mixed&vh=300&vw=400&frozen=1&wide=30" --port 4840 --time-limit 3m
//   pnpm property:test spec/viewport-under-structure.ts "?shape=nested&source=rest&latency=200&failRate=0.2&vh=320&vw=480&wide=20&seed=7" --port 4840 --time-limit 4m
//   pnpm property:test spec/viewport-under-structure.ts "?source=rest&latency=250&pageSize=50&vh=300&vw=400&frozen=2" --port 4840 --time-limit 3m
//
// Kept out, in spec/known-viewport-under-structure.ts: `editorStaysOnCell`,
// `scrollAnchorStable` (known virtualization failures), `perfNoRemounts`
// (bug 28), `totalHeightTrue` and `cursorMoveScrollsIntoView` (unexplained
// cases left after the fix of bug 38, a child level in `refreshError`) and
// `frozenEdgeKeyMoves` (suspected, not reproduced). The hold-back policy
// and the failing URLs are in that file.
// `spec/reach/viewport-under-structure.ts` runs this spec with
// evidence that the moments come up.
//
// Health: the default rules (uncaught exceptions, rejections, console, HTTP,
// observer and action errors) and `bridgeHealthy`. Its REST URLs use
// `failRate=0.2`; the fake server's failures are expected HTTP answers the
// grid must survive, as in edit.ts and async-truth.ts.
import { weighted } from "@antithesishq/bombadil/browser";
import { chords, copy, filter, plainKeys, typeInEditor, typeToEdit, wait, waitWhileBusy } from "./lib/actions.ts";
import { grid } from "./lib/09-extra.ts";
import { levelRefetch } from "./lib/drafts.ts";
import { viewportResizes, whileEditing, whileLoading, whileScrolledAway } from "./lib/viewport-actions.ts";
import {
  anchorChanges, frozenEdgeKeys, scrolls, viewportCellClicks, viewportChevronClicks, viewportHeaderClicks,
} from "./lib/virtualization-actions.ts";

// Health.
export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
// One owner, focus, model and DOM.
export {
  bridgeHealthy, oneFocusCell, oneEditingCell, oneEditor, editorMatchesCell, editorOwnsFocus, activeLevel,
  focusReturnsToGrid, focusInAllowedPlace, uniqueRows, statusBand, bridgeCursorAgrees, bridgeEditingAgrees,
} from "./properties/structure.ts";
export {
  oneCursorCell, cursorNeverOnFooter, editorOnlyWhereEditable, editorRowDisplayed, cursorRowDisplayed,
  writesSettle, rejectedWritesMarked,
} from "./properties/interaction.ts";
export { displayMatchesStored, commitShowsTyped } from "./properties/data.ts";
export { sortedWithinSiblings, identityKeptUnderSort } from "./properties/sort-filter.ts";
export { treeBridgeAgreement } from "./properties/tree.ts";
export { settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows } from "./properties/server-truth.ts";
// Virtualization.
export {
  windowContiguous, columnWindowContiguous, pinnedRowsMounted, pinnedColumnsMounted, headerAlignsWithBody,
  focusSurvivesScroll, editorFollowsCell, columnWidthsStable, rangeCopyOffscreen, frozenColumnsStayInView,
  frozenCellsAlignWithRows, frozenRangeMarks, scrollKeptOnSortAndFilter,
} from "./properties/virtualization.ts";
// Viewport.
export {
  editorKeptAcrossResize, focusKeptAcrossResize, scrollKeptOnSameOrderRefetch, cursorPinnedThroughLoad,
} from "./properties/viewport.ts";

export const viewportUnderStructureActions = weighted([
  [10, wait],
  [30, waitWhileBusy],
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
  // Resizes and refetches outside the moments too, so a resize meets a
  // plain cursor and a refetch lands with nothing else going on.
  [30, grid(viewportResizes)],
  [20, grid(levelRefetch)],
  // The moments: nothing while closed.
  [150, grid(whileEditing)],
  [120, grid(whileScrolledAway)],
  [150, grid(whileLoading)],
]);
