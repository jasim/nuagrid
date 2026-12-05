// Scrolling the test page's scroll box (`vh` and `vw` set), for the
// existing runnable specs. In a 300 by 400 box most of the grid is out of
// view, and keys alone rarely bring the far rows and columns into it, so
// every runnable spec mixes these in. They offer nothing when the page
// scrolls (no box), so runs without `vh`/`vw` are unchanged.
//
// - Bombadil's ScrollDown and ScrollUp: a mouse wheel at the box's centre.
// - `box:scroll(axis, px)`: the box scrolls sideways or down by a fixed step
//   (a wheel without modifiers cannot scroll sideways).
// - `box:jump(axis, fraction)`: the box jumps to a fixed fraction of its
//   range on one axis.
//
// The virtualization spec has its own, wider set (lib/virtualization-actions.ts),
// which reads the heavier `virt` extractor; this file reads only `targets`.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { targets } from "../extract/core.ts";
import { customAction } from "./custom.ts";

type Gen = ActionGenerator<ActionTemplate>;
type Box = { left: number; top: number; right: number; bottom: number };

const BOX = '[data-testid="viewport-scroller"][data-viewport="box"]';

function box(): Box | null {
  const t = targets.current as unknown as { box?: Box | null } | null;
  const b = t && t.box;
  return b && b.right - b.left >= 4 && b.bottom - b.top >= 4 ? b : null;
}

/** `box:scroll(axis, px)`: scrolls the box by `px` on `axis` ("x" or "y"). False when there is no box or it did not move. */
export const boxScroll = customAction("box:scroll", (document, _window, axis: string, px: number) => {
  const el = document.querySelector(BOX);
  if (!el) return false;
  if (axis === "y") {
    const before = el.scrollTop;
    el.scrollTop = before + px;
    return el.scrollTop !== before;
  }
  const before = el.scrollLeft;
  el.scrollLeft = before + px;
  return el.scrollLeft !== before;
});

/** `box:jump(axis, fraction)`: the box jumps to that fraction of its scroll range on `axis`. */
export const boxJump = customAction("box:jump", (document, _window, axis: string, fraction: number) => {
  const el = document.querySelector(BOX);
  if (!el) return false;
  if (axis === "y") {
    const before = el.scrollTop;
    el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * fraction);
    return el.scrollTop !== before;
  }
  const before = el.scrollLeft;
  el.scrollLeft = Math.round((el.scrollWidth - el.clientWidth) * fraction);
  return el.scrollLeft !== before;
});

const STEPS = [-300, -80, 80, 300];
const JUMPS = [0, 0.25, 0.5, 0.75, 1];

const wheel: Gen = actions(() => {
  const b = box();
  if (!b) return [];
  const origin = { x: Math.round((b.left + b.right) / 2), y: Math.round((b.top + b.bottom) / 2) };
  return [
    { ScrollDown: { origin, distance: [40, 400] } },
    { ScrollUp: { origin, distance: [40, 400] } },
  ] as ActionTemplate[];
});

const steps: Gen = actions(() => {
  if (!box()) return [];
  const out: ActionTemplate[] = [];
  for (const px of STEPS) {
    out.push(boxScroll("x", px));
    out.push(boxScroll("y", px));
  }
  return out;
});

const jumps: Gen = actions(() => {
  if (!box()) return [];
  const out: ActionTemplate[] = [];
  for (const f of JUMPS) {
    out.push(boxJump("x", f));
    out.push(boxJump("y", f));
  }
  return out;
});

/** Every box scroll; empty when the page scrolls. */
export const boxScrolls: Gen = weighted([
  [3, wheel],
  [2, steps],
  [1, jumps],
]);
