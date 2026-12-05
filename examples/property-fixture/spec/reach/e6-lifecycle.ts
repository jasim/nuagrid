// Reach spec (evidence run, not a green spec) for the lifecycle fixture
// (src/lifecycle.ts): StrictMode's trial runtime (`strict=1`), a source
// shared by two runtimes (`strictSource=shared`), mount-toggle remounts and
// the forced faults (`faults=1`, lib/lifecycle-actions.ts), between the
// user's keys, typing, clicks and draft rows. Actions: the keys, typing,
// cell and chevron clicks and draft actions of the lifecycle specs on the
// grid, host draft calls, the mount toggle (by focus and click, on its
// button) and the forced faults.
//
// Rules, one line each:
// - `reachStrictTrial`, `reachSharedSource`, `reachRemount`,
//   `reachForcedFaults` (properties/lifecycle.ts): the evidence.
// - Health: `noActionErrors`, `noHttpErrorCodes`,
//   `noUnhandledPromiseRejections`, `noNewUncaughtExceptions`,
//   `bridgeReadsClean`, and, in place of `noConsoleErrors` and
//   `noObserverErrors`, `lifeConsoleErrorsAfterFault` and
//   `lifeObserverErrorsAfterFault`: a forced fault makes React log errors
//   on purpose, so errors are excused only within a bound after one fired.
//   On the two URLs without `faults=1` no fault fires, so those two rules
//   are as strict as the defaults. `bridgeReadsClean` runs in place of
//   `bridgeHealthy` (its doc, properties/structure.ts, says why).
// The judged runs are spec/lifecycle.ts and spec/lifecycle-faults.ts, which
// mix these actions in. property.mjs builds React's development build for
// the `strict=1` URLs, the only build where StrictMode runs its trial.
//
//   pnpm property:test spec/reach/e6-lifecycle.ts "?shape=nested&strict=1&seed=31" --port 4770 --time-limit 4m
//   pnpm property:test spec/reach/e6-lifecycle.ts "?shape=nested&strict=1&strictSource=shared&drafts=1&seed=32" --port 4770 --time-limit 4m
//   pnpm property:test spec/reach/e6-lifecycle.ts "?shape=nested&drafts=1&faults=1&seed=33" --port 4770 --time-limit 4m
//   pnpm property:test spec/reach/e6-lifecycle.ts "?shape=tree-mixed&source=rest&latency=300&failRate=0.1&reorder=0.2&strict=1&strictSource=shared&drafts=1&faults=1&seed=34" --port 4770 --time-limit 4m
import { weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, focusAndClickMountToggle, plainKeys, typeToEdit, wait, waitWhileBusy } from "../lib/actions.ts";
import { chevronClicks, grid } from "../lib/09-extra.ts";
import { draftCellClicks, draftCommit, draftEnter, draftSetCell } from "../lib/drafts.ts";
import { hostDrafts } from "../lib/host.ts";
import { forcedFaults } from "../lib/lifecycle-actions.ts";
import * as rules from "../properties/lifecycle.ts";

export { noActionErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "../lib/formulas.ts";
export { noNewUncaughtExceptions } from "../lib/09-extra.ts";
export { bridgeReadsClean } from "../properties/structure.ts";
export { lifeConsoleErrorsAfterFault, lifeObserverErrorsAfterFault } from "../properties/lifecycle.ts";

export const reachStrictTrial = rules.reachStrictTrial();
export const reachSharedSource = rules.reachSharedSource();
export const reachRemount = rules.reachRemount();
export const reachForcedFaults = rules.reachForcedFaults();

export const lifecycleActions = weighted([
  [5, wait],
  [30, waitWhileBusy],
  [60, grid(plainKeys)],
  [30, grid(typeToEdit)],
  [40, grid(cellClicks)],
  [20, chevronClicks],
  [20, grid(draftEnter)],
  [20, grid(draftCellClicks)],
  [20, grid(draftSetCell)],
  [30, grid(draftCommit)],
  [20, grid(hostDrafts)],
  [15, focusAndClickMountToggle],
  [10, grid(forcedFaults)],
]);
