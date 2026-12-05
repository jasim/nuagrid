// Breaks the page on purpose to show the locality rules catch work outside
// the rows an arrow key changed. Test code only, two custom actions:
// - `perf:whole-grid` replaces the test page's render-count bridge
//   (`window.__nuagridDebug`, which is frozen, so it is swapped for a copy)
//   with one whose `renders` reports one more render per read for every
//   cell ever rendered, as if every cell on screen re-rendered on every
//   action. Row counts are left alone, so only the cell part of
//   `perfArrowKeyRenders` can fail.
// - `perf:kept-row-renders` swaps the bridge the same way, but only on a step
//   that mounted a row (a scroll in a boxed grid): every row mounted both
//   before and after that step reports one more render, as if a window move
//   re-rendered the rows it kept. Nothing visible changes in those rows, so
//   `perfNothingVisibleNoRowRenders` must fail; a rule that let off every step
//   in which the grid wrote the new rows' `aria-rowindex` would pass. Needs a
//   boxed grid (`vh=300&vw=400`), where scrolls mount rows. This fakes the
//   render counter the rule reads.
// - `perf:rewrite-status` adds a capture-phase keydown listener that, on an
//   arrow key, writes every cell's `data-cell-status` back with its own
//   value: no visible change, but a DOM write in every row.
//
//   node scripts/property.mjs test spec/scratch/10-performance-broken.ts "?shape=flat" --port 4744 --time-limit 1m --keep-going
//   node scripts/property.mjs test spec/scratch/10-performance-broken.ts "?shape=flat&vh=300&vw=400" --port 4744 --time-limit 3m --keep-going
//
// Expected: `perfArrowKeyRenders` fails on the first arrow key after the
// first wrap, and `perfArrowKeyDomWrites` on the first arrow key after the
// second. The same holds with `?shape=ledger&rollups=1`. With the second URL,
// `perfNothingVisibleNoRowRenders` also fails, on a scroll that mounts rows
// after `perf:kept-row-renders`.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, plainKeys, wait } from "../lib/actions.ts";
import { customAction } from "../lib/custom.ts";
import { grid } from "../lib/09-extra.ts";
import { scrolls } from "../lib/virtualization-actions.ts";

export { noUncaughtExceptions } from "../lib/formulas.ts";
export { perfArrowKeyDomWrites, perfArrowKeyRenders, perfNothingVisibleNoRowRenders } from "../properties/performance.ts";

type Renders = { rows: Record<string, number>; cells: Record<string, number> };
type Bridge = { renders?: () => Renders; __wholeGrid?: boolean; __keptRows?: boolean };

/** Makes every read of the bridge report one more render for every cell. */
const wholeGridRenders = customAction("perf:whole-grid", (_document, window) => {
  const w = window as unknown as { __nuagridDebug?: Bridge };
  const bridge = w.__nuagridDebug;
  if (!bridge || typeof bridge.renders !== "function" || bridge.__wholeGrid) return true;
  const real = bridge.renders.bind(bridge);
  let reads = 0;
  const renders = (): Renders => {
    reads += 1;
    const r = real();
    const cells: Record<string, number> = {};
    for (const k of Object.keys(r.cells)) cells[k] = r.cells[k] + reads;
    return { rows: r.rows, cells };
  };
  w.__nuagridDebug = Object.freeze({ ...bridge, renders, __wholeGrid: true });
  return true;
});

/**
 * After a step that mounted a row, makes every row mounted both before and
 * after it report one more render.
 */
const keptRowRenders = customAction("perf:kept-row-renders", (document, window) => {
  const w = window as unknown as { __nuagridDebug?: Bridge };
  const bridge = w.__nuagridDebug;
  if (!bridge || typeof bridge.renders !== "function" || bridge.__keptRows) return true;
  const real = bridge.renders.bind(bridge);
  const extra = new Map<string, number>();
  let before: Set<string> | null = null;
  const renders = (): Renders => {
    const now = new Set(Array.from(document.querySelectorAll('[data-grid-part="row"]')).map((r) => r.getAttribute("data-row-id") ?? ""));
    if (before) {
      let mounted = false;
      for (const id of now) if (!before.has(id)) mounted = true;
      if (mounted) for (const id of now) if (before.has(id)) extra.set(id, (extra.get(id) ?? 0) + 1);
    }
    before = now;
    const r = real();
    const rows: Record<string, number> = {};
    for (const k of Object.keys(r.rows)) rows[k] = r.rows[k] + (extra.get(k) ?? 0);
    return { rows, cells: r.cells };
  };
  w.__nuagridDebug = Object.freeze({ ...bridge, renders, __keptRows: true });
  return true;
});

/** On every arrow key, rewrites each cell's status attribute with its current value. */
const rewriteStatus = customAction("perf:rewrite-status", (document, window) => {
  const w = window as unknown as { __perfRewrite?: boolean };
  if (w.__perfRewrite) return true;
  w.__perfRewrite = true;
  window.addEventListener("keydown", (e) => {
    if (e.key.indexOf("Arrow") !== 0) return;
    for (const c of Array.from(document.querySelectorAll("[data-cell-status]"))) {
      c.setAttribute("data-cell-status", c.getAttribute("data-cell-status") ?? "");
    }
  }, { capture: true });
  return true;
});

export const brokenActions = weighted([
  [5, wait],
  [50, plainKeys],
  [20, cellClicks],
  [5, actions(() => [wholeGridRenders()])],
  [5, actions(() => [keptRowRenders()])],
  [40, grid(scrolls)],
  [5, actions(() => [rewriteStatus()])],
]);
