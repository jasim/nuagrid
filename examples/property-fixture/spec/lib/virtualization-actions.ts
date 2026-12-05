// Actions for the virtualization rules (README "Virtualization"): scrolling, clicks
// kept inside the viewport, and the changes above the viewport that
// `scrollAnchorStable` judges.
//
// - Scrolling: Bombadil's own ScrollUp and ScrollDown (a mouse wheel at a
//   point inside the viewport), plus custom actions for what a wheel
//   without modifiers cannot do: `scroll:x` moves the scroll element
//   sideways by a fixed step, `scroll:jump` sets it to a fixed fraction of
//   its range on one axis.
// - `anchor:*`: changes made through the grid's host API (as an app makes
//   them, with no click that could move the cursor or scroll):
//   expanding or collapsing a root row that lies wholly above the viewport,
//   sorting the root level, filtering it. The arguments are fixed lists.
//
// Handlers run in the page; module top level runs in Boa too.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { targets } from "../extract/core.ts";
import { scrollElement, viewportRect, virt } from "../extract/virtualization.ts";
import { customAction } from "./custom.ts";
import { chord, press } from "./keys.ts";
import { SEL, levelRoots, testIdFingerprint } from "./dom.ts";
import { ANCHOR_FILTER, ANCHOR_SORT, TOGGLE_ABOVE_ACTION } from "./virtualization-names.ts";
import { normaliseFilter } from "../../shared/filter.ts";
import filterTerms from "./filter-terms.json";

type Gen = ActionGenerator<ActionTemplate>;

type View = { left: number; top: number; right: number; bottom: number };

function view(): View | null {
  const v = virt.current as unknown as { ready?: boolean; view?: View } | null;
  if (!v || !v.ready || !v.view || v.view.right - v.view.left < 4 || v.view.bottom - v.view.top < 4) return null;
  return v.view;
}

function inside(v: View, x: number, y: number): boolean {
  return x > v.left && x < v.right - 1 && y > v.top && y < v.bottom - 1;
}

// ---------------------------------------------------------------------------
// Scrolling

/** Bombadil's wheel scroll at the viewport's centre, by 40 to 600 px. */
export const wheelScroll: Gen = actions(() => {
  const v = view();
  if (!v) return [];
  const origin = { x: Math.round((v.left + v.right) / 2), y: Math.round((v.top + v.bottom) / 2) };
  return [
    { ScrollDown: { origin, distance: [40, 600] } },
    { ScrollUp: { origin, distance: [40, 600] } },
  ] as ActionTemplate[];
});

/** Steps for `scroll:x`, in px. */
const X_STEPS = [-600, -200, -60, 60, 200, 600];
/** Fractions of the scroll range for `scroll:jump`. */
const JUMPS = [0, 0.1, 0.33, 0.5, 0.77, 0.9, 1];

/** `scroll:x(dx)`: the scroll element moves sideways by `dx` px. */
export const scrollX = customAction("scroll:x", (document, _window, dx: number) => {
  const { el } = scrollElement(document);
  const before = el.scrollLeft;
  el.scrollLeft = before + dx;
  return el.scrollLeft !== before;
});

/** `scroll:jump(axis, fraction)`: the scroll element jumps to that fraction of its range. */
export const scrollJump = customAction("scroll:jump", (document, _window, axis: string, fraction: number) => {
  const { el } = scrollElement(document);
  if (axis === "y") {
    const before = el.scrollTop;
    el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * fraction);
    return el.scrollTop !== before;
  }
  const before = el.scrollLeft;
  el.scrollLeft = Math.round((el.scrollWidth - el.clientWidth) * fraction);
  return el.scrollLeft !== before;
});

export const horizontalScroll: Gen = actions(() => (view() ? X_STEPS.map((d) => scrollX(d)) : []));

export const jumpScroll: Gen = actions(() => {
  if (!view()) return [];
  const out: ActionTemplate[] = [];
  for (const f of JUMPS) {
    out.push(scrollJump("y", f));
    out.push(scrollJump("x", f));
  }
  return out;
});

/** Every scroll action, wheel and custom. */
export const scrolls: Gen = weighted([
  [4, wheelScroll],
  [2, horizontalScroll],
  [2, jumpScroll],
]);

// ---------------------------------------------------------------------------
// Clicks inside the viewport

