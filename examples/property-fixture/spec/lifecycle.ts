// Runnable spec `lifecycle`: the grid unmounted, disposed by the host and
// remounted (StrictMode's trial too, `strict=1`) while work is in flight:
// an editor open, a draft saving (a grid or host commit), a cell write
// pending, a child level or a refetch loading, a host `removeRow`
// unanswered, a loaded-boundary load pending. Target: bug 36 (a dispose
// with an operation in flight; fixed, `noObserverErrors` guards it). Forced
// faults: lifecycle-faults.ts. StrictMode with one data source shared by
// the trial and the runtime that stays (`strictSource=shared`) is host
// misuse under the runtime README ("Disposal": the runtime disposes the
// `GridDataSource` it was handed), so the grid runs on a source its trial
// disposed. `sourceNoCallAfterDispose` judges such a source only once every
// runtime has disposed it, and spec/drafts-dispose.ts runs it on the
// shared URLs; this spec's URLs use `strictSource=fresh`.
//
// Rules: Bombadil's defaults (strict: no forced fault here, and a runtime
// that faults anyway fails `lifeFaultContained`); basic structure and
// `bridgeReadsClean`; `focusReturnsToGrid`; the editing, data and draft
// rules of the edit and drafts specs; the leak rules (the unmount ones and
// the source and subscription balances, back since S4d keyed the balance
// on the runtimes not yet released, 48237ca7); the server-truth rules (quiet only) and
// `hostSettlesAsDocumented`; and the lifecycle rules
// (properties/lifecycle.ts). Mix: the disruptors of lib/lifecycle-actions.ts
// (the mount toggle and `life:dispose`) at a high weight while a moment is
// open and a low one otherwise (on a slow source some call is nearly always
// in flight, so in practice mostly the high one); the mount toggle at the
// highest weight whenever the page needs it to go on (unmounted,
// host-disposed, faulted, error boundary), with every other generator held
// back then (`lifeUsable`); the edit and drafts actions, host writes,
// draft commits, refetches and `removeRow`, out-of-band server changes
// (REST) and the keys that reach a loaded boundary (paged URLs).
//
// Health rules: all of the defaults (`noObserverErrors` included: a dispose
// with an operation in flight must report none) and `bridgeReadsClean`.
// `focusReturnsToGrid` and the two balances are exported again since S4d;
// the first run of this spec confirms them. `life:dispose` does not close
// `focusReturnsToGrid`'s window as the mount toggle does, so a failure
// there is the first thing to triage.
//
// Left out:
// - `bridgeHealthy`: it fails by design after `life:dispose`, which leaves
//   the bridge on the disposed runtime (its grid no longer drawn) until the
//   mount toggle; `bridgeReadsClean` runs in its place
//   (its doc, properties/structure.ts, says why).
// - `serverMatchesGrid`: the old root-only rule; the settled* rules replace
//   it in new specs.
// Every other rule of edit.ts and drafts.ts runs unchanged: a key, click or
// paste is held back while the page needs recovering, so their steps never
// act on a disposed runtime. `settledShowsServerRows` compares missing rows
// only since E7; a new failure of it here is its own to report, not this
// spec's.
//
// The `strict=1` URLs are the first to run `noConsoleErrors` and the edit
// and draft rules on React's development build (property.mjs builds it for
// them; it is the only build where StrictMode runs its trial). A React
// development warning logged as a console error there is a finding to
// classify, not a reason to drop the rule.
//
// 6 to 8 minutes each:
//
//   pnpm property:test spec/lifecycle.ts "?drafts=1&source=rest&latency=500&failRate=0.2" --port 4790 --time-limit 8m
//   pnpm property:test spec/lifecycle.ts "?shape=nested&drafts=1&source=rest&latency=500" --port 4790 --time-limit 8m
//   pnpm property:test spec/lifecycle.ts "?shape=nested&strict=1&strictSource=fresh&source=rest&latency=300" --port 4790 --time-limit 6m
//   pnpm property:test spec/lifecycle.ts "?strict=1&strictSource=fresh&drafts=1&source=memory&memoryLatency=1&latency=300" --port 4790 --time-limit 6m
//   pnpm property:test spec/lifecycle.ts "?source=rest&pageSize=20&boundary=1&latency=400" --port 4790 --time-limit 6m
import { weighted } from "@antithesishq/bombadil/browser";
import {
  cellClicks, chords, copy, filter, paste, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";
import { chevronClicks, grid, headerClicks } from "./lib/09-extra.ts";
import { pasteAgain } from "./lib/data-actions.ts";
import { draftCellClicks, draftCommit, draftEnter, draftSetCell, levelRefetch } from "./lib/drafts.ts";
import { hostDrafts, hostRefetch, hostRemoveRow, hostWrite } from "./lib/host.ts";
import { lifeMomentOpen, lifeRecover, lifeUsable, lifecycleDisruptors } from "./lib/lifecycle-actions.ts";
import { boundaryKeys, edgeJumps } from "./lib/paging-actions.ts";
import { serverActions } from "./lib/server-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, focusAndEditingSettle, oneEditor, editorMatchesCell, editorOwnsFocus,
  activeLevel, focusInAllowedPlace, focusReturnsToGrid, uniqueRows, completeRows, emptyState,
  statusBand, oneActiveRow, activeRowInActiveLevel, bridgeCursorAgrees, bridgeEditingAgrees, bridgeReadsClean,
} from "./properties/structure.ts";
export {
  cursorFollowsKeys, cursorNeverOnFooter, inverseKeysReturn, tabStaysInGrid, rowListKeys, oneCursorCell, rangeIsRectangle, noRangeFromKeys, noRangeWithoutCellSelection, plainMoveClearsRange,
  escapeClears, rowSelectionMatchesBridge, typingStartsEdit, escapeCancelsEdit, commitMoves,
  tabFromEditorStaysInGrid, tabFromSelectEditorStaysInGrid, deleteClears, editorOnlyWhereEditable, writesSettle, rejectedWritesMarked,
  numberColumnsHoldNumbers,
  copyShape, pasteBounds, roundTripUnchanged, editorRowDisplayed, cursorRowDisplayed,
} from "./properties/interaction.ts";
export {
  commitShowsTyped, dateCommitStoresShownValue, escapeKeepsStored, rejectedRestoresStored, pasteShowsPastedText, pasteAgainChangesNothing,
  displayMatchesStored, dataReaderSeesGrid,
} from "./properties/data.ts";
export {
  draftsOnlyWhenEnabled, draftsOneUntouchedPerLevel, draftOnEmptyLevel, draftMarkMatchesSource, draftCommitAddsOneRow,
  draftBlankNotSaved, draftLeftWithValueIsSent, draftSavingUnchanged, draftHostWriteAnswer,
  draftFailedKept, draftNoDuplicateRows, draftNotBesideDataRow, draftsOneBlankPerLevel, draftHostWriteNeverThrows, draftShowingValueNotBlank,
} from "./properties/drafts.ts";
export {
  leaksUnmountReturnsToBaseline, leaksUnmountReleasesSources, leaksRegistrationsMatchCounters,
  leaksSourceBalance, leaksSubscriptionBalance,
} from "./properties/leaks.ts";
export { settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows } from "./properties/server-truth.ts";
export { hostSettlesAsDocumented } from "./properties/host-api.ts";
export {
  noEventAfterDispose, sourceNoCallAfterDispose, lifeNotMountedAndDisposed, lifeStrictLive, lifeDisposeSettles,
  lifeFaultContained,
} from "./properties/lifecycle.ts";

