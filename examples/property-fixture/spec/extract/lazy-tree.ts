// Reader for the lazy child-level rules (properties/lazy-tree.ts) and the
// lazy-tree disruptors (lib/lazy-tree-actions.ts): one cell, `lazyTree`.
//
// It reads the grid's public API through the host handle
// (`window.__nuagridHost`: `registeredLevels()`, each level's
// `data.state()`, `trailingEdge`, `makeRowId`), the DOM's status bands and
// level roots, and, with `source=rest`, the fake server's ledger
// (`window.__nuagridFixtureServer`). It reports facts; the rules decide,
// except where a verdict needs an event's own moment or memory across
// states:
//
// - `children`: one entry per registered child level: its path, status,
//   parent path and parent row id, whether the parent row shows it
//   (`shown`), whether its parent level is registered and holds the parent
//   row among the top-level rows of its snapshot (the registry's membership),
//   and, on screen, its band kind (`loading`, `error` or empty), the band's
//   text, the level's error message and whether its root is in the DOM.
// - `late`: `levelStatusChanged` events for a path that was not registered
//   when the event was emitted, from a `runtime.on` listener installed once
//   per runtime (only there can the event be ordered against the release).
// - Retry. A capture-phase click listener on `window` (before the grid's
//   own handlers) notes each click on Retry of a level in an error status:
//   its path and the server tick. A timer queued by that listener runs once
//   the click's task and its microtasks are done, before any later action,
//   and takes the latest fetch of the level that arrived after the click as
//   the one the Retry started (none: the Retry started nothing). Only that
//   fetch, or a later one of the level, can close the retry, so a refetch,
//   filter, sort, page turn or parent toggle made after the click cannot
//   stand in for a Retry that started nothing. `retryFresh` lists the clicks
//   since the previous state; `retryOpen` those not yet closed: the Retry's
//   fetch or a later one of the level has been answered (any outcome), and
//   the level is `ready` or in an error status, or a newer fetch of it is in
//   flight. A retry of a level released meanwhile, on a server a remount
//   replaced, or with no grid mounted is dropped. REST only (the ledger).
// - `focusBad`: after a Retry click that held focus, the first `focusin`
//   into a level root went to a root other than the retried level's or, when
//   that level has no root in the DOM, the nearest ancestor level's that has
//   one (react/GridLevel.tsx, owner question 14a). Open until the next
//   pointer or key press or the next read.
// - `noBand`, `keep`: quiet-timed failures (`failureAge`), each on its own
//   clock: a status band in the DOM for an unregistered path; and (REST) a
//   child level that was registered under a row before the server refused
//   the row's grid delete, and is not registered again while the row is
//   held (among its level's rows) once more. A removal may be optimistic
//   (the row and its levels leave at once), so the levels are remembered
//   from the last read that had any (`lastKids`, refreshed after the
//   ledger is read), and the ledger's outcome, not the row staying held,
//   makes the case. A keep entry is dropped once every level is registered
//   again, when its row is not held (a row that left for another reason
//   loses its expansion), or when two fetches of the row's level were
//   answered between two reads (the row could have left and come back).
// - `cursorDepth` (child steps from the root to the cursor's level) and
//   `removing` (grid deletes in flight), for the generators.
// - `worstAnswerDelay`: the fake server's own answer bound
//   (`worstAnswerDelay()`, src/sources/rest.ts), 0 without the REST server,
//   null when a call can hang for ever; the Retry rule's bound reads it.
// - `evidence`: page-side counts for the reach rules: a Retry click on a
//   child level's error band, a Retry focus judged, a grid delete of a row
//   with child levels stored or refused.
//
// Page code here follows README "Spec structure and constraints". Never
// throws; failures go to the action log. State across reads lives in
// `window[LAZY_MEMORY]`; a reload clears it.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL } from "../lib/dom.ts";
import { readableRuntime } from "./debug.ts";
import { failureAge, newFailureClock, quietNow, type FailureClock } from "./quiet.ts";

/** The statuses of a level whose load or refresh failed (`LevelSourceState`): the error band's. */
export const ERROR_STATUSES: readonly string[] = ["initialError", "refreshError"];

const LAZY_MEMORY = "__nuagridLazyTree";
const CAP = 5;
const MAX_RECORDS = 50;

export type LazyChild = {
  path: string;
  status: string;
  parentPath: string;
  parentRowId: string;
  shown: boolean;
  parentRegistered: boolean;
  parentRowHeld: boolean;
  /** `loading`, `error`, or "" when the level has no band in the DOM. */
  band: string;
  bandText: string;
  message: string;
  hasRoot: boolean;
};

