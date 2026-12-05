// Reader for the lifecycle log (src/lifecycle.ts) and the forced faults
// (src/source-faults.ts): one cell, `lifecycle`. The shapes of both page
// globals are src/lifecycle-view.ts's.
//
// What it reads:
// - `window.__nuagridFixtureLifecycle`: `reactDevelopment`, the runtimes
//   and the data sources as the log has them, and `mounted`, the mounted
//   runtime's id;
// - `trials`: the mounts that made more than one runtime, with every one
//   but the last disposed (a StrictMode trial, `strict=1`);
// - the debug bridge's event log since the previous read (`unreadEvents`,
//   event-ring.ts): how many grid events (`newEvents`), and those a runtime
//   emitted after it was disposed (`afterDispose`, the first `MAX_LISTED`,
//   each `{ seq, runtime, type, path }`; `afterDisposeCount` has them all).
//   `lost` is set when the ring dropped events the reader had not seen;
// - with `faults=1`, `window.__nuagridFixtureFaults`: whether a bad insert
//   identity is armed, and the fault records since the previous read
//   (`faults.fresh`); `null` without `faults=1`;
// - `applied`: the faults the actions made land so far, by `<name>:<role>`
//   (`window[FAULTS_APPLIED]`, lib/lifecycle-actions.ts).
//
// For the lifecycle specs (properties/lifecycle.ts) it also reads facts, and
// leaves every judgement to the rules:
// - the page: `componentMounted` (the mount toggle offers "Unmount",
//   lib/dom.ts `mountToggleState`), `boundaryShown` (the error boundary
//   replaced the grid, `errorBoundaryShown`), and `rootStatus`, the mounted
//   runtime's root level status (`null` without one, or when the read
//   throws);
// - the mounted runtime: `mountedHostDisposed` (`life:dispose` disposed it,
//   `window[LIFE_DISPOSED]`, written by lib/lifecycle-actions.ts before the
//   call) and `mountedFaulted` (the log reports it faulted and it is not
//   disposed);
// - the latest mount: `latestMount` (the highest grid mount any runtime was
//   made for) and `latestMountLive`: its last runtime is the mounted one,
//   live and not faulted, with its root loaded (`ready`, `refreshing` or
//   `refreshError`), and every earlier runtime of that mount (a StrictMode
//   trial) is disposed;
// - `moments`: the stateful moments open now, by name (`MOMENTS` below);
// - disposals: each runtime this reader saw mounted that it then sees
//   disposed, whoever disposed it (`kind`: `host` for `life:dispose`,
//   `unmount` for the page's component going away: the mount toggle, the
//   error boundary, or, under `strict=1`, `useGridRuntimeEffect`'s cleanup).
//   `disposedWhile` counts them by the moments open at the read before (the
//   action that disposed ran right after that read), by `<kind>:<moment>`
//   and `<kind>:any`. `disposals` lists the last `MAX_DISPOSALS` with, for
//   each, the page time since the read that first saw it disposed
//   (`ageMs`), how often the data source it was handed has been disposed
//   (`sourceDisposeCount`, `null` once the log no longer lists it) and how
//   many host promises that were pending at that read are pending still
//   (`hostPromisesPending`, lib/host-log.ts `promises`). `hostDisposes`
//   counts the `life:dispose` calls that returned;
// - faults: `faultedMount` (the highest mount of a runtime the log reports
//   faulted), `faultProbeReads` (reads that saw the mounted runtime faulted
//   and not disposed, when the refusal is probed), `eventsAfterFault`
//   (events a runtime emitted after the read that first saw it faulted),
//   `refusalWrong` (host reads on the mounted, faulted runtime that did not
//   throw the runtime's "faulted" refusal, packages/grid/testing
//   bridge-contract.ts `runtimeFailureOf`) and `sinceFaultMs` (page time since this reader
//   last saw a forced fault fire: a fired fault record, or a runtime newly
//   faulted; `null` before any);
// - `consoleErrors`: this state's console errors (Bombadil's own capture),
//   and `newObserverErrors`: the bridge's observer errors since the
//   previous read;
// - `worstAnswerDelay`: the REST server's own answer bound (0 without one).
//
// The last event `seq`, the dropped count, the last fault `seq` read and the
// lifecycle memory above are kept on `window` (`__nuagridLifecycleSeen`),
// with this state's answer by `tick`, so a second read of the same state
// reports the same thing. Same rules as the other readers (see core.ts):
// never throws, plain loops only, and every empty result is built fresh.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import type {
  FaultRecord,
  FixtureFaults,
  FixtureLifecycle,
  LifecycleRuntime,
} from "../../src/lifecycle-view.ts";
import { runtimeFailureOf } from "../../../../packages/grid/testing/bridge-contract.ts";
import { pageActionLog } from "../lib/custom.ts";
import { errorBoundaryShown, mountToggleState } from "../lib/dom.ts";
import { hostLog } from "../lib/host-log.ts";
import { pageSpecState } from "./core.ts";
import { unreadEvents, type RingEvent } from "./event-ring.ts";

