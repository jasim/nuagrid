// Memory leak rules: the grid must give back what it takes.
//
// - Coming back to the same app state (same rows and values, same things
//   open and selected) leaves no more page elements than the first time.
// - Coarse nets: Chrome's own counts of DOM nodes, event listeners and
//   layout objects stay under a ceiling, and the listener count does not
//   keep growing.
// - No orphans: no editor overlay without an edited cell, no popup list
//   after its owner closed, at most one tooltip, no nested table under a
//   collapsed row.
// - Removing the grid from the page returns the element count to the same
//   floor every time and releases every data connection.
// - While mounted, the data sources and subscriptions the grid holds come
//   back to the same numbers whenever the same levels are registered, and
//   a step that registers no level creates and releases no source.
//
// Runs in Bombadil's engine (plain ES2021, no DOM). DOM rules read the
// `leaks` reader (extract/leaks.ts). Rules on data connections read the
// `debug` reader and pass when the peek-inside window is absent. Every
// count is a balance ("created minus disposed"), never an absolute, so the
// rules also hold under React StrictMode's double mount.
//
// Chrome's metrics count objects that are detached but not yet garbage
// collected, so they swing by thousands with no leak; that is why they are
// only ceilings and the precise check uses the in-page element count. The
// tolerances below were measured on the test page; each says what it was
// measured on.
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { epoch } from "../extract/core.ts";
import { debug } from "../extract/debug.ts";
import { leaks, type LeaksCell } from "../extract/leaks.ts";
import { serverAnswerBoundMs } from "./interaction.ts";

// ---------------------------------------------------------------------------
// Tolerances (measured on the test page)

const TOLERANCE = {
  /** In-page attached element count (popups and tooltips left out) on a revisit of a state key. */
  elements: 0,
  /**
   * Ceilings: `dom_nodes`, `js_event_listeners` and `layout_objects` at
   * most this many times the largest in-page element count so far. They
   * count detached, not yet collected objects, so they are not compared per
   * state key (measured spread per key: thousands, the size of the whole grid).
   * Measured maxima on `nested` were 4.3, 5.3 and 6.0; on the all.ts gate
   * URLs (flat rows=2000 in a 300 px box, row-click activation, ledger
   * rollups) and tree-mixed, garbage peaks reached 12.6 (domNodes) and 12.8
   * (layout) before a collection, falling back to 1.2-1.5 after (gate 1,
   * 2026-12-02). 16 leaves margin for collection delay and still fails
   * within minutes when a detached tree is retained per action.
   */
  ceilingFactor: 16,
  /**
   * The ceilings' factor on `shape=grouped` only. A regroup or a group
   * collapse rebuilds the whole level, and on 2026-11-30 26 s of actions
   * reached 14.3 (domNodes) and 14.6 (layout) before a collection. A forced
   * collection (Playwright, outside Bombadil) after 30 regroup, collapse-all
   * and expand-all cycles, and after 6 remounts, returned nodes, listeners
   * and elements to their load values (1.2 nodes per element): garbage, not
   * retention. Bombadil cannot force a collection (no Chrome flags such as
   * `--expose-gc`), so this page gets a wider margin; every other shape keeps
   * 10.
   */
  groupedCeilingFactor: 20,
  /**
   * Floor under the ceilings and the growth limit: a page with almost no
   * grid has a fixed overhead (React's root listeners, the test page's
   * controls). On `shape=empty` the first state had 485 listeners and 48
   * elements, so 10 x 48 failed at load; `shape=single` grew 810 listeners
   * in 10 s with 93 elements, and reached 1,079 listeners with a select
   * list open.
   */
  ceilingFloor: 2000,
  /**
   * Listener growth within 10 s at most this many times the largest element
   * count so far. Measured maxima: 1.7 on `nested`, 1.3 on
   * `tree-wide&rows=2000` (a remount), 5.1 on `nested&source=rest&latency=300`
   * (re-rendered rows leave detached listeners until a collection; the
   * minimum returns to the unmounted floor, so no growth over time). That
   * spread is why Bombadil's fixed-limit `noResourceLeak` is not used. A
   * deliberate leak of 200 listeners per action reached 8.8 within a
   * minute.
   */
  listenerGrowthFactor: 8,
  /**
   * Listener growth factor on `shape=grouped` only: regroups rebuild the
   * whole level, as for `groupedCeilingFactor` (the same garbage, listeners
   * this time). Other shapes keep 8.
   */
  groupedListenerGrowthFactor: 16,
  /** Popups and extra tooltips gone this long after their owner closed. */
  popupMillis: 2000,
  /** Slack over the wait for source disposal (the server's answer bound) and balances (the fixture latency). */
  settleMillis: 2000,
};