export type LazyTree = {
  children: LazyChild[];
  cursorDepth: number;
  removing: number;
  late: string[];
  retryFresh: number[];
  retryOpen: number[];
  focusBad: string[];
  noBand: { age: number; failing: string[] };
  keep: { age: number; failing: string[] };
  evidence: Record<string, number>;
  /** The server's `worstAnswerDelay()` in ms: 0 without the REST server, null when a call can hang for ever. */
  worstAnswerDelay: number | null;
};

/** An empty cell with lists of its own: a read fills them, so none is shared. */
function emptyLazyTree(): LazyTree {
  return {
    children: [], cursorDepth: 0, removing: 0, late: [], retryFresh: [], retryOpen: [], focusBad: [],
    noBand: { age: 0, failing: [] }, keep: { age: 0, failing: [] }, evidence: {}, worstAnswerDelay: 0,
  };
}

// ---------------------------------------------------------------------------
// Page side

/* eslint-disable @typescript-eslint/no-explicit-any */
type Edge = { parentPath: string; parentRowKey: unknown } | null;
type LevelLike = {
  path: string;
  data: { state(): { status: string; snapshot: { nodes: ReadonlyArray<any> }; error?: { message?: unknown } } };
  childLevels: { isExpanded(rowId: string): boolean } | null;
};
type RuntimeLike = {
  isDisposed(): boolean;
  registeredLevels(): readonly LevelLike[];
  level(path: string): LevelLike;
  on(event: string, listener: (e: { path: string; status: string }) => void): () => void;
};
type HostLike = {
  runtime(): RuntimeLike | null;
  trailingEdge(path: string): Edge;
  makeRowId(path: string, rowKey: unknown): string;
  cursorManagerFor(rt: RuntimeLike): { currentCellCursor(): { path: string } | null; currentRowCursor(): { path: string } | null };
};
type LedgerLite = { arrival: number; answer: number | null; origin: string; kind: string; levelKey: string; rowKey: string | null; outcome: string };
type ServerLike = {
  gen(): number;
  tick(): number;
  ledger(since: number): LedgerLite[];
  level(levelKey: string): { lastFetch: { arrival: number; answer: number | null } | null };
  levelKey(path: string): string;
  worstAnswerDelay(): number | null;
};

/**
 * A Retry click. `start`: the arrival tick of the fetch it started, null
 * while not yet looked up or when it started none (`checked` tells which).
 * `answered`: the latest arrival tick of an answered fetch of the level that
 * arrived after the click, -1 for none.
 */
type Retry = { seq: number; path: string; levelKey: string; gen: number; tick0: number; start: number | null; checked: boolean; answered: number };
/** A grid delete in flight: its row, and the child levels registered under the row (`Memory.lastKids`) at the read before the delete was seen. */
type Removal = { levelKey: string; rowKey: string; parentPath: string; kids: string[] };
/** A refused removal owing its row's child levels back while the row is held. */
type Keep = { childPaths: string[]; parentPath: string; parentLevelKey: string; rowKey: string };

type Memory = {
  runtimes: RuntimeLike[];
  late: string[];
  seq: number;
  retries: Retry[];
  fresh: number[];
  focusOpen: { path: string } | null;
  focusBad: string[];
  gen: number;
  tick: number;
  removals: Record<string, Removal>;
  /**
   * Per row ("parentPath\0rowKey"), the child levels registered under it at
   * the last read that had any; dropped at a read where the row is held
   * with none, kept while the row is not held.
   */
  lastKids: Record<string, string[]>;
  keep: Keep[];
  bandClock: FailureClock;
  keepClock: FailureClock;
  evidence: Record<string, number>;
};

function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function hostOf(window: Window): HostLike | null {
  return ((window as any).__nuagridHost as HostLike | undefined) ?? null;
}

function serverOf(window: Window): ServerLike | null {
  const s = (window as any).__nuagridFixtureServer as ServerLike | undefined;
  return s && typeof s.ledger === "function" ? s : null;
}

function isRegistered(rt: RuntimeLike, path: string): boolean {
  for (const l of rt.registeredLevels()) if (l.path === path) return true;
  return false;
}

/** The level root in the DOM for `path`, or null. */
function rootIn(document: Document, path: string): Element | null {
  for (const r of Array.from(document.querySelectorAll(SEL.root))) {
    if (r.getAttribute("data-grid-path") === path) return r;
  }
  return null;
}

