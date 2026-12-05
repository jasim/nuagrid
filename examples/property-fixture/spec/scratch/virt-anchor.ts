// Scratch spec: `scrollAnchorStable` alone, over a mix of scrolls and
// host-API expand and collapse above the viewport, so the rule is judged
// often. With `break=anchor-off` it also installs the virt-broken breaks
// (it re-exports their installer through `virtBreakInstalled`).
//
//   node scripts/property.mjs test spec/scratch/virt-anchor.ts "?shape=tree-wide&vh=300&vw=400" --port 4830 --time-limit 1m --keep-going
//   node scripts/property.mjs test spec/scratch/virt-anchor.ts "?shape=tree-wide&vh=300&vw=400&break=anchor-off" --port 4830 --time-limit 1m --keep-going
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { wait } from "../lib/actions.ts";
import { scrolls, toggleAbove } from "../lib/virtualization-actions.ts";
import { virt } from "../extract/virtualization.ts";

export { noActionErrors } from "../lib/formulas.ts";
export { scrollAnchorStable, virtStatesCaptured } from "../properties/virtualization.ts";
export { virtBreakInstalled } from "./virt-broken.ts";

const toggles = actions(() => {
  const v = virt.current as unknown as { ready?: boolean; scroll?: { top: number } } | null;
  return v && v.ready && v.scroll && v.scroll.top > 0 ? [toggleAbove("expand"), toggleAbove("collapse")] : [];
});

export const anchorActions = weighted([
  [1, wait],
  [10, scrolls],
  [10, toggles],
]);