type CellTarget = { x: number; y: number; path: string; colId: string };

/**
 * `Click` on the sampled data cells (extract/core.ts `targets`) whose point
 * is inside the viewport. The shared `cellClicks` checks the window only,
 * so in a scroller box it would click cells the box clips.
 */
export const viewportCellClicks: Gen = actions(() => {
  const v = view();
  const t = targets.current as unknown as { cells?: string[] } | null;
  if (!v || !t || !t.cells) return [];
  const out: ActionTemplate[] = [];
  for (const line of t.cells) {
    const f = line.split("\t");
    const c: CellTarget = { x: Number(f[0]), y: Number(f[1]), path: f[2] ?? "", colId: f[4] ?? "" };
    if (!inside(v, c.x, c.y)) continue;
    out.push({ Click: { fingerprint: testIdFingerprint("div", "gridcell", "cell:" + c.path + ":" + c.colId), point: { x: c.x, y: c.y } } });
  }
  return out;
});

/** Chevron clicks (tree and child-level toggles) inside the viewport. */
export const viewportChevronClicks: Gen = actions(() => {
  const v = view();
  const t = targets.current as unknown as { controls?: Array<{ testId: string; x: number; y: number }> } | null;
  if (!v || !t || !t.controls) return [];
  return t.controls
    .filter((c) => (c.testId === "tree-toggle" || c.testId === "expand-toggle") && inside(v, c.x, c.y))
    .map((c) => ({ Click: { fingerprint: testIdFingerprint("div", null, c.testId), point: { x: c.x, y: c.y } } }) as ActionTemplate);
});

/** Sortable header clicks inside the viewport. */
export const viewportHeaderClicks: Gen = actions(() => {
  const v = view();
  const t = targets.current as unknown as { headers?: Array<{ testId: string; x: number; y: number; sortable: boolean }> } | null;
  if (!v || !t || !t.headers) return [];
  return t.headers
    .filter((h) => h.sortable && inside(v, h.x, h.y))
    .map((h) => ({ Click: { fingerprint: testIdFingerprint("div", "columnheader", h.testId), point: { x: h.x, y: h.y } } }) as ActionTemplate);
});

// ---------------------------------------------------------------------------
// Changes above the viewport (scrollAnchorStable)

type HostRuntime = {
  root: {
    tree?: { isExpanded(id: string): boolean; expand(id: string): unknown; collapse(id: string): unknown } | null;
    childLevels?: { isExpanded(id: string): boolean; expand(id: string): unknown; collapse(id: string): unknown } | null;
    data: { query?: { sort?: { set(s: unknown): Promise<unknown> }; filter?: { set(f: unknown): Promise<unknown> } } };
  };
};

function hostRuntime(window: Window): HostRuntime | null {
  const h = (window as unknown as { __nuagridHost?: { runtime(): HostRuntime | null } }).__nuagridHost;
  try {
    return h ? h.runtime() : null;
  } catch {
    return null;
  }
}

function quiet(p: unknown): void {
  if (p && typeof (p as Promise<unknown>).catch === "function") (p as Promise<unknown>).catch(() => {});
}

/**
 * `anchor:toggle-above(which)`: expands (`which` = "expand") or collapses
 * ("collapse") the lowest root row that lies wholly above the viewport and
 * can expand. A miss when there is none.
 */
export const toggleAbove = customAction(TOGGLE_ABOVE_ACTION, (document, window, which: string) => {
  const rt = hostRuntime(window);
  const root = levelRoots(document).find((r) => r.getAttribute("data-grid-depth") === "0");
  if (!rt || !root) return false;
  const api = rt.root.tree ?? rt.root.childLevels;
  if (!api) return false;
  const v = viewportRect(document, window);
  const rows = Array.from(root.querySelectorAll<HTMLElement>(SEL.row)).filter((r) => r.closest(SEL.root) === root);
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    const rect = r.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom > v.top) continue;
    if (!r.querySelector(SEL.treeChevron + "," + SEL.expandChevron)) continue;
    const id = r.getAttribute("data-row-id") ?? "";
    let open = false;
    try {
      open = api.isExpanded(id);
    } catch {
      continue;
    }
    if ((which === "expand") === open) continue;
    quiet(which === "expand" ? api.expand(id) : api.collapse(id));
    return true;
  }
  return false;
});