/** `path`, else its nearest ancestor level, that has a root in the DOM; null when none does. */
function nearestMounted(document: Document, host: HostLike, path: string): string | null {
  let p: string | null = path;
  while (p !== null) {
    if (rootIn(document, p)) return p;
    const edge: Edge = host.trailingEdge(p);
    p = edge ? edge.parentPath : null;
  }
  return null;
}

function onRetryClick(window: Window, m: Memory, e: Event): void {
  try {
    const target = e.target as Element | null;
    if (!target || typeof target.closest !== "function") return;
    const button = target.closest(SEL.retry);
    const band = button ? button.closest(SEL.levelStatus) : null;
    if (!band) return;
    const path = band.getAttribute("data-grid-path") ?? "";
    const active = window.document.activeElement;
    if (active && band.contains(active)) m.focusOpen = { path };
    const host = hostOf(window);
    const rt = readableRuntime<RuntimeLike>(window).runtime;
    if (!host || !rt || !isRegistered(rt, path)) return;
    if (ERROR_STATUSES.indexOf(rt.level(path).data.state().status) < 0) return;
    if (host.trailingEdge(path) !== null) bump(m.evidence, "retryOnChildError");
    const server = serverOf(window);
    if (!server) return;
    m.seq += 1;
    const retry: Retry = { seq: m.seq, path, levelKey: server.levelKey(path), gen: server.gen(), tick0: server.tick(), start: null, checked: false, answered: -1 };
    m.retries.push(retry);
    // The grid's handler runs after this listener; its fetch reaches the
    // server in the click's task. Look it up once that task is done.
    window.setTimeout(() => {
      try {
        const last = server.level(retry.levelKey).lastFetch;
        retry.start = last && last.arrival > retry.tick0 ? last.arrival : null;
        retry.checked = true;
      } catch (err) {
        pageActionLog(window).errors.push("lazyTree retry start: " + String(err));
      }
    }, 0);
    m.fresh.push(m.seq);
    if (m.retries.length > MAX_RECORDS) m.retries.shift();
  } catch (err) {
    pageActionLog(window).errors.push("lazyTree retry click: " + String(err));
  }
}

function onFocusIn(window: Window, m: Memory, e: Event): void {
  try {
    const open = m.focusOpen;
    if (!open) return;
    const target = e.target as Element | null;
    const root = target && typeof target.closest === "function" ? target.closest(SEL.root) : null;
    if (!root) return;
    m.focusOpen = null;
    const host = hostOf(window);
    if (!host || !readableRuntime(window).runtime) return;
    const got = root.getAttribute("data-grid-path") ?? "";
    const expected = nearestMounted(window.document, host, open.path);
    if (expected === null) return;
    bump(m.evidence, "retryFocusJudged");
    if (got !== expected && m.focusBad.length < CAP) {
      m.focusBad.push("retry of " + open.path + " focused " + got + ", expected " + expected);
    }
  } catch (err) {
    pageActionLog(window).errors.push("lazyTree focusin: " + String(err));
  }
}

