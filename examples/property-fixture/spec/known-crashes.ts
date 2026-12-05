// Runnable spec `known-crashes` (crash hunting, kept out of the main
// profiles, owner question 10): Bombadil's strict `noUncaughtExceptions` over
// the actions that once crashed the grid, weighted up: the mount toggle by
// focus and click while a select editor is open (bug 05, fixed), chevron
// clicks while an editor is open (bug 02, fixed) and, with `drafts=1`,
// edits into a saving draft (bug 04, fixed). None of them throws now, so
// each run is expected to pass. `knownExceptionsOnly` fails only on the
// exceptions that `KNOWN_EXCEPTIONS` (spec/lib/09-extra.ts) does not
// list, so a new crash is told apart from the known ones.
//
// Rules: the four Bombadil defaults, `noActionErrors`, `knownExceptionsOnly`,
// `noObserverErrors` (a crash the grid catches and reports to its observer
// hook is still a crash found) and `bridgeHealthy`; no hold-back.
//
//   node scripts/property.mjs test spec/known-crashes.ts "?shape=tree-mixed" --port 4691 --time-limit 3m --keep-going
//   node scripts/property.mjs test spec/known-crashes.ts "?shape=flat&rows=20&drafts=1&source=rest&latency=400" --port 4691 --time-limit 3m --keep-going
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellDoubleClicks, chords, controlClicks, fixtureClicks, focusAndClickMountToggle, page,
  plainKeys, selectEditorOpenClose, typeInEditor, typeToEdit, wait, waitWhileBusy,
} from "./lib/actions.ts";

export {
  noActionErrors, noConsoleErrors, noHttpErrorCodes, noUncaughtExceptions, noUnhandledPromiseRejections,
} from "./lib/formulas.ts";
export { noNewUncaughtExceptions as knownExceptionsOnly, noObserverErrors } from "./lib/09-extra.ts";

export const crashActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [200, waitWhileBusy],
  [250, plainKeys],
  [80, typeToEdit],
  [150, typeInEditor],
  [40, chords],
  [150, cellClicks],
  [20, cellDoubleClicks],
  [100, controlClicks],
  [20, selectEditorOpenClose(["color"], 1)],
  [10, fixtureClicks],
  [10, focusAndClickMountToggle],
  [2, page],
]);
export { bridgeHealthy } from "./properties/structure.ts";
