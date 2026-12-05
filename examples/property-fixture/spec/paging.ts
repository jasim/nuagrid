// Runnable spec `paging`: paging and loaded boundaries on the root level of a
// paged REST page. Rules: Bombadil's defaults, basic sanity, the paging rules
// (properties/paging.ts) and the sort and filter rules that also hold on a
// page. The mix leans on the page buttons (with and without moving focus),
// the keys that walk to a page's first or last row and past it, Retry, sort
// and filter changes, and a few edits, so an edit on one page meets a turn
// away and back. Exception rule and hold-backs: see smoke.ts.
//
// Needs `source=rest&pageSize=N` (every paging rule passes without it); add
// `boundary=1` so keys past a page's edge turn the page.
// `spec/reach/paging.ts` runs this spec with evidence that a walk of every
// page under a filter completes.
//
//   pnpm property:test spec/paging.ts "?source=rest&pageSize=20&rows=200" --port 4750 --time-limit 4m
//   pnpm property:test spec/paging.ts "?source=rest&pageSize=20&rows=200&latency=300&failRate=0.3&boundary=1" --port 4750 --time-limit 4m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellShiftClick, filter, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { grid, headerClicks, mountToggle, otherControlClicks, wordFilter } from "./lib/09-extra.ts";
import {
  boundaryKeys, edgeJumps, pageButtons, pageTurnKeepFocus, retryClicks, whenRootIdle,
} from "./lib/paging-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, oneEditor, uniqueRows, completeRows, emptyState, statusBand,
  bridgeCursorAgrees, bridgeHealthy,
} from "./properties/structure.ts";
export { cursorRowDisplayed, rangeIsRectangle, writesSettle, rejectedWritesMarked } from "./properties/interaction.ts";
export { sortedWithinSiblings, headerAgreesWithSort, filterIsSound, cursorOffFilteredRow } from "./properties/sort-filter.ts";
export {
  pageShowsFetchedRows, pageWalkShowsEveryRowOnce, pageTurnCursor, pageTurnDropsRange, pageTurnSelectsNothingNew,
  boundaryKeyRequestsLoad, pageFailureShown, pageRetryRecovers, pageValuesMatchServer, pagingExtractorOk,
} from "./properties/paging.ts";

export const pagingActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  // High, so that with latency loads land between clicks instead of being
  // superseded by the next one.
  [600, waitWhileBusy],
  [120, whenRootIdle(grid(pageButtons))],
  [120, whenRootIdle(grid(pageTurnKeepFocus))],
  [10, grid(pageButtons)],
  [10, grid(pageTurnKeepFocus)],
  [200, grid(boundaryKeys)],
  [40, grid(edgeJumps)],
  [120, grid(plainKeys)],
  [30, grid(typeToEdit)],
  [80, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [100, grid(cellClicks)],
  [10, grid(cellShiftClick)],
  [60, retryClicks],
  [20, otherControlClicks],
  [25, whenRootIdle(headerClicks)],
  [5, headerClicks],
  [8, whenRootIdle(grid(filter))],
  [12, whenRootIdle(wordFilter)],
  [4, wordFilter],
  [2, mountToggle],
]);