function memoryOf(window: Window): Memory {
  const w = window as any;
  let m = w[LAZY_MEMORY] as Memory | undefined;
  if (!m) {
    const made: Memory = {
      runtimes: [], late: [], seq: 0, retries: [], fresh: [], focusOpen: null, focusBad: [],
      gen: 0, tick: 0, removals: {}, lastKids: {}, keep: [], bandClock: newFailureClock(), keepClock: newFailureClock(), evidence: {},
    };
    w[LAZY_MEMORY] = made;
    window.addEventListener("click", (e) => onRetryClick(window, made, e), true);
    window.addEventListener("focusin", (e) => onFocusIn(window, made, e), true);
    const close = () => {
      made.focusOpen = null;
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", close, true);
    m = made;
  }
  return m;
}

/** Installs the status listener on a runtime not seen before (the registry is read at emit time). */
function listen(rt: RuntimeLike, m: Memory): void {
  for (const seen of m.runtimes) if (seen === rt) return;
  m.runtimes.push(rt);
  if (m.runtimes.length > 10) m.runtimes.shift();
  rt.on("levelStatusChanged", (e) => {
    try {
      if (rt.isDisposed() || isRegistered(rt, e.path)) return;
      if (m.late.length < CAP) m.late.push(e.path + " " + e.status);
    } catch {
      // A runtime shutting down as it emits: no claim.
    }
  });
}

function read(state: State): LazyTree {
  const { window, document } = state;
  const m = memoryOf(window);
  const out: LazyTree = {
    ...emptyLazyTree(),
    late: m.late.splice(0), focusBad: m.focusBad.splice(0), retryFresh: m.fresh.splice(0),
  };
  // The Retry focus verdict belongs to the click's own step.
  m.focusOpen = null;

  const host = hostOf(window);
  const rt = readableRuntime<RuntimeLike>(window).runtime;
  const server = serverOf(window);
  out.worstAnswerDelay = server ? server.worstAnswerDelay() : 0;
  const q = quietNow(window);
  if (!host || !rt) {
    // No grid: every retried level is gone, so no retry is owed a load.
    m.retries = [];
    out.noBand = { age: failureAge(m.bandClock, false, q.stamp, Date.now(), []), failing: [] };
    out.keep = { age: failureAge(m.keepClock, false, q.stamp, Date.now(), []), failing: [] };
    out.evidence = { ...m.evidence };
    return out;
  }
  listen(rt, m);

  const levels = rt.registeredLevels();
  const byPath: Record<string, LevelLike> = {};
  for (const l of levels) byPath[l.path] = l;
  // The registry's membership: the row keys of the snapshot's top-level nodes.
  const keyCache: Record<string, Record<string, true>> = {};
  const rowHeld = (parentPath: string, rowKey: string): boolean => {
    const parent = byPath[parentPath];
    if (!parent) return false;
    let k = keyCache[parentPath];
    if (!k) {
      k = {};
      for (const n of parent.data.state().snapshot.nodes) k[String(n.rowKey)] = true;
      keyCache[parentPath] = k;
    }
    return k[rowKey] === true;
  };

  // DOM: bands and roots by path.
  const bands: Record<string, { kind: string; text: string }> = {};
  for (const b of Array.from(document.querySelectorAll(SEL.levelStatus))) {
    // The band's text is in its first <span>; the Retry button's label follows it.
    const span = b.querySelector("span");
    bands[b.getAttribute("data-grid-path") ?? ""] = { kind: b.getAttribute("data-grid-status") ?? "", text: (span ?? b).textContent ?? "" };
  }
  const roots: Record<string, true> = {};
  for (const r of Array.from(document.querySelectorAll(SEL.root))) roots[r.getAttribute("data-grid-path") ?? ""] = true;

  // Child levels.
  const childrenOf: Record<string, string[]> = {};
  for (const l of levels) {
    const edge = host.trailingEdge(l.path);
    if (!edge) continue;
    const st = l.data.state();
    const parentKey = String(edge.parentRowKey);
    const parentRowId = host.makeRowId(edge.parentPath, edge.parentRowKey);
    (childrenOf[edge.parentPath + "\u0000" + parentKey] ??= []).push(l.path);
    const parent = byPath[edge.parentPath];
    let shown = false;
    try {
      shown = !!parent && !!parent.childLevels && parent.childLevels.isExpanded(parentRowId);
    } catch {
      shown = false;
    }
    const band = bands[l.path];
    out.children.push({
      path: l.path,
      status: st.status,
      parentPath: edge.parentPath,
      parentRowId,
      shown,
      parentRegistered: !!parent,
      parentRowHeld: rowHeld(edge.parentPath, parentKey),
      band: band ? band.kind : "",
      bandText: band ? band.text : "",
      message: st.error && st.error.message !== undefined ? String(st.error.message) : "",
      hasRoot: roots[l.path] === true,
    });
  }

  // Cursor depth: child steps from the root to the cursor's level.
  try {
    const cm = host.cursorManagerFor(rt);
    const cur = cm.currentCellCursor() ?? cm.currentRowCursor();
    let p: string | null = cur ? cur.path : null;
    let depth = 0;
    while (p !== null) {
      const edge: Edge = host.trailingEdge(p);
      if (!edge) break;
      depth += 1;
      p = edge.parentPath;
    }
    out.cursorDepth = depth;
  } catch {
    out.cursorDepth = 0;
  }

  // Server: retries and grid deletes.
  const keepFailing: string[] = [];
  if (server) {
    const gen = server.gen();
    if (gen !== m.gen) {
      m.gen = gen;
      m.tick = 0;
      m.removals = {};
      m.lastKids = {};
      m.keep = [];
    }
    const pathByKey: Record<string, string> = {};
    for (const l of levels) pathByKey[server.levelKey(l.path)] = l.path;
    const entries = server.ledger(m.tick);
    m.tick = server.tick();
    // Fetches answered since the previous read, per level key.
    const answeredFetches: Record<string, number> = {};
    for (const e of entries) {
      if (e.kind === "fetch" && e.answer !== null) {
        bump(answeredFetches, e.levelKey);
        for (const r of m.retries) if (r.levelKey === e.levelKey && e.arrival > r.tick0) r.answered = Math.max(r.answered, e.arrival);
        continue;
      }
      if (e.origin !== "grid" || e.kind !== "delete" || e.rowKey === null) continue;
      const id = String(e.arrival);
      if (e.answer === null) {
        const parentPath = pathByKey[e.levelKey];
        if (m.removals[id] || parentPath === undefined) continue;
        m.removals[id] = { levelKey: e.levelKey, rowKey: e.rowKey, parentPath, kids: m.lastKids[parentPath + "\u0000" + e.rowKey] ?? [] };
        continue;
      }
      // A delete first seen answered (sent and answered since the previous
      // read): the memory still holds its row's levels from that read.
      const parentPath = pathByKey[e.levelKey];
      const r = m.removals[id] ?? (parentPath === undefined ? undefined : { levelKey: e.levelKey, rowKey: e.rowKey, parentPath, kids: m.lastKids[parentPath + "\u0000" + e.rowKey] ?? [] });
      if (!r) continue;
      delete m.removals[id];
      if (e.outcome === "stored" && r.kids.length > 0) bump(m.evidence, "removeParentResolved");
      if (e.outcome === "refused" && r.kids.length > 0 && m.keep.length < MAX_RECORDS) {
        bump(m.evidence, "removeParentRefused");
        m.keep.push({ childPaths: r.kids, parentPath: r.parentPath, parentLevelKey: r.levelKey, rowKey: r.rowKey });
      }
    }
    out.removing = Object.keys(m.removals).length;
    // A refused removal owes its row's levels back while the row is held.
    // Dropped once they are all registered again, when the row is not held
    // (a row that left for another reason loses its expansion), or when the
    // row's level answered two fetches between two reads (the row could
    // have left and come back).
    const kept: Keep[] = [];
    for (const k of m.keep) {
      if ((answeredFetches[k.parentLevelKey] ?? 0) >= 2) continue;
      if (!rowHeld(k.parentPath, k.rowKey)) continue;
      const missing = k.childPaths.filter((c) => !byPath[c]);
      if (missing.length === 0) continue;
      kept.push(k);
      for (const c of missing) keepFailing.push("refused removal of " + k.rowKey + " did not open " + c + " again");
    }
    m.keep = kept;

    const open: Retry[] = [];
    for (const r of m.retries) {
      if (r.gen !== gen || !byPath[r.path]) continue;
      const status = byPath[r.path]!.data.state().status;
      const settled = status === "ready" || ERROR_STATUSES.indexOf(status) >= 0;
      const last = server.level(r.levelKey).lastFetch;
      const newerInFlight = !!last && last.answer === null;
      const answered = r.start !== null && r.answered >= r.start;
      if (answered && (settled || newerInFlight)) continue;
      open.push(r);
    }
    m.retries = open;
  } else {
    m.retries = [];
  }
  for (const r of m.retries) out.retryOpen.push(r.seq);

  // The child levels under each row, refreshed after the ledger is read, so
  // a delete seen in this read finds the levels from before it. A row with
  // none registered keeps its last entry while it is not held: a removal may
  // be optimistic, and the row and its levels then leave at once.
  for (const k of Object.keys(childrenOf)) m.lastKids[k] = childrenOf[k]!.slice();
  const remembered = Object.keys(m.lastKids);
  for (const k of remembered) {
    if (childrenOf[k]) continue;
    const [parentPath, rowKey] = k.split("\u0000");
    if (rowHeld(parentPath!, rowKey!)) delete m.lastKids[k];
  }
  for (let i = 0; i < remembered.length - MAX_RECORDS * 4; i++) delete m.lastKids[remembered[i]!];

  const bandFailing: string[] = [];
  for (const p of Object.keys(bands)) if (!byPath[p]) bandFailing.push("band for unregistered " + p);
  out.noBand = { age: failureAge(m.bandClock, q.quiet, q.stamp, Date.now(), bandFailing), failing: bandFailing.slice(0, CAP) };
  out.keep = { age: failureAge(m.keepClock, q.quiet, q.stamp, Date.now(), keepFailing), failing: keepFailing.slice(0, CAP) };
  out.evidence = { ...m.evidence };
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const lazyTree = extract((state: State): JSON => {
  try {
    return read(state) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor lazyTree: " + String(e));
    } catch {
      // nothing left to do
    }
    return emptyLazyTree() as unknown as JSON;
  }
});

/** The `lazyTree` cell in the current state (Boa side). */
export function lazyTreeNow(): LazyTree {
  return (lazyTree.current as unknown as LazyTree | null) || emptyLazyTree();
}
