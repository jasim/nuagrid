// Scratch spec (break proof): shows `treeLocalEffect` and `treeRoundTrip`
// still fail after the host lane gave them new skip cases (an expand in the
// same step as an unrelated re-sort; a host `expandAll`; a collapse with an
// editor open), and that `treeLocalEffect`'s clauses for several flips and for
// a depth change can fail. One custom action expands a collapsed tree row by
// clicking its chevron, waits for the grid to render, then corrupts the DOM
// the way a grid bug would (a DOM edit, not a fault in the grid: the grid's
// source is unchanged). Run one kind per run:
//
//   node scripts/property.mjs test spec/scratch/19-tree-loosened.ts "?shape=tree-mixed&virtualize=0&break=depth" --port 4760 --time-limit 60s
//   node scripts/property.mjs test spec/scratch/19-tree-loosened.ts "?shape=tree-mixed&virtualize=0&break=swap" --port 4760 --time-limit 60s
//   node scripts/property.mjs test spec/scratch/19-tree-loosened.ts "?shape=tree-mixed&virtualize=0&break=flip-other" --port 4760 --time-limit 60s
//   node scripts/property.mjs test spec/scratch/19-tree-loosened.ts "?shape=tree-mixed&virtualize=0&break=redepth" --port 4760 --time-limit 60s
//
// Run with `virtualize=0`: under the page's default row window both rules
// compare the bridge's rows with the DOM's fields merged in (`fullView`), so a
// corruption of the DOM alone does not reach them and the proof would fail
// silently. With the window off, the rules read the DOM.
//
// - `depth`: the first revealed row reports the expanded row's own level,
//   so it is not below it (treeLocalEffect);
// - `swap`: the first two revealed rows trade places, so an expand after a
//   collapse does not restore the rows (treeRoundTrip);
// - `flip-other`: another collapsed row is also marked expanded, with no
//   expansion logged for it, so two rows flipped in one step and one flip has
//   no cause (treeLocalEffect, several-flips clause);
// - `redepth`: a row outside the toggled subtree, present before and after,
//   reports one level deeper, with no logged cause (treeLocalEffect,
//   depth-change clause).
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction, nextFrame } from "../lib/custom.ts";
import { SEL, levelRoots, rowsOfLevel } from "../lib/dom.ts";
import { wait } from "../lib/actions.ts";
import { chevronClicks } from "../lib/09-extra.ts";
import { targets } from "../extract/core.ts";

export { noActionErrors } from "../lib/formulas.ts";
export { treeLocalEffect, treeRoundTrip } from "../properties/tree.ts";

const expandCorrupt = customAction("19t:expand-corrupt", async (document, window, rowId: string) => {
  const kind = new URLSearchParams(window.location.search).get("break") ?? "depth";
  const root = levelRoots(document)[0];
  if (!root) return false;
  const row = rowsOfLevel(root).find((r) => r.getAttribute("data-row-id") === rowId);
  const chevron = row?.querySelector<HTMLElement>(SEL.treeChevron);
  if (!row || !chevron || row.getAttribute("aria-expanded") !== "false") return false;
  chevron.click();
  await nextFrame(window);
  await nextFrame(window);
  const list = rowsOfLevel(root);
  const i = list.findIndex((r) => r.getAttribute("data-row-id") === rowId);
  const a = list[i + 1];
  const b = list[i + 2];
  if (kind === "flip-other") {
    const other = list.find((r) => r !== row && r.getAttribute("aria-expanded") === "false");
    if (!other) return false;
    other.setAttribute("aria-expanded", "true");
    return true;
  }
  if (kind === "redepth") {
    const other = list[0] !== row ? list[0] : list[list.length - 1];
    if (!other || other === row) return false;
    other.setAttribute("aria-level", String(Number(other.getAttribute("aria-level") ?? "1") + 1));
    return true;
  }
  if (!a) return false;
  if (kind === "depth") {
    a.setAttribute("aria-level", row.getAttribute("aria-level") ?? "1");
  } else if (b && a.parentElement === b.parentElement) {
    a.parentElement!.insertBefore(b, a);
  }
  return true;
});

/** The corrupting expand, offered on collapsed rows with a chevron on screen. */
const corruptExpands = actions(() => {
  const t = targets.current as { controls?: Array<{ testId: string; rowId: string | null }> } | null;
  return ((t && t.controls) || [])
    .filter((c) => c.testId === "tree-toggle" && c.rowId)
    .map((c) => expandCorrupt(c.rowId ?? ""));
});

export const loosenedActions = weighted([
  [5, wait],
  [50, chevronClicks],
  [50, corruptExpands],
]);
