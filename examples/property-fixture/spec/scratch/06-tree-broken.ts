// Scratch spec (break proof): the tree rules plus one action that corrupts
// the tree DOM the way a grid bug would, the corruption the `break` URL
// parameter names, so each run shows the rule it names fails for that
// corruption. A DOM edit is all these can do, so the rules that judge the
// grid's behaviour with no DOM edit are proven by the grid mutants in
// scratch/tree-grouped-mutants.mjs (`tree-single-child-leaf`,
// `tree-setsize-off`). Run one kind per run:
//
//   node scripts/property.mjs test spec/scratch/06-tree-broken.ts "?shape=tree-mixed&virtualize=0&break=posinset" --port 4706 --no-build --keep-going --time-limit 1m
//   node scripts/property.mjs test spec/scratch/06-tree-broken.ts "?shape=tree-mixed&virtualize=0&break=chevron" --port 4706 --no-build --keep-going --time-limit 1m
//   node scripts/property.mjs test spec/scratch/06-tree-broken.ts "?shape=tree-mixed&virtualize=0&break=hide-child" --port 4706 --no-build --keep-going --time-limit 1m
//
// Run with `virtualize=0`. Under the page's default row window the transition
// and run rules skip a state whose DOM is not a window of the bridge's rows
// (`treeRuns` is null under `windowed.rows`), so `hide-child` would be
// reported by `treeBridgeAgreement` alone, not by the rule it names.
//
// - `posinset` (`06:break-posinset`): the second tree row reports position 99
//   (treeSiblingNumbering);
// - `chevron` (`06:break-chevron`): removes the first chevron button
//   (treeChevronAgreement; a DOM edit only);
// - `hide-child` (`06:break-hide-child`): removes every row of the first
//   expanded row's subtree, so the expanded row is followed by no child
//   (treeExpandedShowsChildren; `treeBridgeAgreement`, re-exported here,
//   also fails).
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction } from "../lib/custom.ts";
import { SEL, levelRoots, rowsOfLevel } from "../lib/dom.ts";
import { wait } from "../lib/actions.ts";
import { q } from "../lib/reach.ts";

export * from "../properties/tree.ts";

function firstRows(document: Document): HTMLElement[] {
  const root = levelRoots(document)[0];
  return root ? rowsOfLevel(root) : [];
}

const breakPosinset = customAction("06:break-posinset", (document) => {
  const r = firstRows(document)[1];
  if (!r) return false;
  r.setAttribute("aria-posinset", "99");
  return true;
});

const breakChevron = customAction("06:break-chevron", (document) => {
  const b = document.querySelector(SEL.treeChevron);
  if (!b) return false;
  b.remove();
  return true;
});

const breakHideChild = customAction("06:break-hide-child", (document) => {
  const rows = firstRows(document);
  const i = rows.findIndex((r) => r.getAttribute("aria-expanded") === "true");
  if (i < 0 || !rows[i + 1]) return false;
  const level = Number(rows[i].getAttribute("aria-level") ?? "0");
  for (let j = i + 1; j < rows.length && Number(rows[j].getAttribute("aria-level") ?? "0") > level; j++) rows[j].remove();
  return true;
});

/** The corruption the `break` URL parameter names (none for an unknown one). */
const breaks = actions(() => {
  const kind = String(q().break ?? "");
  if (kind === "posinset") return [breakPosinset()];
  if (kind === "chevron") return [breakChevron()];
  if (kind === "hide-child") return [breakHideChild()];
  return [];
});

export const brokenActions = weighted([
  [5, wait],
  [1, breaks],
]);
