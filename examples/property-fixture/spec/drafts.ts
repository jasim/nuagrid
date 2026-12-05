// Runnable spec `drafts`: the draft-row lifecycle (`drafts=1`). Rules:
// Bombadil's defaults, basic sanity, the editing rules and the draft rules
// (properties/drafts.ts). The mix leans on reaching the draft row (a press
// on the last row and ArrowDown), clicking its cells, typing into it,
// pasting over it, committing it by leaving it or through the host's
// `drafts.commit`, host writes into it, and, on the REST source, refetches
// while it saves. Exception rule and hold-backs: see smoke.ts. Host
// commits reach every draft, blank ones and levels that are not ready
// included, where the grid refuses them (bug 25).
//
// The last query has no `drafts=1`: an empty level and every draft action
// without drafts, so `draftsOnlyWhenEnabled` is judged where it can fail (on
// every other URL drafts are on and the rule holds trivially).
//
// The first query is the one to run: only a slow, failing source keeps an
// insert pending across states and refuses some, which is what the saving
// and failed-draft rules (`draftSavingUnchanged`, `draftFailedKept`, the
// failed half of `draftMarkMatchesSource`, the pending branch of
// `draftHostWriteAnswer`) need. On the memory source
// (`?drafts=1` alone) an insert is answered before the next state and never
// refused, so those rules hold without checking. `spec/reach/drafts.ts`
// runs this spec with evidence that the cases come up.
//
//   pnpm property:test spec/drafts.ts "?drafts=1&source=rest&latency=400&failRate=0.3" --port 4720 --time-limit 4m
//   pnpm property:test spec/drafts.ts "?shape=nested&drafts=1&source=rest&latency=400&failRate=0.3" --port 4720 --time-limit 4m
//   pnpm property:test spec/drafts.ts "?drafts=1" --port 4720 --time-limit 4m
//   pnpm property:test spec/drafts.ts "?shape=empty" --port 4720 --time-limit 2m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, chords, copy, filter, page, paste, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { chevronClicks, grid, headerClicks, mountToggle } from "./lib/09-extra.ts";
import { draftCellClicks, draftCommit, draftEnter, draftSetCell, levelRefetch } from "./lib/drafts.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, focusAndEditingSettle, oneEditor, editorMatchesCell, editorOwnsFocus,
  activeLevel, uniqueRows, completeRows, emptyState, statusBand, bridgeCursorAgrees, bridgeEditingAgrees, bridgeHealthy,
} from "./properties/structure.ts";
export {
  typingStartsEdit, escapeCancelsEdit, deleteClears, editorOnlyWhereEditable, writesSettle, rejectedWritesMarked,
  numberColumnsHoldNumbers, editorRowDisplayed, cursorRowDisplayed,
} from "./properties/interaction.ts";
export {
  draftsOnlyWhenEnabled, draftsOneUntouchedPerLevel, draftOnEmptyLevel, draftMarkMatchesSource, draftCommitAddsOneRow,
  draftBlankNotSaved, draftLeftWithValueIsSent, draftSavingUnchanged, draftHostWriteAnswer,
  draftFailedKept, draftNoDuplicateRows, draftNotBesideDataRow, draftsOneBlankPerLevel, draftHostWriteNeverThrows, draftShowingValueNotBlank,
} from "./properties/drafts.ts";

export const draftActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [250, waitWhileBusy],
  [120, grid(draftEnter)],
  [150, grid(draftCellClicks)],
  [200, grid(plainKeys)],
  [100, grid(typeToEdit)],
  [200, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [60, grid(chords)],
  [40, grid(paste)],
  [10, grid(copy)],
  [60, grid(cellClicks)],
  [60, grid(draftCommit)],
  [60, grid(draftSetCell)],
  [40, grid(levelRefetch)],
  [20, chevronClicks],
  [10, headerClicks],
  [10, grid(filter)],
  [1, mountToggle],
  [1, page],
]);
