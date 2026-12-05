// Narrow run spec for the memory leak rules, used while writing them. It
// runs the basic error checks and the leak rules, with a mix that removes
// and restores the grid and opens and closes select editors.
//
//   node scripts/property.mjs test spec/scratch/11-leaks.ts "?shape=nested" --port 4711 --time-limit 3m
//
// Exports properties and exactly one composed action generator.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { targets } from "../extract/core.ts";
import { leaks } from "../extract/leaks.ts";
import {
  cellClicks,
  chords,
  filter,
  focusAndClickMountToggleAction,
  page,
  plainKeys,
  selectEditorOpenClose,
  typeInEditor,
  typeToEdit,
  wait,
  waitWhileBusy,
} from "../lib/actions.ts";
import { testIdFingerprint } from "../lib/dom.ts";

export {
  noActionErrors,
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "../lib/formulas.ts";
export * from "../properties/leaks.ts";

// Bug 05 (w1-d-repro.md row 05), unmounting while a select editor is open
// (or its list is still in the DOM) made the editor's blur timer call into
// the disposed runtime ("GridRuntime has been disposed."). It is fixed, so
// the mount toggle is no longer held back. Set to true to hold it back while
// a select editor or list is open.
const gateMountOnSelect = false;

// Bug 02 (index row "An open editor is not closed when its row is hidden
// by a collapse") is fixed: control clicks are no longer held back while an
// editor is open.

function selectOpen(): boolean {
  const c = leaks.current as { selectOpen?: boolean } | null;
  return !!(c && c.selectOpen);
}

type Target = { testId: string; x: number; y: number };
type Targets = { fixture?: Target[]; controls?: Target[]; headers?: Target[] };

function t(): Targets {
  return (targets.current as unknown as Targets | null) || {};
}

function clickOf(tag: string, role: string | null, f: Target) {
  return { Click: { fingerprint: testIdFingerprint(tag, role, f.testId), point: { x: f.x, y: f.y } } };
}

const MOUNT = "fixture-mount-toggle";

/** Mount toggle by an ordinary click (see `gateMountOnSelect`). */
const mountToggle = actions(() =>
  gateMountOnSelect && selectOpen() ? [] : (t().fixture || []).filter((f) => f.testId === MOUNT).map((f) => clickOf("button", null, f)),
);

/** Mount toggle by focus and click in one task (see `gateMountOnSelect`). */
const mountToggleNoFrame = actions(() =>
  (gateMountOnSelect && selectOpen()) || !(t().fixture || []).some((f) => f.testId === MOUNT) ? [] : [focusAndClickMountToggleAction()],
);

/** The filter box (moves focus out of the grid) and page buttons. */
const otherFixtureClicks = actions(() =>
  (t().fixture || []).filter((f) => f.testId !== MOUNT && f.testId !== "fixture-reset-counters").map((f) => clickOf("button", null, f)),
);

/** Chevrons, row header controls, checkboxes, Retry and header labels. */
const controlClicks = actions(() => {
  const x = t();
  return (x.controls || []).map((c) => clickOf("div", null, c))
    .concat((x.headers || []).map((h) => clickOf("div", "columnheader", h)));
});

export const leakActions = weighted([
  [10, wait],
  [300, waitWhileBusy],
  [250, plainKeys],
  [40, typeToEdit],
  [80, typeInEditor],
  [40, chords],
  [150, cellClicks],
  [100, controlClicks],
  [40, selectEditorOpenClose(["color"], 3)],
  [20, filter],
  [8, mountToggle],
  [4, mountToggleNoFrame],
  [5, otherFixtureClicks],
  [2, page],
]);