// ---------------------------------------------------------------------------
// Readers

function cell(): LeaksCell | null {
  const c = leaks.current as unknown as LeaksCell | null;
  return c && c.ok ? c : null;
}

type Level = { path: string; status: string; ids?: string };
type Debug = { runtime: string | null; levels: Level[]; counters: Record<string, number> | null };

/** The debug cell, or null when the bridge is absent or its counters are missing. */
function bridge(): Debug | null {
  const d = debug.current as unknown as Debug | null;
  return d && d.counters ? d : null;
}

function n(c: Record<string, number>, name: string): number {
  return typeof c[name] === "number" ? c[name] : 0;
}

function sourcesLive(c: Record<string, number>): number {
  return n(c, "rootSourceCalls") + n(c, "resolveChildCalls") - n(c, "sourceDisposeCalls");
}

function settleBound(): number {
  const c = cell();
  return (c ? c.latency : 0) + TOLERANCE.settleMillis;
}

/**
 * Whenever `bad()` holds, it stops holding within the fixture latency plus
 * `settleMillis` (the bound is read when `bad()` first holds).
 */
function settlesAfterLatency(bad: () => boolean): Formula {
  return always(() => {
    if (!bad()) return true;
    return eventually(() => !bad()).within(settleBound(), "milliseconds");
  });
}

// ---------------------------------------------------------------------------
// Return to baseline

/**
 * @rule Coming back to the same app state leaves no more elements on the
 *   page than the first time.
 * @why Elements that pile up as you work are a memory leak, and the grid gets
 *   slower the longer it is open.
 *
 * A revisited state key has no more attached elements than its first
 * visit. The key is the app's state (extract/leaks.ts `stateKey`: rows and
 * their values, expansion, sort, filter, load status, range, selected rows,
 * open editor and its text, writes in flight, open menus, mount state),
 * never a count of elements, so a leaked element of any kind counts.
 * Popups and tooltips are left out of the count while they fade; the popup
 * and tooltip rules below check them. Without the peek-inside window there
 * is no key and the rule passes. `js_event_listeners` and `layout_objects`
 * are not compared per key: they include detached objects until a
 * collection.
 */
export const leaksElementsReturnToBaseline = always(() => {
  const c = cell();
  return !c || !c.key || c.current.elements <= c.first.elements + TOLERANCE.elements;
});

// ---------------------------------------------------------------------------
// Coarse nets

function underCeiling(metric: "domNodes" | "listeners" | "layout"): () => boolean {
  return () => {
    const c = cell();
    if (!c || c.current[metric] < 0 || c.maxElements <= 0) return true;
    const factor = c.grouped ? TOLERANCE.groupedCeilingFactor : TOLERANCE.ceilingFactor;
    return c.current[metric] <= Math.max(TOLERANCE.ceilingFloor, factor * c.maxElements);
  };
}

/**
 * @rule The number of DOM nodes stays under a fixed multiple of what the page
 *   shows.
 * @why A coarse net for leaks the finer rules miss.
 *
 * `dom_nodes` (attached plus detached-not-collected) stays under K times the largest attached count.
 */
export const leaksDomNodesCeiling = always(underCeiling("domNodes"));

/**
 * @rule The number of event listeners stays under a fixed multiple of what
 *   the page shows.
 * @why A coarse net for leaked listeners.
 *
 * `js_event_listeners` stays under K times the largest attached count.
 */
export const leaksListenersCeiling = always(underCeiling("listeners"));

/**
 * @rule The number of layout objects stays under a fixed multiple of what the
 *   page shows.
 * @why A coarse net for leaked layout work.
 *
 * `layout_objects` stays under K times the largest attached count.
 */
export const leaksLayoutCeiling = always(underCeiling("layout"));

/**
 * @rule Event listeners never grow by more than a multiple of the page's size
 *   within ten seconds.
 * @why Listeners that keep accumulating are a leak even when each step adds
 *   only a few.
 *
 * `js_event_listeners` grows by at most K times the largest element count
 * within any 10 s window: `noResourceLeak`'s sliding window with a limit
 * that scales with the page. `noResourceLeak` itself is not used: its
 * limit is a constant, and the largest legitimate step (a remount) is about
 * 1,000 on `nested` and 25,000 on `tree-wide&rows=2000`.
 */