/** The page global the fault actions count in, by `<name>:<role>`. */
export const FAULTS_APPLIED = "__nuagridFaultsApplied";

/** The page global `life:dispose` records in (lib/lifecycle-actions.ts): `LifeDisposed`. */
export const LIFE_DISPOSED = "__nuagridLifeDisposed";

/**
 * `life:dispose`'s record: the lifecycle-log ids of the runtimes it
 * disposed (the last 20, recorded before the call) and how many calls
 * returned.
 */
export type LifeDisposed = { ids: number[]; returned: number };

/**
 * The stateful moments, by name: an editor open, a draft saving (a commit
 * in flight, from the grid or the host), a cell write pending, the root
 * level or a child level loading or refreshing, a level refreshing (a
 * refetch, sort, filter or group in flight; a source's own refresh shows
 * the same status, so this over-approximates the operations that keep a
 * disposed runtime alive), a grid delete unanswered on the REST server
 * (`removing`: the fake server's ledger; the in-memory source has none), a
 * loaded-boundary load pending (page-wide, any generation), a server call
 * (REST) or in-memory call (`memoryLatency=1`) unanswered, with `faults=1`
 * the 3 s after a forced fault fired (`fault`), and the mounted runtime
 * faulted and not disposed (`runtimeFaulted`).
 */
export const MOMENTS = [
  "editor", "draftSaving", "writePending", "rootLoading", "childLoading", "refreshing", "removing",
  "boundaryPending", "serverCalls", "memoryCalls", "fault", "runtimeFaulted",
];

/** A grid event a runtime emitted after it was disposed (or after it faulted). */
export type LateEvent = { seq: number; runtime: number; type: string; path: string | null };

/** A disposal the reader saw (see the header). */
export type LifeDisposal = {
  runtime: number;
  kind: "unmount" | "host";
  ageMs: number;
  sourceDisposeCount: number | null;
  hostPromisesPending: number;
};

export type Lifecycle = {
  present: boolean;
  reactDevelopment: boolean;
  runtimes: LifecycleRuntime[];
  mounted: number | null;
  sources: ReturnType<FixtureLifecycle["sources"]>;
  trials: number;
  newEvents: number;
  afterDispose: LateEvent[];
  afterDisposeCount: number;
  lost: boolean;
  faults: { armed: boolean; fresh: FaultRecord[] } | null;
  applied: Record<string, number>;
  componentMounted: boolean;
  boundaryShown: boolean;
  rootStatus: string | null;
  mountedHostDisposed: boolean;
  mountedFaulted: boolean;
  latestMount: number;
  latestMountLive: boolean;
  moments: string[];
  disposedWhile: Record<string, number>;
  disposals: LifeDisposal[];
  hostDisposes: number;
  faultedMount: number;
  faultProbeReads: number;
  eventsAfterFault: LateEvent[];
  refusalWrong: string[];
  sinceFaultMs: number | null;
  consoleErrors: number;
  newObserverErrors: string[];
  /** The page's own bound on a server answer (`worstAnswerDelay()`, src/sources/rest.ts); 0 without the REST source, null when a call can hang for ever. */
  worstAnswerDelay: number | null;
};

const MAX_LISTED = 10;
const MAX_DISPOSALS = 20;
const FAULT_MOMENT_MS = 3000;
const SEEN_KEY = "__nuagridLifecycleSeen";

