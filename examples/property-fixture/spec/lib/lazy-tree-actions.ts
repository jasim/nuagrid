// Disruptors for lazily loaded child levels (spec/lazy-tree.ts): actions
// aimed at a child level while it loads, has failed, refreshes, or has a
// parent row being removed, and at the cursor while it sits inside a child
// level. They read the `lazyTree` reader (extract/lazy-tree.ts): its
// `children` (path, status, parent path, parent row id, shown), the grid
// deletes in flight and the cursor's depth.
//
// - Collapse the parent row of a loading or failed child level and expand
//   it again: a chevron click, a chevron `click()` without blur, and the
//   host's `childLevels.collapse` / `expand` (`lazy:toggle-parent(status,
//   method)`, aimed at the first child level in that status whose parent
//   row shows it, or for `expand` hides it).
// - Retry on a status band (real clicks on the band's button).
// - Refetch a failed or refreshing child level and the parent level of any
//   aimed one (`level:refetch`, lib/drafts.ts), and the levels an
//   out-of-band change has not reached (`serverRefetch`). A child level on
//   its first load is not refetched itself: each refetch supersedes the
//   last, so a level refetched on every step would stay loading.
// - Host `removeRow` on a row with open children, the cursor's parent row
//   and a child level's row (lib/host.ts), and the expand of a row whose
//   grid delete is in flight (`lazy:expand-removing`: collapse then expand
//   when it is open, expand when not).
// - A server delete of a row with open children (lib/server-actions.ts).
// - While a child level loads: a root filter, a sort (header clicks) and a
//   page turn (with `pageSize`).
// - `replace=1`: the in-memory replacements (lib/replace-actions.ts).
//
// `lazyClearRootFilter` clears a root filter (`filter("")`) whenever one is
// set. The root filter above is offered only while a child level loads, so
// a term that leaves the root with no rows, or with rows that open no child
// level, used to stay for the rest of the run: no child level loads, so no
// disruptor and no click target is offered again, and the run pressed keys
// and waited on an unchanging page (batch 13, five of six URLs).
//
// `lazyMomentOpen` says whether one of the stateful moments is open; the
// runnable spec weights the disruptors by it. Generators run in Boa;
// handlers in the page.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { debug } from "../extract/debug.ts";
import { lazyTreeNow, type LazyChild } from "../extract/lazy-tree.ts";
import { filter, setFilter, toggleRowWithoutBlur } from "./actions.ts";
import { customAction } from "./custom.ts";
import { refetchLevel } from "./drafts.ts";
import { clickOf, headerClicks, isChevron, t } from "./09-extra.ts";
import { hostRemoveRowAction, live } from "./host.ts";
import { q } from "./reach.ts";
import { memoryReplace } from "./replace-actions.ts";
import { serverDeleteOpenParent, serverRefetch } from "./server-actions.ts";

type Gen = ActionGenerator<ActionTemplate>;

/** Statuses whose level a disruptor aims at (a mix choice). */
const AIMED = ["initialLoading", "initialError", "refreshing", "refreshError"];

function aimed(): LazyChild[] {
  return lazyTreeNow().children.filter((c) => AIMED.indexOf(c.status) >= 0);
}

/**
 * One of the stateful moments is open: a child level loading, failed or
 * refreshing, a grid delete in flight, or the cursor inside a child level.
 */
export function lazyMomentOpen(): boolean {
  const x = lazyTreeNow();
  return aimed().length > 0 || x.removing > 0 || x.cursorDepth >= 1;
}

// ---------------------------------------------------------------------------
// Page side

/* eslint-disable @typescript-eslint/no-explicit-any */
function runtimeOf(window: Window): any {
  const h = (window as any).__nuagridHost;
  const rt = h ? h.runtime() : null;
  return rt && !rt.isDisposed() ? { h, rt } : null;
}

/**
 * `lazy:toggle-parent(status, method)`: the host's `childLevels.collapse`
 * (or `expand`) on the parent row of the first child level in `status`
 * whose parent row shows it (for `expand`: hides it).
 */
const toggleParent = customAction("lazy:toggle-parent", (_document, window, status: string, method: string) => {
  const c = runtimeOf(window);
  if (!c || (method !== "collapse" && method !== "expand")) return false;
  for (const level of c.rt.registeredLevels()) {
    const edge = c.h.trailingEdge(level.path);
    if (!edge || level.data.state().status !== status) continue;
    const parent = c.rt.level(edge.parentPath);
    const api = parent.childLevels;
    if (!api) continue;
    const rowId = c.h.makeRowId(edge.parentPath, edge.parentRowKey);
    if (api.isExpanded(rowId) !== (method === "collapse")) continue;
    api[method](rowId);
    return true;
  }
  return false;
});

/**
 * `lazy:expand-removing`: the first displayed row whose grid delete is
 * still in flight on the server (its ledger entry unanswered when the
 * action runs) is expanded: collapsed and expanded again when it is open,
 * so its child levels register (again) while it is being removed.
 */