export const lifecycleActions = weighted([
  [10, wait],
  [150, lifeUsable(waitWhileBusy)],
  [600, lifeRecover],
  [200, lifeUsable(lifecycleDisruptors).when(lifeMomentOpen)],
  [5, lifeUsable(lifecycleDisruptors).when(() => !lifeMomentOpen())],
  [150, lifeUsable(grid(plainKeys))],
  [60, lifeUsable(grid(typeToEdit))],
  [120, lifeUsable(grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" })))],
  [40, lifeUsable(grid(chords))],
  [20, lifeUsable(grid(paste))],
  [40, lifeUsable(grid(pasteAgain))],
  [10, lifeUsable(grid(copy))],
  [80, lifeUsable(grid(cellClicks))],
  [40, lifeUsable(chevronClicks)],
  [10, lifeUsable(headerClicks)],
  [10, lifeUsable(grid(filter))],
  [60, lifeUsable(grid(draftEnter))],
  [60, lifeUsable(grid(draftCellClicks))],
  [40, lifeUsable(grid(draftCommit))],
  [40, lifeUsable(grid(draftSetCell))],
  [30, lifeUsable(grid(levelRefetch))],
  [40, lifeUsable(grid(hostWrite))],
  [20, lifeUsable(grid(hostDrafts))],
  [20, lifeUsable(grid(hostRefetch))],
  [30, lifeUsable(grid(hostRemoveRow))],
  [30, lifeUsable(grid(serverActions))],
  [40, lifeUsable(grid(boundaryKeys))],
  [10, lifeUsable(grid(edgeJumps))],
]);
