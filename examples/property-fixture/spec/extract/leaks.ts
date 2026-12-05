// Reader for the memory-leak rules (spec/properties/leaks.ts): one cell,
// `leaks`.
//
// The idea: describe the app's state as a "state key": mount state, and per
// level its rows (ids, values, expansion), sort, filter, load status, cell
// range, selected rows, open editor and the text in it, open menu. Coming
// back to a state with the same key must not leave more elements than the
// first visit did. The key reads the app's own model through the
// peek-inside window (`window.__nuagridDebug`), plus the few things only
// the DOM shows (an editor's text, a write in flight, an open menu); it
// never counts elements, so a leak of any element, overlay or list
// included, shows up as more elements under the same key. Without the
// window there is no key (`key` is empty) and the rule passes.
//
// Transient layers (popups, tooltips) are counted apart: they are left out
// of the element count while they fade (a closed popup stays for its exit
// transition), and the popup rules check they go away.
//
// Also per state: Bombadil's resource metrics, the in-page element count,
// the first-seen values per key (kept on `window`), the first unmounted
// state's values, the data-source balances per runtime and set of levels
// (keyed also by the runtimes not yet released), and the
// DOM-only orphan checks, as short offender lists, and the REST server's
// own answer bound (`worstAnswerDelay`), for the unmount release rule.
//
// Rules (as in extract/core.ts): never throws, returns a "not ready" value,
// page-side state is idempotent. A Reload empties the maps (new window),
// which loses baselines but cannot raise a false alarm.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, levelRoots, mountToggleState, ownedBy, pathOf, rootOf, rowsOfLevel } from "../lib/dom.ts";

const LEAKS_KEY = "__nuagridLeaks";
const MAX_LIST = 10;
const MAX_KEY = "__nuagridLeaksMaxElements";
/** The sliding window for `listenerGrowth`. */
const GROWTH_WINDOW_MS = 10000;

/** The metrics compared per shape key. */
export type LeakMetrics = {
  /** `document.querySelectorAll("*").length`: attached elements, exact. */
  elements: number;
  /** Bombadil's `state.resources`, -1 when missing. */
  listeners: number;
  layout: number;
  domNodes: number;
  heap: number;
  /** `resources.timestamp`, -1 when missing. */
  ts: number;
};

export type LeaksCell = {
  ok: boolean;
  /** Short hash of the state key, "" without the peek-inside window; equal keys must have equal counts. */
  key: string;
  /** Human-readable part of the key, for messages. */
  summary: string;
  /** How many states have had this key in this document, this one included. */
  visits: number;
  current: LeakMetrics;
  /** Metrics at the first state with this key in this document. */
  first: LeakMetrics;
  /**
   * Largest `elements` seen so far in this tab, kept in `sessionStorage`:
   * after a Reload the old document's nodes and listeners stay in the
   * metrics until a collection, so a per-document maximum would be too low.
   */
  maxElements: number;
  /** The page is `shape=grouped`, whose regroups leave more garbage per action (properties/leaks.ts). */
  grouped: boolean;
  mounted: boolean;
  /** Metrics at the first unmounted state of this document, or null. */
  firstUnmounted: LeakMetrics | null;
  /**
   * `js_event_listeners` now minus its minimum over the states of the last
   * `GROWTH_WINDOW_MS` (noResourceLeak's sliding window, computed here so
   * the limit can scale with the page; -1 without the metric).
   */
  listenerGrowth: number;
  /** Fixture latency from the URL, in ms (for `eventually` bounds). */
  latency: number;
  /** The REST server's own answer bound (`worstAnswerDelay()`, src/sources/rest.ts): 0 without the REST source, null when a call can hang for ever. */
  worstAnswerDelay: number | null;
  /** Mounted level roots. */
  roots: number;
  /** Menus and lists outside every grid root, plus header popovers. */
  popups: number;
  /**
   * Open popup owners: elements with `aria-expanded="true"` that declare a
   * popup (`aria-haspopup`) or control one (`aria-controls`), such as a
   * select or lookup editor's trigger and a header menu button.
   */
  popupOwners: number;
  /** `role="tooltip"` elements. */
  tooltips: number;
  /** A popup or a popup owner is open (the scratch leaks spec's optional mount gate, bug 05, fixed). */
  selectOpen: boolean;
  overlays: number;
  /** Editor overlays in a root without exactly one editing cell. */
  orphanOverlays: string[];
  /** Child-level wrappers after a row whose expand cell is not `data-expanded="true"`. */
  orphanChildLevels: string[];
  /**
   * Data-source balances (live sources, source subscriptions, reconcile
   * subscriptions) now, and at the first settled state of this runtime
   * with the same set of levels and the same earlier runtimes still
   * unreleased; null without the window, while unmounted, or before such a
   * state. `balanceKey` is `<root sources>:<runtimes unreleased>:<paths>`,
   * for messages.
   */
  balanceKey: string;
  balance: Balance | null;
  balanceFirst: Balance | null;
};