function notReady(): Lifecycle {
  return {
    present: false,
    reactDevelopment: false,
    runtimes: [],
    mounted: null,
    sources: [],
    trials: 0,
    newEvents: 0,
    afterDispose: [],
    afterDisposeCount: 0,
    lost: false,
    faults: null,
    applied: {},
    componentMounted: false,
    boundaryShown: false,
    rootStatus: null,
    mountedHostDisposed: false,
    mountedFaulted: false,
    latestMount: 0,
    latestMountLive: false,
    moments: [],
    disposedWhile: {},
    disposals: [],
    hostDisposes: 0,
    faultedMount: 0,
    faultProbeReads: 0,
    eventsAfterFault: [],
    refusalWrong: [],
    sinceFaultMs: null,
    consoleErrors: 0,
    newObserverErrors: [],
    worstAnswerDelay: 0,
  };
}

type Bridge = {
  events(): RingEvent[];
  eventsDropped?(): number;
  observerErrors?(): Array<{ seq: number; message: string }>;
  interaction?(): { perLevel?: Record<string, { editing?: unknown } | null> } | null;
};
type ServerView = {
  inFlight(): number;
  gen(): number;
  tick(): number;
  worstAnswerDelay?(): number | null;
  ledger(since: number): Array<{ arrival: number; answer: number | null; origin: string; kind: string }>;
};
type MemoryView = { inFlight(): number };
type PagingView = { boundary: Array<{ settled: string | null }> };
type LevelLike = {
  path: string;
  data: { state(): { status: string; snapshot: { cellWrites?: ReadonlyMap<unknown, ReadonlyMap<unknown, { kind: string }>> } } };
  drafts: { get(): ReadonlyArray<{ state: { kind: string } }> };
};
type RuntimeLike = { isDisposed(): boolean; root: LevelLike; registeredLevels(): readonly LevelLike[] };
type HostLike = { runtime(): RuntimeLike | null };

/** A disposal being followed (page memory): the host promise seqs pending when it was seen. */
type Followed = { runtime: number; kind: "unmount" | "host"; source: number; at: number; promises: number[] };

type Seen = {
  seq: number;
  dropped: number;
  faultSeq: number;
  tick: number;
  out: Lifecycle | null;
  prevMounted: number | null;
  prevMoments: string[];
  followed: Followed[];
  disposedWhile: Record<string, number>;
  faultedAtSeq: Record<string, number>;
  lastFaultAt: number | null;
  faultProbeReads: number;
  observerSeq: number;
  ledgerGen: number;
  ledgerTick: number;
  deletes: Record<string, boolean>;
};

function newSeen(): Seen {
  return {
    seq: 0, dropped: 0, faultSeq: 0, tick: -1, out: null, prevMounted: null, prevMoments: [], followed: [], disposedWhile: {},
    faultedAtSeq: {}, lastFaultAt: null, faultProbeReads: 0, observerSeq: 0, ledgerGen: 0, ledgerTick: 0, deletes: {},
  };
}

/**
 * The lifecycle id of the current runtime: the one mounted now (the host
 * handle's, the log's `mounted`) and not disposed; -1 when there is none
 * (unmounted, disposed while still mounted, no lifecycle log). A faulted
 * runtime counts: it is mounted until the page disposes it (unlike the
 * bridge's `"live"`, `readableRuntime` in extract/debug.ts). Insert-log
 * records stamped with it (`runtime`, src/insert-log.ts) are this
 * runtime's; any other record is of a runtime that is gone.
 */
export function currentRuntimeId(window: Window): number {
  const log = (window as unknown as { __nuagridFixtureLifecycle?: FixtureLifecycle }).__nuagridFixtureLifecycle;
  if (!log) return -1;
  for (const r of log.runtimes()) if (r.mounted && !r.disposed) return r.id;
  return -1;
}

/**
 * The lifecycle id of the newest runtime the page made (ids increase,
 * `LifecycleRuntime.id`), mounted or not: it changes when a new runtime is
 * made and stays through an unmount, until the next one; 0 before the
 * first (or without the lifecycle log). A StrictMode trial is made before
 * the runtime that stays, so after a mount this is the one that stays.
 */
export function newestRuntimeId(window: Window): number {
  const log = (window as unknown as { __nuagridFixtureLifecycle?: FixtureLifecycle }).__nuagridFixtureLifecycle;
  if (!log) return 0;
  let newest = 0;
  for (const r of log.runtimes()) if (r.id > newest) newest = r.id;
  return newest;
}

export const lifecycle = extract((state: State): JSON => {
  try {
    const out = compute(state.window);
    // This state's console errors: read on every call, never cached by tick.
    let consoleErrors = 0;
    for (const e of state.console || []) if (e.level === "error") consoleErrors++;
    return { ...out, consoleErrors } as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor lifecycle: " + String(e));
    } catch {
      // nothing left to do
    }
    return notReady() as unknown as JSON;
  }
});

