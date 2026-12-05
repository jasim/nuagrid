// Runnable spec `lifecycle-faults`: the forced faults (`faults=1`,
// lib/lifecycle-actions.ts `forcedFaults`) between the editing and draft
// actions, and the mount toggle and `life:dispose` right after a fault
// fired. Target: a runtime fault while React keeps the grid mounted
// (runtime.ts ~589-593): the page must stop logging render errors, the
// faulted runtime must go quiet and refuse host reads, and the next mount
// must be live.
//
// A forced fault makes React log errors and the error boundary unmount the
// grid, so Bombadil's `noConsoleErrors` would always fail: this spec runs
// `lifeConsoleErrorsAfterFault` in its place, and
// `lifeObserverErrorsAfterFault` in place of `noObserverErrors` (console
// and observer errors only within a bound after a forced fault fired).
// This is by design and stays: `noConsoleErrors` and `noObserverErrors`
// stay strict in lifecycle.ts, which forces no fault.
//
// Rules: the other defaults, basic structure, `bridgeReadsClean` in place
// of `bridgeHealthy` (its doc, properties/structure.ts, says why), the
// unmount leak rules and every lifecycle rule. The editing, draft and
// async readers return "not ready" for a disposed or faulted runtime
// (`readableRuntime`, extract/debug.ts) and their rules would pass on it;
// none of them runs here. The rules that do run read the structure, leaks
// and lifecycle readers, and the lifecycle rules judge the runtime's state.
// The editing, draft, data, server-truth and host-settling rules run in
// lifecycle.ts: a forced fault breaks a level on purpose (notify-throw:
// `refreshError` until a later fetch lands; a bad insert identity: a draft
// that may have been saved until its level's fetch shows it), which those
// rules do not document.
//
// Under the snapshot causal design neither forced fault faults the runtime:
// an insert answered without a key is a lost answer (the adapter's
// obligations), and a fetch with a repeated key fails the fetch. So this
// spec no longer reaches its target, a runtime fault while React keeps the
// grid mounted; its rules still hold, and `reachForcedFaults` asks only
// that the faults land.
//
// The disruptors are offered only within the fault moment (3 s after a
// forced fault fired, the reader's `fault` moment), and the toggle whenever
// the page needs recovering (the error boundary, an unmounted or
// host-disposed grid, a mounted runtime that faulted), with `life:dispose`
// on a faulted runtime the page still renders (the host's dispose takes
// its grid off the page). A dispose with an operation
// in flight outside a fault is lifecycle.ts's, which runs
// `noObserverErrors` over it (bug 36, fixed).
//
//   pnpm property:test spec/lifecycle-faults.ts "?faults=1&source=rest&latency=300&drafts=1" --port 4790 --time-limit 7m
//   pnpm property:test spec/lifecycle-faults.ts "?shape=nested&faults=1&drafts=1" --port 4790 --time-limit 7m
import { weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy } from "./lib/actions.ts";
import { chevronClicks, grid } from "./lib/09-extra.ts";
import { draftCellClicks, draftCommit, draftEnter, draftSetCell, levelRefetch } from "./lib/drafts.ts";
import { hostDrafts, hostWrite } from "./lib/host.ts";
import { forcedFaults, lifeFaultMoment, lifeRecover, lifeUsable, lifecycleDisruptors } from "./lib/lifecycle-actions.ts";

export { noActionErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, oneEditor, activeLevel, focusInAllowedPlace, uniqueRows, completeRows, emptyState,
  statusBand, bridgeReadsClean,
} from "./properties/structure.ts";
export { leaksUnmountReturnsToBaseline, leaksUnmountReleasesSources } from "./properties/leaks.ts";
export {
  noEventAfterDispose, sourceNoCallAfterDispose, lifeNotMountedAndDisposed, lifeStrictLive, lifeDisposeSettles,
  lifeFaultContained, lifeConsoleErrorsAfterFault, lifeObserverErrorsAfterFault,
} from "./properties/lifecycle.ts";

export const lifecycleFaultsActions = weighted([
  [10, wait],
  [100, lifeUsable(waitWhileBusy)],
  [600, lifeRecover],
  [200, lifeUsable(lifecycleDisruptors).when(lifeFaultMoment)],
  [40, lifeUsable(grid(forcedFaults))],
  [150, lifeUsable(grid(plainKeys))],
  [60, lifeUsable(grid(typeToEdit))],
  [100, lifeUsable(grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" })))],
  [80, lifeUsable(grid(cellClicks))],
  [40, lifeUsable(chevronClicks)],
  [60, lifeUsable(grid(draftEnter))],
  [60, lifeUsable(grid(draftCellClicks))],
  [60, lifeUsable(grid(draftCommit))],
  [40, lifeUsable(grid(draftSetCell))],
  [20, lifeUsable(grid(levelRefetch))],
  [30, lifeUsable(grid(hostWrite))],
  [20, lifeUsable(grid(hostDrafts))],
]);