export const leaksListenerGrowth = always(() => {
  const c = cell();
  if (!c || c.listenerGrowth < 0 || c.maxElements <= 0) return true;
  const factor = c.grouped ? TOLERANCE.groupedListenerGrowthFactor : TOLERANCE.listenerGrowthFactor;
  return c.listenerGrowth <= Math.max(TOLERANCE.ceilingFloor, factor * c.maxElements);
});

// Not a property: "the change in js_event_listeners equals the change in
// the grid's own count (3 per cell-grid level, 2 per open editor)". The
// measurement found about 0.6 native listeners per attached element at
// load (417 for 731 elements on `nested`), so something attaches
// listeners per cell, and removed ones stay counted until a collection.

// ---------------------------------------------------------------------------
// No orphans

/**
 * @rule An editor overlay exists only where a cell is being edited, and there
 *   is at most one.
 * @why A leftover editor overlay can cover cells and catch clicks.
 *
 * An editor overlay exists only in a root with exactly one editing cell, and at most one in the document.
 */
export const leaksNoOrphanEditorOverlay = always(() => {
  const c = cell();
  return !c || c.orphanOverlays.length === 0;
});

/**
 * @rule No menu or list stays open two seconds after the control that opened
 *   it has closed.
 * @why An orphaned popup floats over the page and catches clicks.
 *
 * Popups (menus and lists outside every grid root, header popovers) are at
 * most the open popup owners (`aria-expanded="true"` with `aria-haspopup`
 * or `aria-controls`) within two seconds; with no owner open, that is zero.
 */
export const leaksPopupsClose = always(() => {
  const c = cell();
  if (!c || c.popups <= c.popupOwners) return true;
  return eventually(() => {
    const d = cell();
    return !d || d.popups <= d.popupOwners;
  }).within(TOLERANCE.popupMillis, "milliseconds");
});

/**
 * @rule Tooltips do not pile up: at most one stays two seconds later.
 * @why A tooltip left behind floats over the page; one per hover would grow
 *   without bound.
 *
 * More than one `role="tooltip"` element settles to at most one within two
 * seconds. One may stay: a tooltip shows while the pointer rests on its
 * trigger, and keys do not move the pointer.
 */
export const leaksTooltipsClose = always(() => {
  const c = cell();
  if (!c || c.tooltips <= 1) return true;
  return eventually(() => {
    const d = cell();
    return !d || d.tooltips <= 1;
  }).within(TOLERANCE.popupMillis, "milliseconds");
});

/**
 * @rule A collapsed row has no nested table mounted after it.
 * @why Hidden nested tables that stay mounted keep costing memory and
 *   updates.
 *
 * A row whose expand cell is not `data-expanded="true"` has no child-level wrapper after it.
 */
export const leaksCollapsedRowHasNoChildLevel = always(() => {
  const c = cell();
  return !c || c.orphanChildLevels.length === 0;
});

// `leaksLoadedChildLevelMounted` (a loaded child level has a root) was
// dropped: `childLevelsOnScreen` (properties/tree.ts) checks the same.

// ---------------------------------------------------------------------------
// Unmount

/**
 * @rule Every time the grid is unmounted, the page is back to the same number
 *   of elements.
 * @why Unmounting must clean up everything the grid added.
 *
 * Every unmounted state has the first unmounted state's element count.
 * Listeners are not compared: removed listeners on detached nodes stay in
 * `js_event_listeners` until a collection (measured: 1333, then 902, at two
 * unmounts with 15 elements each).
 */
export const leaksUnmountReturnsToBaseline = always(() => {
  const c = cell();
  if (!c || c.mounted || !c.firstUnmounted) return true;
  return c.current.elements === c.firstUnmounted.elements;
});

function released(d: Debug): boolean {
  const k = d.counters as Record<string, number>;
  return sourcesLive(k) === 0
    && n(k, "dataSourceDisposeCalls") === n(k, "rootSourceCalls")
    && n(k, "sourceSubscribeCalls") === n(k, "sourceUnsubscribeCalls")
    && n(k, "reconcileSubscribeCalls") === n(k, "reconcileUnsubscribeCalls");
}

/**
 * @rule After the grid unmounts, every data source it used is released and
 *   every subscription is closed.
 * @why A source still subscribed after unmount keeps fetching and holding
 *   memory for a grid nobody sees.
 *
 * After an unmount, within the server's answer bound plus two seconds
 * (`serverAnswerBoundMs`, properties/interaction.ts, from the latency and
 * the server's `worstAnswerDelay()`), or until a remount: every level
 * source disposed, `GridDataSource.dispose` once per runtime, source and
 * reconcile subscriptions balanced. A runtime unmounted with an operation
 * in flight (a refetch, sort, filter, removal or draft commit) releases its
 * sources only once that operation settles (runtime README "Disposal"),
 * and the operation waits on the server.
 */