const SORTS: Array<Array<{ colId: string; direction: "asc" | "desc" }>> = [
  [],
  [{ colId: "qty", direction: "asc" }],
  [{ colId: "qty", direction: "desc" }],
  [{ colId: "name", direction: "asc" }],
  [{ colId: "price", direction: "desc" }],
];

/** `anchor:sort(i)`: sets the root level's sort to `SORTS[i]` through the host API. */
export const sortRoot = customAction(ANCHOR_SORT, (_document, window, i: number) => {
  const rt = hostRuntime(window);
  const sort = rt?.root.data.query?.sort;
  if (!sort || !SORTS[i]) return false;
  quiet(sort.set(SORTS[i]));
  return true;
});

/** `anchor:filter(term)`: sets the root level's filter through the host API ("" clears). */
export const filterRoot = customAction(ANCHOR_FILTER, (_document, window, term: string) => {
  const rt = hostRuntime(window);
  const filter = rt?.root.data.query?.filter;
  if (!filter) return false;
  quiet(filter.set(normaliseFilter(term)));
  return true;
});

const TERMS: string[] = (filterTerms as { terms: string[] }).terms;

/** The viewport is scrolled down (`virt.scroll.top > 0`). */
export function scrolledDown(): boolean {
  const v = virt.current as unknown as { ready?: boolean; scroll?: { top: number } } | null;
  return !!v && !!v.ready && !!v.scroll && v.scroll.top > 0;
}

/** `anchor:toggle-above`, both ways, while scrolled down. */
export const toggles: Gen = actions(() => (scrolledDown() ? [toggleAbove("expand"), toggleAbove("collapse")] : []));
/** `anchor:sort` with each fixed sort, while scrolled down. */
export const sorts: Gen = actions(() => (scrolledDown() ? SORTS.map((_, i) => sortRoot(i)) : []));
const filters: Gen = actions(() => (scrolledDown() ? TERMS.map((t) => filterRoot(t)) : []));

/**
 * Every root sort and filter through the host API, whatever the scroll: a
 * query change that does not blur an open editor, for the edit-under-motion
 * spec.
 */
export const rootSorts: Gen = actions(() => SORTS.map((_, i) => sortRoot(i)));
export const rootFilters: Gen = actions(() => TERMS.map((t) => filterRoot(t)));

/** `anchor:sort` with each fixed sort that orders by `colId` (none when no sort reads it). */
export function rootSortsOn(colId: string): ActionTemplate[] {
  const out: ActionTemplate[] = [];
  for (let i = 0; i < SORTS.length; i++) {
    if (SORTS[i]!.some((s) => s.colId === colId)) out.push(sortRoot(i));
  }
  return out;
}

/**
 * The anchor actions, offered only while the viewport is scrolled down:
 * expand and collapse above the viewport most often (they are the changes
 * `scrollAnchorStable` judges), sorts and filters less.
 */
export const anchorChanges: Gen = weighted([
  [3, toggles],
  [1, sorts],
  [1, filters],
]);

// ---------------------------------------------------------------------------
// Keys at the frozen edge

/**
 * With `frozen=N`, while the cursor is on the last frozen column or the
 * first scrolling one (and no editor is open): Tab, Shift+Tab, the arrows
 * across the edge and Shift with them (a range across the edge). Random
 * keys reach the edge rarely, and these are the moves the frozen rules
 * judge.
 */
export const frozenEdgeKeys: Gen = actions(() => {
  const v = virt.current as unknown as {
    ready?: boolean;
    editor?: { open: boolean };
    cursor?: { colId: string | null } | null;
    frozenEdge?: { lastFrozen: string | null; firstScrolling: string | null } | null;
  } | null;
  if (!v || !v.ready || !v.frozenEdge || !v.cursor || !v.cursor.colId || (v.editor && v.editor.open)) return [];
  const { lastFrozen, firstScrolling } = v.frozenEdge;
  if (v.cursor.colId === lastFrozen) return [press("Tab"), press("ArrowRight"), chord("Shift+ArrowRight")];
  if (v.cursor.colId === firstScrolling) return [chord("Shift+Tab"), press("ArrowLeft"), chord("Shift+ArrowLeft")];
  return [];
});
