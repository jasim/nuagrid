// Scratch spec: an early narrow run of the tree rules, used while they were
// written, with its own small mix of keys, chevron clicks, edits and filters.
// It exports every rule of properties/tree.ts and the basic error checks, no
// break. spec/tree.ts is the real runnable spec; keep this only for quick local
// runs.
//
//   node scripts/property.mjs test spec/scratch/06-tree.ts "?shape=tree-mixed" --port 4706 --time-limit 2m
//
// Exports properties and exactly one composed action generator.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { focus, targets } from "../extract/core.ts";
import {
  cellClicks,
  chords,
  filter,
  fixtureClicks,
  page,
  plainKeys,
  toggleRowWithoutBlur,
  typeInEditor,
  typeToEdit,
  wait,
  waitWhileBusy,
} from "../lib/actions.ts";
import { press } from "../lib/keys.ts";
import { testIdFingerprint } from "../lib/dom.ts";

export {
  noActionErrors,
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "../lib/formulas.ts";
export * from "../properties/tree.ts";

/** Space, Enter, Left and Right on a focused grid root: the tree keys. */
const treeKeys = actions(() => {
  const f = focus.current as { kind?: string } | null;
  return f && f.kind === "grid"
    ? [press("Space"), press("Enter"), press("ArrowLeft"), press("ArrowRight"), press("ArrowDown"), press("ArrowUp")]
    : [];
});

// Bug 02 (a collapse that hides the row of an open editor threw
// `GridRuntime.writeCell: no displayed row` from the editor's blur commit)
// is fixed, so chevron clicks are offered while an editor is open too.

type Control = { testId: string; x: number; y: number; path: string; rowId: string | null };

function toggleControls(): Control[] {
  const t = targets.current as unknown as { controls?: Control[] } | null;
  return ((t && t.controls) || []).filter((c) => c.testId === "tree-toggle" || c.testId === "expand-toggle");
}

/** Chevron clicks (tree and expand). */
const chevronClicks = actions(() =>
  toggleControls().map((c) => ({ Click: { fingerprint: testIdFingerprint("div", null, c.testId), point: { x: c.x, y: c.y } } })),
);

/** `tree:toggle-no-blur` on the same chevrons. */
const chevronNoBlur = actions(() =>
  toggleControls().filter((c) => c.rowId).map((c) => toggleRowWithoutBlur(c.path, c.rowId ?? "")),
);

/** `controlClicks` without the chevrons: row header, checkbox, Retry, header labels. */
const otherControlClicks = actions(() => {
  const t = targets.current as unknown as { controls?: Control[]; headers?: Control[] } | null;
  const controls = ((t && t.controls) || []).filter((c) => c.testId !== "tree-toggle" && c.testId !== "expand-toggle");
  return controls.map((c) => ({ Click: { fingerprint: testIdFingerprint("div", null, c.testId), point: { x: c.x, y: c.y } } }))
    .concat(((t && t.headers) || []).map((h) => ({ Click: { fingerprint: testIdFingerprint("div", "columnheader", h.testId), point: { x: h.x, y: h.y } } })));
});

export const treeActions = weighted([
  [10, wait],
  [300, waitWhileBusy],
  [200, plainKeys],
  [200, treeKeys],
  [20, typeToEdit],
  [60, typeInEditor],
  [30, chords],
  [150, cellClicks],
  [20, otherControlClicks],
  [100, chevronClicks],
  [40, chevronNoBlur],
  [40, filter],
  [3, fixtureClicks],
  [2, page],
]);