// The level path an event names: `path` on most events, `activeRow.path`
// on `rowActivated`.
function pathOf(payload: unknown): string | null {
  const p = payload as { path?: unknown; activeRow?: { path?: unknown } } | null;
  if (p && typeof p.path === "string") return p.path;
  if (p && p.activeRow && typeof p.activeRow.path === "string") return p.activeRow.path;
  return null;
}

function lateEvent(e: RingEvent): LateEvent {
  return { seq: e.seq ?? 0, runtime: e.runtime ?? 0, type: e.type, path: pathOf(e.payload) };
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * The grid deletes the REST server has not answered, read incrementally
 * from its ledger. extract/lazy-tree.ts scans the same ledger for its own
 * removals; FIXTURE REQUEST: the server view reports its unanswered grid
 * deletes itself.
 */
function deletesPending(server: ServerView | null, seen: Seen): boolean {
  if (!server) return false;
  const gen = server.gen();
  if (gen !== seen.ledgerGen) {
    seen.ledgerGen = gen;
    seen.ledgerTick = 0;
    seen.deletes = {};
  }
  for (const e of server.ledger(seen.ledgerTick)) {
    if (e.origin !== "grid" || e.kind !== "delete") continue;
    if (e.answer === null) seen.deletes[String(e.arrival)] = true;
    else delete seen.deletes[String(e.arrival)];
  }
  seen.ledgerTick = server.tick();
  return Object.keys(seen.deletes).length > 0;
}

/** The moments open now (see `MOMENTS`). Never throws. */
function momentsOf(
  w: Record<string, unknown>,
  runtime: RuntimeLike | null,
  mountedFaulted: boolean,
  seen: Seen,
  now: number,
): string[] {
  const out: string[] = [];
  const add = (name: string) => {
    if (out.indexOf(name) < 0) out.push(name);
  };
  if (seen.lastFaultAt !== null && now - seen.lastFaultAt <= FAULT_MOMENT_MS) add("fault");
  if (mountedFaulted) add("runtimeFaulted");
  const paging = w.__nuagridFixturePaging as PagingView | undefined;
  for (const b of (paging && paging.boundary) || []) if (b.settled === "pending") add("boundaryPending");
  if (!runtime || runtime.isDisposed()) return out;
  try {
    const bridge = w.__nuagridDebug as Bridge | undefined;
    const inter = bridge && bridge.interaction ? bridge.interaction() : null;
    const per = (inter && inter.perLevel) || {};
    for (const key of Object.keys(per)) if (per[key] && per[key]!.editing) add("editor");
  } catch {
    // no editor read
  }
  try {
    const rootPath = runtime.root.path;
    for (const level of runtime.registeredLevels()) {
      const st = level.data.state();
      if (st.status === "initialLoading" || st.status === "refreshing") add(level.path === rootPath ? "rootLoading" : "childLoading");
      if (st.status === "refreshing") add("refreshing");
      const writes = st.snapshot.cellWrites;
      if (writes) {
        for (const cols of writes.values()) for (const write of cols.values()) if (write.kind === "pending") add("writePending");
      }
      for (const draft of level.drafts.get()) if (draft.state.kind === "saving") add("draftSaving");
    }
  } catch {
    // a level leaving as it is read, or a faulted runtime
  }
  try {
    const server = (w.__nuagridFixtureServer as ServerView | undefined) ?? null;
    const memory = (w.__nuagridFixtureMemory as MemoryView | undefined) ?? null;
    if (deletesPending(server, seen)) add("removing");
    if (server && server.inFlight() > 0) add("serverCalls");
    if (memory && memory.inFlight() > 0) add("memoryCalls");
  } catch {
    // a view that cannot be read
  }
  return out;
}

function compute(window: Window): Lifecycle {
  const w = window as unknown as Record<string, unknown>;
  const log = w.__nuagridFixtureLifecycle as FixtureLifecycle | undefined;
  if (!log) return notReady();
  const seen = (w[SEEN_KEY] ??= newSeen()) as Seen;
  const tick = pageSpecState(window).tick;
  if (seen.tick === tick && seen.out) return seen.out;
  const now = window.performance.now();

  const runtimes = log.runtimes();
  const sources = log.sources();
  let mounted: number | null = null;
  let mountedEntry: LifecycleRuntime | null = null;
  const byMount: Record<string, LifecycleRuntime[]> = {};
  let latestMount = 0;
  let faultedMount = 0;
  for (const r of runtimes) {
    if (r.mounted) {
      mounted = r.id;
      mountedEntry = r;
    }
    (byMount[String(r.mount)] ??= []).push(r);
    if (r.mount > latestMount) latestMount = r.mount;
    if (r.faulted && r.mount > faultedMount) faultedMount = r.mount;
  }
  let trials = 0;
  for (const key of Object.keys(byMount)) {
    const made = byMount[key]!;
    let earlierDisposed = made.length > 1;
    for (let i = 0; i < made.length - 1; i++) if (!made[i]!.disposed) earlierDisposed = false;
    if (earlierDisposed) trials++;
  }

  // Faults seen fired in this read restart the fault clock.
  let faults: Lifecycle["faults"] = null;
  let faultSeq = seen.faultSeq;
  const faultsView = w.__nuagridFixtureFaults as FixtureFaults | undefined;
  if (faultsView) {
    const fresh: FaultRecord[] = [];
    for (const f of faultsView.log()) {
      if (f.seq <= seen.faultSeq) continue;
      if (f.seq > faultSeq) faultSeq = f.seq;
      fresh.push(f);
      if (f.path !== null && (f.fault === "bad-insert-identity" || f.result === "published")) seen.lastFaultAt = now;
    }
    faults = { armed: faultsView.armed(), fresh };
  }

  // Events: after a dispose, and after the read that first saw the runtime faulted.
  let newEvents = 0;
  let afterDisposeCount = 0;
  const afterDispose: LateEvent[] = [];
  const eventsAfterFault: LateEvent[] = [];
  let lost = false;
  const bridge = w.__nuagridDebug as Bridge | undefined;
  if (bridge) {
    const dropped = bridge.eventsDropped ? bridge.eventsDropped() : 0;
    const unread = unreadEvents(bridge.events(), dropped, seen);
    lost = unread.lost;
    for (const e of unread.fresh) {
      newEvents++;
      const faultedAt = e.runtime !== undefined ? seen.faultedAtSeq[String(e.runtime)] : undefined;
      if (faultedAt !== undefined && (e.seq ?? 0) > faultedAt && eventsAfterFault.length < MAX_LISTED) eventsAfterFault.push(lateEvent(e));
      if (e.afterDispose !== true) continue;
      afterDisposeCount++;
      if (afterDispose.length < MAX_LISTED) afterDispose.push(lateEvent(e));
    }
  }
  for (const r of runtimes) {
    if (r.faulted && seen.faultedAtSeq[String(r.id)] === undefined) {
      seen.faultedAtSeq[String(r.id)] = seen.seq;
      seen.lastFaultAt = now;
    }
  }

  const newObserverErrors: string[] = [];
  try {
    for (const o of (bridge && bridge.observerErrors ? bridge.observerErrors() : [])) {
      if (o.seq <= seen.observerSeq) continue;
      seen.observerSeq = o.seq;
      if (newObserverErrors.length < MAX_LISTED) newObserverErrors.push(o.message.slice(0, 200));
    }
  } catch {
    // no observer errors to read
  }

  // The page now.
  const host = w.__nuagridHost as HostLike | undefined;
  const runtime = host ? host.runtime() : null;
  const document = window.document;
  const componentMounted = mountToggleState(document) === true;
  const boundaryShown = errorBoundaryShown(document);
  let rootStatus: string | null = null;
  try {
    rootStatus = runtime && !runtime.isDisposed() ? runtime.root.data.state().status : null;
  } catch {
    rootStatus = null;
  }
  const disposedPage = w[LIFE_DISPOSED] as LifeDisposed | undefined;
  const hostDisposedIds: number[] = [];
  for (const id of (disposedPage && disposedPage.ids) || []) hostDisposedIds.push(id);
  const hostDisposes = disposedPage ? disposedPage.returned : 0;
  const mountedHostDisposed = mounted !== null && hostDisposedIds.indexOf(mounted) >= 0;
  const mountedFaulted = !!mountedEntry && mountedEntry.faulted && !mountedEntry.disposed;

  // The runtime's "faulted" refusal, on host reads of the mounted, faulted runtime.
  const refusalWrong: string[] = [];
  if (runtime && mountedFaulted && !runtime.isDisposed()) {
    seen.faultProbeReads++;
    const probes: Array<[string, () => unknown]> = [
      ["root.data.state", () => runtime.root.data.state()],
      ["root.drafts.get", () => runtime.root.drafts.get()],
    ];
    for (const [name, probe] of probes) {
      try {
        probe();
        refusalWrong.push(name + " returned");
      } catch (e) {
        if (runtimeFailureOf(e) !== "faulted") refusalWrong.push(name + ": " + messageOf(e).slice(0, 120));
      }
    }
  }

  // A disposal of the runtime the previous read saw mounted.
  if (seen.prevMounted !== null) {
    let gone: LifecycleRuntime | null = null;
    for (const r of runtimes) if (r.id === seen.prevMounted && r.disposed) gone = r;
    let known = false;
    for (const d of seen.followed) if (d.runtime === seen.prevMounted) known = true;
    if (gone && !known) {
      const kind = hostDisposedIds.indexOf(gone.id) >= 0 ? "host" : "unmount";
      const pending: number[] = [];
      for (const p of hostLog(window).promises) if (p.state === "pending") pending.push(p.seq);
      seen.followed.push({ runtime: gone.id, kind, source: gone.source, at: now, promises: pending });
      while (seen.followed.length > MAX_DISPOSALS) seen.followed.shift();
      const bump = (key: string) => {
        seen.disposedWhile[key] = (seen.disposedWhile[key] ?? 0) + 1;
      };
      bump(kind + ":any");
      for (const m of seen.prevMoments) {
        bump(m);
        bump(kind + ":" + m);
      }
    }
  }
  const disposals: LifeDisposal[] = [];
  const promises = hostLog(window).promises;
  for (const d of seen.followed) {
    let sourceDisposeCount: number | null = null;
    for (const s of sources) if (s.id === d.source) sourceDisposeCount = s.disposeCount;
    let hostPromisesPending = 0;
    for (const p of promises) if (p.state === "pending" && d.promises.indexOf(p.seq) >= 0) hostPromisesPending++;
    disposals.push({ runtime: d.runtime, kind: d.kind, ageMs: Math.round(now - d.at), sourceDisposeCount, hostPromisesPending });
  }

  const moments = momentsOf(w, runtime, mountedFaulted, seen, now);
  seen.prevMounted = mounted;
  seen.prevMoments = moments;

  // The latest mount's last runtime: mounted, live, not faulted, its root
  // loaded, and every earlier runtime of that mount disposed.
  const latest = byMount[String(latestMount)] || [];
  let last: LifecycleRuntime | null = null;
  for (const r of latest) if (!last || r.id > last.id) last = r;
  let earlierDisposed = true;
  for (const r of latest) if (r !== last && !r.disposed) earlierDisposed = false;
  const loaded = rootStatus === "ready" || rootStatus === "refreshing" || rootStatus === "refreshError";
  const latestMountLive = !!last && mounted === last.id && !last.disposed && !last.faulted && loaded && earlierDisposed;

  let worstAnswerDelay: number | null = 0;
  try {
    const server = w.__nuagridFixtureServer as ServerView | undefined;
    worstAnswerDelay = server && server.worstAnswerDelay ? server.worstAnswerDelay() : 0;
  } catch {
    worstAnswerDelay = 0;
  }

  const appliedPage = w[FAULTS_APPLIED] as Record<string, number> | undefined;
  const out: Lifecycle = {
    present: true,
    reactDevelopment: log.reactDevelopment,
    runtimes,
    mounted,
    sources,
    trials,
    newEvents,
    afterDispose,
    afterDisposeCount,
    lost,
    faults,
    applied: appliedPage ? { ...appliedPage } : {},
    componentMounted,
    boundaryShown,
    rootStatus,
    mountedHostDisposed,
    mountedFaulted,
    latestMount,
    latestMountLive,
    moments,
    disposedWhile: { ...seen.disposedWhile },
    disposals,
    hostDisposes,
    faultedMount,
    faultProbeReads: seen.faultProbeReads,
    eventsAfterFault,
    refusalWrong,
    sinceFaultMs: seen.lastFaultAt === null ? null : Math.round(now - seen.lastFaultAt),
    consoleErrors: 0,
    newObserverErrors,
    worstAnswerDelay,
  };
  seen.faultSeq = faultSeq;
  seen.tick = tick;
  seen.out = out;
  return out;
}
