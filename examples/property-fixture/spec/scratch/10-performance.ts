// Narrow run spec for the speed (render count) rules, used while writing
// them. It runs the basic error checks and the speed rules expected to pass,
// with a mix where keys dominate. The known failure is in
// `10-performance-known.ts`.
//
//   node scripts/property.mjs test spec/scratch/10-performance.ts "?shape=flat&rows=2000&interaction=CELL_EDITING_GRID" --port 4710 --time-limit 3m
//
// Exports properties and exactly one composed action generator.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { targets } from "../extract/core.ts";
import { testIdFingerprint } from "../lib/dom.ts";
import {
  cellClicks,
  cellDoubleClicks,
  cellShiftClick,
  chords,
  copy,
  filter,
  fixtureClicks,
  page,
  paste,
  plainKeys,
  typeInEditor,
  typeToEdit,
  wait,
  waitWhileBusy,
} from "../lib/actions.ts";

export {
  noActionErrors,
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "../lib/formulas.ts";
export {
  perfArrowKeyDomWrites,
  perfArrowKeyRenders,
  perfExtractorOncePerState,
  perfNoRemounts,
  perfNothingVisibleNoRowRenders,
} from "../properties/performance.ts";

// Bug 02 (a chevron click that collapsed the row of an open editor threw
// `GridRuntime.writeCell: no displayed row`) is fixed, so chevrons are no
// longer held back while an editor is open.
type Control = { testId: string; x: number; y: number };

/** `controlClicks` from lib/actions.ts. */
const clickControls = actions(() => {
  const t = targets.current as unknown as { controls?: Control[]; headers?: Control[] } | null;
  return ((t && t.controls) || [])
    .map((c) => ({ Click: { fingerprint: testIdFingerprint("div", null, c.testId), point: { x: c.x, y: c.y } } }))
    .concat(((t && t.headers) || []).map((h) => ({ Click: { fingerprint: testIdFingerprint("div", "columnheader", h.testId), point: { x: h.x, y: h.y } } })));
});

/** Keys dominate, so most states are arrow-key transitions with a baseline. */
export const performanceActions = weighted([
  [10, wait],
  [300, waitWhileBusy],
  [500, plainKeys],
  [40, typeToEdit],
  [120, typeInEditor],
  [80, chords],
  [15, paste],
  [10, copy],
  [150, cellClicks],
  [10, cellDoubleClicks],
  [40, clickControls],
  [10, cellShiftClick],
  [15, filter],
  [4, fixtureClicks],
  [3, page],
]);