const expandRemoving = customAction("lazy:expand-removing", (_document, window) => {
  const c = runtimeOf(window);
  const server = (window as any).__nuagridFixtureServer;
  if (!c || !server || typeof server.ledger !== "function") return false;
  const pathByKey: Record<string, string> = {};
  for (const level of c.rt.registeredLevels()) pathByKey[server.levelKey(level.path)] = level.path;
  for (const e of server.ledger(0) as any[]) {
    if (e.origin !== "grid" || e.kind !== "delete" || e.answer !== null || e.rowKey === null) continue;
    const parentPath = pathByKey[e.levelKey];
    if (parentPath === undefined) continue;
    const parent = c.rt.level(parentPath);
    const api = parent.childLevels;
    if (!api) continue;
    const rowId = c.h.makeRowId(parentPath, e.rowKey);
    const shown = (parent.displayedRows().rows as any[]).some((row) => row.id === rowId && row.kind === "data");
    if (!shown) continue;
    if (api.isExpanded(rowId)) api.collapse(rowId);
    api.expand(rowId);
    return true;
  }
  return false;
});
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------------
// Generators (Boa side)

/** Chevron clicks, real and without blur, on the parent rows of child levels in an aimed status. */
const parentChevrons: Gen = actions(() => {
  const parents = aimed().map((c) => c.parentRowId);
  const out: ActionTemplate[] = [];
  for (const c of t().controls || []) {
    if (!isChevron(c) || !c.rowId || parents.indexOf(c.rowId) < 0) continue;
    out.push(clickOf("div", null, c.testId, c.x, c.y), toggleRowWithoutBlur(c.path, c.rowId));
  }
  return out;
});

/** Host collapse and expand of those parent rows. */
const parentToggles: Gen = actions(() => {
  if (!live()) return [];
  const statuses = aimed().map((c) => c.status);
  const out: ActionTemplate[] = [];
  for (const s of ["initialLoading", "initialError", "refreshError"]) {
    if (statuses.indexOf(s) < 0) continue;
    out.push(toggleParent(s, "collapse"), toggleParent(s, "expand"));
  }
  return out;
});

/** Real clicks on Retry. */
const retries: Gen = actions(() =>
  (t().controls || []).filter((c) => c.testId === "retry").map((c) => clickOf("div", null, c.testId, c.x, c.y)),
);

/** Refetch of a failed or refreshing child level, and of the parent level of any aimed one (REST). */
const refetches: Gen = actions(() => {
  if (q().source !== "rest") return [];
  const out: ActionTemplate[] = [];
  for (const c of aimed()) {
    if (c.status !== "initialLoading") out.push(refetchLevel(c.path));
    out.push(refetchLevel(c.parentPath));
  }
  return out;
});

/** Host removals, and the expand of a row being removed. */
const removals: Gen = actions(() => {
  if (!live()) return [];
  const out: ActionTemplate[] = [hostRemoveRowAction("open-parent"), hostRemoveRowAction("cursor-parent"), hostRemoveRowAction("child")];
  if (lazyTreeNow().removing > 0) out.push(expandRemoving(), expandRemoving(), expandRemoving());
  return out;
});

/** While a child level loads: a root filter, a sort, a page turn. */
const whileLoading: Gen = weighted([
  [3, filter],
  [2, headerClicks],
  [2, actions(() =>
    (t().fixture || [])
      .filter((f) => f.testId === "fixture-page-prev" || f.testId === "fixture-page-next")
      .map((f) => clickOf("button", null, f.testId, f.x, f.y)),
  )],
]).when(() => aimed().some((c) => c.status === "initialLoading" || c.status === "refreshing"));

/** The root level has a filter set (the peek-inside window's root level; false without it). */
function rootFiltered(): boolean {
  const d = debug.current as unknown as { levels?: Array<{ parent: unknown; filter: unknown }> } | null;
  const levels = d && d.levels ? d.levels : [];
  for (const l of levels) if (!l.parent) return l.filter !== null && l.filter !== undefined;
  return false;
}

/** `filter("")` while the root level is filtered, so no filter term outlives the moment it was aimed at. */
export const lazyClearRootFilter: Gen = actions(() => (rootFiltered() ? [setFilter("")] : []));

/** In-memory replacements, only where the page offers them. */
const replacements: Gen = memoryReplace.when(() => q().replace === "1");

/** Every disruptor, weighted among themselves; the spec weights the whole by `lazyMomentOpen`. */
export const lazyTreeDisruptors: Gen = weighted([
  [30, parentChevrons],
  [20, parentToggles],
  [40, retries],
  [20, refetches],
  [10, serverRefetch],
  [30, removals],
  [10, serverDeleteOpenParent],
  [20, whileLoading],
  [30, replacements],
]);