export type Balance = { sources: number; subscriptions: number; reconciles: number };

type PageLeaks = {
  baselines: Map<string, { m: LeakMetrics; visits: number }>;
  balances: Map<string, Balance>;
  maxElements: number;
  firstUnmounted: LeakMetrics | null;
  /** (timestamp in ms, listeners) of recent states, oldest first. */
  recent: Array<[number, number]>;
};

function pageLeaks(window: Window): PageLeaks {
  const w = window as unknown as Record<string, PageLeaks | undefined>;
  let s = w[LEAKS_KEY];
  if (!s) {
    let max = 0;
    try {
      max = Number(window.sessionStorage.getItem(MAX_KEY)) || 0;
    } catch {
      // no storage: per-document maximum
    }
    s = { baselines: new Map(), balances: new Map(), maxElements: max, firstUnmounted: null, recent: [] };
    w[LEAKS_KEY] = s;
  }
  return s;
}

function raiseMax(window: Window, s: PageLeaks, elements: number): void {
  if (elements <= s.maxElements) return;
  s.maxElements = elements;
  try {
    window.sessionStorage.setItem(MAX_KEY, String(elements));
  } catch {
    // no storage: per-document maximum
  }
}

/** FNV-1a, 32 bit, as 8 hex digits. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ("0000000" + h.toString(16)).slice(-8);
}

function metricsOf(state: State, elements: number): LeakMetrics {
  const r = (state as unknown as { resources?: Record<string, number> }).resources;
  const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : -1);
  return {
    elements,
    listeners: num(r && r.js_event_listeners),
    layout: num(r && r.layout_objects),
    domNodes: num(r && r.dom_nodes),
    heap: num(r && r.js_heap_used),
    ts: num(r && r.timestamp),
  };
}

const EMPTY_METRICS: LeakMetrics = { elements: 0, listeners: -1, layout: -1, domNodes: -1, heap: -1, ts: -1 };

const NOT_READY: LeaksCell = {
  ok: false, key: "", summary: "", visits: 0, current: EMPTY_METRICS, first: EMPTY_METRICS,
  maxElements: 0, grouped: false, mounted: false, firstUnmounted: null, listenerGrowth: -1, latency: 0, worstAnswerDelay: 0, roots: 0,
  popups: 0, popupOwners: 0, tooltips: 0, selectOpen: false, overlays: 0,
  orphanOverlays: [], orphanChildLevels: [], balanceKey: "", balance: null, balanceFirst: null,
};

type Level = {
  path: string;
  status: string;
  sort: unknown;
  filter: unknown;
  rows: Array<{ id: string; expanded: boolean | null; raw: Record<string, unknown> }>;
  shown?: boolean;
};
type LevelInteraction = { cellSelection: unknown; editing: unknown; selectedRowIds: string[] };
type Bridge = {
  runtime(): string;
  levels(): Level[];
  interaction(): { perLevel: Record<string, LevelInteraction> };
  counters(): Record<string, number>;
  windowing?(): { rows: boolean; columns: boolean };
};

function bridgeOf(window: Window): Bridge | null {
  const b = (window as unknown as { __nuagridDebug?: Bridge }).__nuagridDebug;
  return b && typeof b.levels === "function" && typeof b.counters === "function" ? b : null;
}

function n(c: Record<string, number>, name: string): number {
  return typeof c[name] === "number" ? c[name] : 0;
}

const SETTLED = ["ready", "refreshError", "initialError"];

/** Transient layers: popups portalled outside the grid, header popovers, tooltips. */
const POPUPS = '[role="listbox"],[role="menu"],[data-grid-part="cell-popover"]';
const TRANSIENT = POPUPS + ',[role="tooltip"]';