export const leaksUnmountReleasesSources = always(() => {
  const c = cell();
  if (!c || !unmountedUnreleased()) return true;
  return eventually(() => !unmountedUnreleased())
    .within(serverAnswerBoundMs(c.latency, c.worstAnswerDelay) + TOLERANCE.settleMillis, "milliseconds");
});

function unmountedUnreleased(): boolean {
  const c = cell();
  const d = bridge();
  return !!c && !c.mounted && !!d && !released(d);
}

// ---------------------------------------------------------------------------
// Runtime balances (peek-inside window only)

/** Live sources, source subscriptions and reconcile subscriptions differ from the first settled visit of this set of levels. */
function balanceDiffers(field: "sources" | "subscriptions" | "reconciles"): () => boolean {
  return () => {
    const c = cell();
    if (!c || !c.balance || !c.balanceFirst) return false;
    return c.balance[field] !== c.balanceFirst[field];
  };
}

/**
 * @rule While the grid is mounted, it holds the same number of data sources
 *   every time the same nested tables are registered.
 * @why Sources must not accumulate as rows are expanded and collapsed.
 *
 * A balance, not a model of how many sources a level needs: within one
 * runtime, live sources (created minus disposed) with a given set of
 * registered level paths equal their value at the first settled state with
 * that set (settles within latency plus two seconds). An earlier runtime
 * disposed with an operation in flight may release its sources late,
 * during this runtime's life; that release starts a new comparison
 * (extract/leaks.ts `balanceKey` counts the runtimes not yet released), so
 * only a change inside this runtime fails.
 */
export const leaksSourceBalance = settlesAfterLatency(balanceDiffers("sources"));

/**
 * @rule While the grid is mounted, it holds the same number of data
 *   subscriptions every time the same nested tables are registered.
 * @why Subscriptions that pile up mean duplicate fetches and updates.
 *
 * As `leaksSourceBalance`, for live source subscriptions (subscribe minus
 * unsubscribe, counted by the fixture's wrapper) and live reconcile
 * subscriptions, each on its own.
 */
export const leaksSubscriptionBalance = settlesAfterLatency(() =>
  balanceDiffers("subscriptions")() || balanceDiffers("reconciles")());

/**
 * @rule A step that registers no new nested table and drops none creates no
 *   data source and releases none.
 * @why Re-creating sources when nothing changed (for instance on collapse
 *   and re-expand) refetches data and leaks the old ones.
 *
 * Within one runtime, from a state where every earlier runtime's data
 * source is disposed, step by step: when the set of registered level paths
 * is the same before and after, `resolveChildCalls` and
 * `sourceDisposeCalls` do not change. While a level is loading or
 * refreshing, or when a level's rows changed in the step (a row expanded as
 * its delete answer lands), a row expanded in this step can leave in the
 * same step (its level created and released between two captures), so then
 * the two may rise together by the same amount.
 */
export const leaksRegistrationsMatchCounters = always(() => {
  const before = bridge();
  const e = epoch.current;
  if (!before || before.runtime !== "live") return true;
  const kb = before.counters as Record<string, number>;
  // An earlier runtime still releasing (its GridDataSource not yet
  // disposed) can dispose its sources in any later step.
  if (n(kb, "dataSourceDisposeCalls") < n(kb, "rootSourceCalls") - 1) return true;
  const pathsBefore = before.levels.map((l) => l.path).sort().join(",");
  return next(() => {
    const after = bridge();
    if (!after || after.runtime !== "live" || epoch.current !== e) return true;
    const ka = after.counters as Record<string, number>;
    if (n(ka, "rootSourceCalls") !== n(kb, "rootSourceCalls")) return true;
    if (after.levels.map((l) => l.path).sort().join(",") !== pathsBefore) return true;
    const created = n(ka, "resolveChildCalls") - n(kb, "resolveChildCalls");
    const disposed = n(ka, "sourceDisposeCalls") - n(kb, "sourceDisposeCalls");
    if (created === 0 && disposed === 0) return true;
    const busy = before.levels.some((l) => l.status !== "ready" && l.status !== "refreshError" && l.status !== "initialError");
    const rowsLeft = before.levels.some((l) => {
      const la = after.levels.find((x) => x.path === l.path);
      return !!la && la.ids !== l.ids;
    });
    return (busy || rowsLeft) && created === disposed;
  });
});

// Not a property: "no live runtime subscriptions" after unmount (dispose
// clears every list, so it is always true). Component subscriptions are not
// observable without a private hook in the grid, which tests do not add.