function isPopup(el: Element): boolean {
  if (el.matches('[data-grid-part="cell-popover"]')) return true;
  return !el.closest(SEL.root);
}

/**
 * The app's state, from the bridge's model, per level: path, load status,
 * whether shown, sort, filter, row ids in order with their raw values and
 * expansion, cell range, editing cell, selected rows. Plus what only the
 * DOM shows: the text in an open editor, cells whose write is in flight or
 * refused, and open header menus. No element counts.
 */
function stateKey(document: Document, bridge: Bridge, mounted: boolean): string {
  const parts: string[] = ["m" + (mounted ? 1 : 0)];
  if (!mounted || bridge.runtime() !== "live") return parts.join("|");
  const inter = bridge.interaction().perLevel || {};
  const levels = bridge.levels().slice().sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  for (const l of levels) {
    const i = inter[l.path];
    const rows = l.rows.map((r) => r.id + (r.expanded ? "+" : "") + "=" + JSON.stringify(r.raw)).join("\n");
    parts.push([
      l.path, l.status, l.shown === undefined ? "" : String(l.shown), JSON.stringify(l.sort), JSON.stringify(l.filter),
      hash(rows), i ? JSON.stringify([i.cellSelection, i.editing, i.selectedRowIds]) : "",
    ].join(":"));
  }
  parts.push("ed:" + Array.from(document.querySelectorAll(SEL.editorInput))
    .map((e) => (e as HTMLInputElement).value ?? e.textContent ?? "").join(","));
  parts.push("wr:" + Array.from(document.querySelectorAll("[data-cell-write]"))
    .map((c) => (c.closest(SEL.row)?.getAttribute("data-row-id") ?? "") + "#" + (c.getAttribute("data-col-id") ?? "") + "=" + c.getAttribute("data-cell-write"))
    .sort().join(","));
  parts.push("menu:" + Array.from(document.querySelectorAll('[data-grid-part="header-menu-button"][aria-expanded="true"]'))
    .map((b) => (rootOf(b) ? pathOf(rootOf(b) as Element) : "") + "#" + (b.closest(SEL.headerCell)?.getAttribute("data-col-id") ?? "")).join(","));
  // Under a declared window the mounted slice is part of the screen: the
  // same app state at another scroll position mounts other rows and columns,
  // so it is another screen (README, "Windowed rules"). The slice is the
  // mounted row ids and header column ids only. It does not count the cells
  // in each row: a cell element that leaked or was drawn twice would change
  // such a key, move the state to a key never compared with a baseline, and
  // hide the leak. Without a window nothing is added and the key is as
  // before.
  const w = bridge.windowing ? bridge.windowing() : null;
  if (w && (w.rows || w.columns)) {
    const slice = levelRoots(document).map((root) => {
      const rows = rowsOfLevel(root);
      const ids = rows.map((r) => r.getAttribute("data-row-id") ?? "").join(",");
      const header = ownedBy(root, SEL.headerCell).map((h) => h.getAttribute("data-col-id") ?? "").join(",");
      return pathOf(root) + "=" + hash(ids + "/" + header);
    });
    parts.push("win:" + slice.join(","));
  }
  return parts.join("|");
}

export const leaks = extract((state: State): JSON => {
  try {
    const { document, window } = state;
    if (!document.body) return NOT_READY as unknown as JSON;
    const s = pageLeaks(window);
    const params = new URLSearchParams(window.location.search);
    const latency = Math.max(0, Number(params.get("latency")) || 0);
    const server = (window as unknown as { __nuagridFixtureServer?: { worstAnswerDelay?(): number | null } }).__nuagridFixtureServer;
    const worstAnswerDelay = server && server.worstAnswerDelay ? server.worstAnswerDelay() : 0;

    const roots = levelRoots(document);
    const mounted = mountToggleState(document) ?? roots.length > 0;
    const bridge = bridgeOf(window);

    // --- Orphans (DOM only) ----------------------------------------------
    // Under a declared column window the cell that shows a row's expansion
    // may not be mounted; the row's expansion then comes from the bridge.
    const declared = bridge && bridge.windowing ? bridge.windowing() : null;
    let expandedInBridge: Set<string> | null = null;
    if (bridge && declared && declared.columns) {
      expandedInBridge = new Set();
      for (const l of bridge.levels()) for (const r of l.rows) if (r.expanded) expandedInBridge.add(r.id);
    }
    const orphanOverlays: string[] = [];
    const orphanChildLevels: string[] = [];
    for (const root of roots) {
      const path = pathOf(root);
      for (const row of rowsOfLevel(root)) {
        const id = row.getAttribute("data-row-id") || "";
        const x = row.querySelector('[data-expanded="true"]');
        const expanded = (!!x && x.closest(SEL.row) === row) || (!!expandedInBridge && expandedInBridge.has(id));
        // Collapsed row has no child level DOM: the wrappers are following
        // siblings of the row element, up to the next row.
        for (let sib = row.nextElementSibling; sib && !sib.matches(SEL.row); sib = sib.nextElementSibling) {
          if (sib.matches(SEL.childLevel) && !expanded && orphanChildLevels.length < MAX_LIST) orphanChildLevels.push(id);
        }
      }
      const editing = ownedBy(root, '[data-grid-part="cell"][data-cell-status="editing"]');
      if (editing.length !== 1) {
        for (const _o of ownedBy(root, SEL.editorOverlay)) {
          if (orphanOverlays.length < MAX_LIST) orphanOverlays.push(path + " (" + editing.length + " editing cells)");
        }
      }
    }
    const overlays = document.querySelectorAll(SEL.editorOverlay).length;
    if (overlays > 1) orphanOverlays.push("document has " + overlays + " overlays");

    // --- Transient layers ---------------------------------------------------
    let popups = 0;
    for (const el of Array.from(document.querySelectorAll(POPUPS))) if (isPopup(el)) popups += 1;
    const tooltips = document.querySelectorAll('[role="tooltip"]').length;
    const popupOwners = Array.from(document.querySelectorAll('[aria-expanded="true"]'))
      .filter((el) => el.hasAttribute("aria-haspopup") || el.hasAttribute("aria-controls")).length;
    let transientElements = 0;
    for (const el of Array.from(document.querySelectorAll(TRANSIENT))) {
      if (el.parentElement && el.parentElement.closest(TRANSIENT)) continue;
      if (!el.matches('[role="tooltip"]') && !isPopup(el)) continue;
      transientElements += 1 + el.querySelectorAll("*").length;
    }

    // --- State key and element baseline -------------------------------------
    const elements = document.querySelectorAll("*").length;
    const current = metricsOf(state, elements);
    const key = bridge ? hash(stateKey(document, bridge, mounted)) : "";
    let entry = { m: current, visits: 1 };
    if (key) {
      const compared = metricsOf(state, elements - transientElements);
      const found = s.baselines.get(key);
      if (found) {
        found.visits += 1;
        entry = { m: found.m, visits: found.visits };
      } else {
        s.baselines.set(key, { m: compared, visits: 1 });
        entry = { m: compared, visits: 1 };
      }
      current.elements = compared.elements;
    }
    raiseMax(window, s, elements);
    if (!mounted && !s.firstUnmounted) s.firstUnmounted = current;
    let listenerGrowth = -1;
    if (current.listeners >= 0) {
      // `resources.timestamp` is in seconds (measured); fall back to the page clock.
      const nowMs = current.ts >= 0 ? current.ts * 1000 : Date.now();
      s.recent.push([nowMs, current.listeners]);
      while (s.recent.length > 0 && s.recent[0][0] < nowMs - GROWTH_WINDOW_MS) s.recent.shift();
      let min = current.listeners;
      for (const r of s.recent) if (r[1] < min) min = r[1];
      listenerGrowth = current.listeners - min;
    }

    // --- Data-source balances per set of levels -------------------------------
    let balanceKey = "";
    let balance: Balance | null = null;
    let balanceFirst: Balance | null = null;
    if (bridge && mounted && bridge.runtime() === "live") {
      const c = bridge.counters() || {};
      const levels = bridge.levels();
      // The key restarts on a remount (one runtime per root source) and
      // whenever an earlier runtime releases its sources: a runtime disposed
      // while an operation was in flight keeps them until it settles
      // (runtime README "Disposal"), possibly into the next runtime's life,
      // and releases them all in one step, `GridDataSource.dispose` last.
      // So the key holds the runtimes not yet released (root sources
      // created minus data sources disposed, this one included): an old
      // runtime's late release starts a new key instead of changing the
      // balance under the current one, while a leak inside one runtime
      // keeps its key and changes the balance.
      // `unreleased` comes from the grid's own counters, so a runtime that never
      // disposes its source keeps the key stable instead of failing it. That
      // case is judged elsewhere, by `leaksUnmountReleasesSources` and the
      // `unmount-keeps-sources` mutant (scratch/lazy-tree-mutants.mjs); the
      // key only decides which balances are compared.
      const unreleased = n(c, "rootSourceCalls") - n(c, "dataSourceDisposeCalls");
      balanceKey = n(c, "rootSourceCalls") + ":" + unreleased + ":" + levels.map((l) => l.path).sort().join(",");
      balance = {
        sources: n(c, "rootSourceCalls") + n(c, "resolveChildCalls") - n(c, "sourceDisposeCalls"),
        subscriptions: n(c, "sourceSubscribeCalls") - n(c, "sourceUnsubscribeCalls"),
        reconciles: n(c, "reconcileSubscribeCalls") - n(c, "reconcileUnsubscribeCalls"),
      };
      const settled = levels.every((l) => SETTLED.indexOf(l.status) >= 0);
      if (!s.balances.has(balanceKey) && settled) s.balances.set(balanceKey, balance);
      balanceFirst = s.balances.get(balanceKey) ?? null;
    }

    const cell: LeaksCell = {
      ok: true,
      key,
      summary: [mounted ? "mounted" : "unmounted", roots.length + " roots", "overlays " + overlays, "popups " + popups,
        "tooltips " + tooltips].join(", "),
      visits: entry.visits,
      current,
      first: entry.m,
      maxElements: s.maxElements,
      grouped: params.get("shape") === "grouped",
      mounted,
      firstUnmounted: s.firstUnmounted,
      listenerGrowth,
      latency,
      worstAnswerDelay,
      roots: roots.length,
      popups,
      popupOwners,
      tooltips,
      selectOpen: popups > 0 || popupOwners > 0,
      overlays,
      orphanOverlays,
      orphanChildLevels,
      balanceKey,
      balance,
      balanceFirst,
    };
    return cell as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor leaks: " + String(e));
    } catch {
      // nothing left to do
    }
    return NOT_READY as unknown as JSON;
  }
});
