// The one impure part of a data source: the queue of inputs, and the
// effects. One driver per data source.
//
// The driver keeps a FIFO queue of inputs and handles them one at a time:
// `plan`, then the effects of the plan's steps. Three steps are effects:
// `send` calls the adapter's commit, `fetch` calls its fetch and aborts the
// one before, and `emit` calls the host's listeners (`resolve` calls the
// host's resolveUnknown). A promise from the adapter, when it settles, puts
// an input on the queue and does nothing else, so the clock is stamped in
// queue order and no step runs inside another. An answer given at once is
// handled in the same task, once the queue is empty: behind the input being
// handled and the refreshes it made due, as an answer given later would be.
//
// It also keeps three things that aren't the kernel's state, derived from
// it: the refresh timers, the promises the grid gave the host by op (the
// plan's `promise` steps say when each follows its op or settles), and the
// publishes, once per drain, of each level whose rows, marks or phase
// changed.

import { reportObserverError } from "../observer-notification";
import { duplicateRowKeyError, rowKeyOfTreeNode } from "../row-identity";
import {
  createStructuralSnapshotCache,
  snapshotFooterRows,
  snapshotTreeNode,
  snapshotTreeNodes,
} from "../data-sources/immutable-snapshot";
import type {
  AdapterLevel,
  CommitOp,
  CommitResult,
  FetchAnswer,
  GridAdapter,
  Resolution as HostResolution,
  WriteAnswer,
  WriteEvent,
} from "../data-sources/types";
import type { RowKey } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { SyncStep } from "./apply";
import {
  dueAtOnce,
  plan,
  type OpResult,
  type PlanConfig,
  type Resolution,
  type SyncInput,
} from "./plan";
import { dirtying, reaches } from "./relations";
import {
  initialSyncState,
  reasonText,
  settledAt,
  type Clock,
  type FetchedRows,
  type LoggedOp,
  type OpId,
  type Path,
  type SyncAnswer,
  type SyncOp,
  type SyncState,
} from "./state";

export const DEFAULT_REFRESH_DELAY = 5000;
export const DEFAULT_REFRESH_MAX_WAIT = 30000;

export class DataSourceClosedError extends Error {
  constructor() {
    super("The grid was closed before the write was saved.");
    this.name = "DataSourceClosedError";
  }
}

// What a host promise for an op learns.
export type OpSettlement =
  | { readonly kind: "saved"; readonly op: SyncOp; readonly answer: SyncAnswer }
  | { readonly kind: "failed"; readonly op: SyncOp; readonly reason: string; readonly mark: string }
  | { readonly kind: "dropped"; readonly reason: string; readonly by: OpId | null; readonly op: SyncOp }
  | { readonly kind: "closed" };

// Called with the plan an input led to, after the plan is made and before
// its effects run, so a caller can watch the ops and fetches it made.
export type OnPlanned = (steps: readonly SyncStep[], state: SyncState) => void;

export type SyncDriver = {
  readonly input: (input: SyncInput, onPlanned?: OnPlanned) => void;
  readonly state: () => SyncState;
  readonly adapter: GridAdapter;
  readonly adapterLevel: (path: Path) => AdapterLevel;
  // Listens for a publish of the level at `path`.
  readonly attach: (path: Path, listener: () => void) => () => void;
  // Watches op `id` until it settles for the host. Follows the op through a
  // requeue.
  readonly watch: (id: OpId, settle: (s: OpSettlement) => void) => void;
  // Waits for the fetch sent at `sentAt` at `path` to land or fail.
  readonly watchFetch: (path: Path, sentAt: Clock, settle: (r: "landed" | "failed" | "superseded" | "closed") => void) => void;
  readonly onWrite: (fn: (event: WriteEvent) => void) => () => void;
  // A draft's key was renamed to its saved key. Told in the step that
  // renames, before the levels publish, so the runtime can follow it.
  readonly onRename: (fn: (path: Path, from: RowKey, to: RowKey) => void) => () => void;
  readonly config: PlanConfig;
  readonly dispose: () => void;
};

export type SyncDriverOpts = {
  readonly adapter: GridAdapter;
  readonly onObserverError?: (error: unknown) => void;
  readonly now?: () => number;
};

export function createSyncDriver(opts: SyncDriverOpts): SyncDriver {
  const { adapter } = opts;
  const now = opts.now ?? (() => Date.now());
  const refreshDelay = adapter.refreshDelay ?? DEFAULT_REFRESH_DELAY;
  const refreshMaxWait = adapter.refreshMaxWait ?? DEFAULT_REFRESH_MAX_WAIT;
  const config: PlanConfig = { resolver: adapter.resolveUnknown !== undefined };
  const report = (error: unknown) => reportObserverError(error, opts.onObserverError);
  const snapshots = createStructuralSnapshotCache();

  let state = initialSyncState();
  const queue: { input: SyncInput; onPlanned?: OnPlanned }[] = [];
  // The adapter's answers given at once, handled once the queue is empty.
  const answers: SyncInput[] = [];
  let draining = false;
  let disposed = false;

  const adapterLevels = new Map<Path, AdapterLevel>();
  const fetches = new Map<Path, { controller: AbortController; sentAt: Clock }>();
  const wallAt = new Map<Clock, number>();
  const watchers = new Map<OpId, ((s: OpSettlement) => void)[]>();
  const fetchWatchers = new Map<Path, { sentAt: Clock; settle: (r: "landed" | "failed" | "superseded" | "closed") => void }[]>();
  const listeners = new Map<Path, Set<() => void>>();
  const writeListeners = new Set<(event: WriteEvent) => void>();
  const renameListeners = new Set<(path: Path, from: RowKey, to: RowKey) => void>();
  type Why = "quiet" | "maxWait" | "atOnce";
  const timers = new Map<Path, { at: number; why: Why; handle: ReturnType<typeof setTimeout> }[]>();
  // Each level's failed refreshes in a row, and when the last failed.
  const failures = new Map<Path, { count: number; at: number }>();
  // The clock at which a due input was last put on the queue for a path,
  // so a due that planned nothing isn't put there again at the same state.
  const dueAt = new Map<string, Clock>();
  let rowsChangedOff: (() => void) | undefined;

  function adapterLevel(path: Path): AdapterLevel {
    let level = adapterLevels.get(path);
    if (!level) {
      level = adapter.level(path);
      adapterLevels.set(path, level);
    }
    return level;
  }

  function forgetLevel(path: Path): void {
    const level = adapterLevels.get(path);
    adapterLevels.delete(path);
    try {
      level?.dispose?.();
    } catch (error) {
      report(error);
    }
  }

  function input(i: SyncInput, onPlanned?: OnPlanned): void {
    if (disposed) return;
    queue.push({ input: i, ...(onPlanned ? { onPlanned } : {}) });
    if (!draining) drain();
  }

  // An answer of the adapter's: one given at once, while the driver is
  // handling an input, waits for the queue to empty.
  function fromAdapter(i: SyncInput): void {
    if (disposed) return;
    if (draining) answers.push(i);
    else input(i);
  }

  function drain(): void {
    draining = true;
    try {
      while (queue.length > 0 || answers.length > 0) {
        const next = queue.shift() ?? { input: answers.shift()! };
        const before = state;
        let planned;
        try {
          planned = plan(state, next.input, config);
        } catch (error) {
          report(error);
          try {
            next.onPlanned?.([], state);
          } catch (e) {
            report(e);
          }
          continue;
        }
        state = planned.state;
        if (state.clock !== before.clock) wallAt.set(state.clock, now());
        if (next.onPlanned) {
          try {
            next.onPlanned(planned.steps, state);
          } catch (error) {
            report(error);
          }
        }
        for (const st of planned.steps) {
          try {
            effect(st, before, planned.steps);
          } catch (error) {
            report(error);
          }
        }
        if (!state.closed) scheduleTimers();
      }
    } finally {
      draining = false;
    }
    publish();
  }

  // ------------------------------------------------------------- effects

  function commitOpOf(op: SyncOp): CommitOp {
    switch (op.kind) {
      case "set":
        return { kind: "set", rowKey: op.key, colId: op.col, value: op.value, row: op.row };
      case "insert":
        return { kind: "insert", node: op.node, ...(op.atIndex === undefined ? {} : { atIndex: op.atIndex }) };
      case "remove":
        return { kind: "remove", rowKey: op.key };
    }
  }

  function effect(st: SyncStep, before: SyncState, steps: readonly SyncStep[]): void {
    switch (st.step) {
      case "send":
        return send(st.path, st.ids);
      case "fetch":
        return sendFetch(st.path, st.at);
      case "resolve":
        return resolve(st.ids);
      case "land":
        failures.delete(st.path);
        settleFetchWatchers(st.path, (w) => (w.sentAt === stateOutSentAt(before, st.path) ? "landed" : null));
        return;
      case "fetchFailed":
        failures.set(st.path, { count: (failures.get(st.path)?.count ?? 0) + 1, at: now() });
        settleFetchWatchers(st.path, (w) => (w.sentAt === stateOutSentAt(before, st.path) ? "failed" : null));
        return;
      case "close":
        fetches.get(st.path)?.controller.abort();
        fetches.delete(st.path);
        clearTimers(st.path);
        settleFetchWatchers(st.path, () => "closed");
        return;
      case "rename":
        for (const p of [...adapterLevels.keys()]) if (p === st.path || p.startsWith(`${st.path}.`)) forgetLevel(p);
        for (const fn of [...renameListeners]) fn(st.path, st.from, st.to);
        return;
      case "promise":
        return promise(st, before, steps);
      case "emit":
        // The host is told once the levels have published what the plan
        // made, so a listener reads the state the event describes.
        pendingTells.push(st);
        return;
      case "dispose":
        return;
      default:
        return;
    }
  }

  function stateOutSentAt(s: SyncState, path: Path): Clock | undefined {
    return s.levels[path]?.out?.sentAt;
  }

  function settleFetchWatchers(path: Path, outcome: (w: { sentAt: Clock }) => "landed" | "failed" | "superseded" | "closed" | null): void {
    const list = fetchWatchers.get(path);
    if (!list) return;
    const keep: typeof list = [];
    for (const w of list) {
      const r = outcome(w);
      if (r === null) keep.push(w);
      else pendingFetchSettles.push(() => w.settle(r));
    }
    if (keep.length) fetchWatchers.set(path, keep);
    else fetchWatchers.delete(path);
  }
  // Load promises settle after the publish, so a caller that awaits one
  // reads the state it describes.
  let pendingFetchSettles: (() => void)[] = [];

  // A promise step of the plan: the promise follows its op into another, or
  // settles with what the plan says of its op.
  function promise(st: Extract<SyncStep, { step: "promise" }>, before: SyncState, steps: readonly SyncStep[]): void {
    const list = watchers.get(st.id);
    if (!list) return;
    if (st.rule === "promise.made") return;
    watchers.delete(st.id);
    if (st.rule === "promise.follows") {
      watchers.set(st.to!, [...(watchers.get(st.to!) ?? []), ...list]);
      return;
    }
    const settlement = ((): OpSettlement | null => {
      if (st.rule === "promise.closed") return { kind: "closed" };
      if (st.rule === "promise.dropped") {
        const drop = steps.find((x): x is Extract<SyncStep, { step: "drop" }> => x.step === "drop" && x.id === st.id);
        const op = before.log.find((o) => o.id === st.id)?.op;
        return op ? { kind: "dropped", reason: st.reason ?? drop?.reason ?? "disposed", by: drop?.by ?? null, op } : null;
      }
      const told = steps.find((x): x is Extract<SyncStep, { step: "emit" }> => x.step === "emit" && x.id === st.id);
      if (!told) return null;
      return told.event === "saved"
        ? { kind: "saved", op: told.op, answer: told.answer }
        : { kind: "failed", op: told.op, reason: told.reason, mark: told.why };
    })();
    if (settlement) for (const fn of list) pendingOpSettles.push(() => fn(settlement));
  }
  let pendingOpSettles: (() => void)[] = [];
  let pendingTells: Extract<SyncStep, { step: "emit" }>[] = [];

  function tellHost(st: Extract<SyncStep, { step: "emit" }>): void {
    const op = commitOpOf(st.op);
    const event: WriteEvent =
      st.event === "saved"
        ? {
            kind: "saved",
            path: st.op.path,
            op,
            ...(st.op.kind === "set"
              ? { value: st.answer.values && st.op.col in st.answer.values ? st.answer.values[st.op.col] : st.op.value }
              : {}),
            ...(st.op.kind === "insert" ? { node: st.answer.node ?? st.op.node, draftKey: st.draftKey ?? st.op.key } : {}),
          }
        : { kind: "failed", path: st.op.path, op, mark: st.why, reason: st.reason };
    for (const fn of [...writeListeners]) {
      try {
        fn(event);
      } catch (error) {
        report(error);
      }
    }
  }

  function send(path: Path, ids: readonly OpId[]): void {
    const ops = ids.map((id) => state.log.find((o) => o.id === id)!);
    const answered = (results: readonly OpResult[]) => fromAdapter({ e: "answered", results });
    let level: AdapterLevel;
    try {
      level = adapterLevel(path);
    } catch (error) {
      answered(ops.map(() => ({ tag: "rejected", reason: reasonText(error) })));
      return;
    }
    if (!level.commit) {
      answered(ops.map(() => ({ tag: "rejected", reason: `the level at "${path}" can't be written` })));
      return;
    }
    let answer: readonly CommitResult[] | Promise<readonly CommitResult[]>;
    try {
      answer = level.commit(ops.map((o) => commitOpOf(o.op)));
    } catch (error) {
      answered(ops.map(() => ({ tag: "unknown", reason: reasonText(error) })));
      return;
    }
    settle(
      answer,
      (results) => {
        if (disposed) return;
        answered(readResults(ops, results));
      },
      (error) => {
        if (disposed) return;
        answered(ops.map(() => ({ tag: "unknown", reason: reasonText(error) })));
      },
    );
  }

  function readResults(ops: readonly LoggedOp[], results: unknown): OpResult[] {
    if (!Array.isArray(results) || results.length !== ops.length) {
      const reason = `the commit returned ${Array.isArray(results) ? results.length : "no"} results for ${ops.length} ops`;
      return ops.map(() => ({ tag: "unknown", reason }));
    }
    return ops.map((o, i) => readResult(o.op, results[i] as CommitResult));
  }

  function readResult(op: SyncOp, r: CommitResult): OpResult {
    if (r === null || typeof r !== "object") return { tag: "unknown", reason: "the commit returned no result for this op" };
    if (r.status === "rejected") return { tag: "rejected", reason: reasonText(r.reason) };
    if (r.status === "unknown") return { tag: "unknown", reason: reasonText(r.reason) };
    if (r.status !== "fulfilled") return { tag: "unknown", reason: "the commit returned a result of no known status" };
    const answer = readAnswer(op, r.value);
    return answer === null ? { tag: "unknown", reason: answerProblem(op) } : { tag: "fulfilled", answer };
  }

  function answerProblem(op: SyncOp): string {
    return op.kind === "insert"
      ? "the answer to an insert carries no saved row with a key"
      : "the answer is not an object of values";
  }

  function readAnswer(op: SyncOp, value: unknown): SyncAnswer | null {
    const restated = (v: Partial<WriteAnswer>): SyncAnswer => ({
      ...(v.footerRows ? { footerRows: snapshotFooterRows(v.footerRows, snapshots) } : {}),
      ...(v.parentValues ? { parentValues: Object.freeze({ ...v.parentValues }) } : {}),
    });
    if (op.kind === "insert") {
      // An answer with a row of another level breaks the adapter's
      // contract: it is reported, and the row is taken as the level's.
      const sameLevel = (n: TreeNode): boolean => {
        if (n.levelName !== op.node.levelName)
          report(
            new Error(
              `the answer to an insert at "${op.path}" is a row of level "${n.levelName}", not "${op.node.levelName}"`,
            ),
          );
        return true;
      };
      if (isTreeNode(value)) return sameLevel(value) ? { node: snapshotTreeNode(value, snapshots) } : null;
      if (value && typeof value === "object" && isTreeNode((value as { node?: unknown }).node)) {
        const v = value as WriteAnswer & { node: TreeNode };
        if (!sameLevel(v.node)) return null;
        return { node: snapshotTreeNode(v.node, snapshots), ...restated(v), ...(v.values ? { values: Object.freeze({ ...v.values }) } : {}) };
      }
      return null;
    }
    if (value === undefined || value === null) return {};
    if (typeof value !== "object") return op.kind === "remove" ? {} : null;
    const v = value as WriteAnswer;
    if (v.values !== undefined && (v.values === null || typeof v.values !== "object")) return null;
    return { ...(v.values ? { values: Object.freeze({ ...v.values }) } : {}), ...restated(v) };
  }

  function sendFetch(path: Path, sentAt: Clock): void {
    fetches.get(path)?.controller.abort();
    const controller = new AbortController();
    fetches.set(path, { controller, sentAt });
    // A load waited on before this one is superseded.
    settleFetchWatchers(path, (w) => (w.sentAt < sentAt ? "superseded" : null));
    let request: unknown;
    let sort: FetchedRows["sort"];
    let answer: FetchAnswer | Promise<FetchAnswer>;
    try {
      const f = adapterLevel(path).fetch(controller.signal);
      request = f.request;
      sort = f.sort;
      answer = f.answer;
    } catch (error) {
      fromAdapter({ e: "fetchFailed", path, sentAt, error: errorOf(error) });
      return;
    }
    settle(
      answer,
      (rows) => {
        if (controller.signal.aborted || disposed) return;
        let fetched: FetchedRows;
        try {
          fetched = readRows(path, rows);
        } catch (error) {
          fromAdapter({ e: "fetchFailed", path, sentAt, error: errorOf(error) });
          return;
        }
        fromAdapter({ e: "landed", path, sentAt, request, rows: sort ? Object.freeze({ ...fetched, sort }) : fetched });
      },
      (error) => {
        if (controller.signal.aborted || disposed) return;
        fromAdapter({ e: "fetchFailed", path, sentAt, error: errorOf(error) });
      },
    );
  }

  // The nodes of each level's last answer, as read.
  const answered = new Map<Path, readonly TreeNode[]>();

  function readRows(path: Path, answer: FetchAnswer): FetchedRows {
    if (!answer || !Array.isArray(answer.nodes)) throw new Error("a fetch answered without rows");
    const change = answer.change;
    let nodes: readonly TreeNode[];
    let made: FetchedRows["change"];
    let positions: Map<RowKey, number> | undefined;
    if (answer.nodes === answered.get(path)) {
      // The rows answered last, again: checked when they came.
      nodes = answer.nodes;
      made = { from: nodes, at: [] };
    } else if (
      change &&
      change.kind === "cells" &&
      change.from === answered.get(path) &&
      Object.isFrozen(answer.nodes) &&
      answer.nodes.length === change.from.length &&
      change.at.every((i) => Object.isFrozen(answer.nodes[i]) && answer.nodes[i].rowKey === change.from[i].rowKey)
    ) {
      // Only the replaced rows changed, keeping their keys: the rest were
      // checked when they came.
      nodes = answer.nodes;
      made = { from: change.from, at: change.at };
    } else {
      // The keys are checked as the kernel's index of them is made: one
      // pass over the rows.
      positions = new Map();
      let frozen = Object.isFrozen(answer.nodes);
      answer.nodes.forEach((n, i) => {
        const key = rowKeyOfTreeNode(n, "fetched rows");
        if (positions!.has(key)) throw duplicateRowKeyError("fetched rows", key);
        positions!.set(key, i);
        if (frozen && !Object.isFrozen(n)) frozen = false;
      });
      nodes = frozen ? answer.nodes : snapshotTreeNodes(answer.nodes, snapshots);
    }
    answered.set(path, nodes);
    return Object.freeze({
      nodes,
      ...(made ? { change: made } : {}),
      ...(positions ? { positions } : {}),
      ...(answer.footerRows ? { footerRows: snapshotFooterRows(answer.footerRows, snapshots) } : {}),
      ...(answer.treeContextRowKeys ? { treeContextRowKeys: Object.freeze([...answer.treeContextRowKeys]) } : {}),
      ...(answer.grouping ? { grouping: answer.grouping } : {}),
      ...(answer.totalCount !== undefined ? { totalCount: answer.totalCount } : {}),
    });
  }

  function resolve(ids: readonly OpId[]): void {
    const ops = ids.map((id) => state.log.find((o) => o.id === id)!).filter(Boolean);
    const fn = adapter.resolveUnknown!;
    const done = (results: readonly HostResolution[] | readonly Resolution[]) => {
      const map = new Map<OpId, Resolution>();
      ops.forEach((o, i) => map.set(o.id, readResolution(o.op, (results as readonly HostResolution[])[i])));
      fromAdapter({ e: "resolved", results: map });
    };
    let answer;
    try {
      answer = fn(ops.map((o) => ({ path: o.op.path, op: commitOpOf(o.op) })));
    } catch (error) {
      report(error);
      done([]);
      return;
    }
    settle(answer, (r) => !disposed && done(Array.isArray(r) ? r : []), (error) => {
      report(error);
      if (!disposed) done([]);
    });
  }

  function readResolution(op: SyncOp, r: HostResolution | undefined): Resolution {
    if (!r || typeof r !== "object") return { tag: "stillUnknown" };
    if (r.kind === "applied") {
      const answer = readAnswer(op, r.answer ?? (op.kind === "insert" ? op.node : undefined));
      return answer === null ? { tag: "stillUnknown" } : { tag: "applied", answer };
    }
    if (r.kind === "notApplied") return { tag: "notApplied", reason: reasonText(r.reason) };
    return { tag: "stillUnknown" };
  }

  // ---------------------------------------------------------------- timers

  function clearTimers(path: Path): void {
    for (const t of timers.get(path) ?? []) clearTimeout(t.handle);
    timers.delete(path);
  }

  function wallOf(t: Clock): number {
    return wallAt.get(t) ?? now();
  }

  function due(path: Path, why: "quiet" | "maxWait" | "atOnce"): void {
    const key = `${path}|${why}`;
    if (dueAt.get(key) === state.clock) return;
    dueAt.set(key, state.clock);
    queue.push({ input: { e: "due", path, why } });
  }

  function scheduleTimers(): void {
    const t = now();
    // A level no op reaches has nothing dirty or due at once, so it wants
    // no timer: only the levels an op reaches, or with timers set, can
    // change. A write costs time in the levels it reaches, not in all.
    const touched = new Set<string>(timers.keys());
    for (const o of state.log) for (const q of reaches(state, o)) touched.add(q);
    for (const [p, l] of Object.entries(state.levels) as [Path, SyncState["levels"][string]][]) {
      if (!touched.has(p)) continue;
      const wanted: { at: number; why: Why }[] = [];
      if (l.live && !l.editing) {
        const dirtyOps = dirtying(state, p);
        const last = Math.max(0, ...dirtyOps.map((o) => settledAt(o)!));
        const covered = l.out !== null && l.out.sentAt > last;
        const atOnce = dueAtOnce(state, p).length > 0;
        const failed = failures.get(p);
        if (covered) {
          // A fetch sent after the last settle will clear the level.
        } else if (l.phase.tag === "refreshError" && failed && (atOnce || dirtyOps.length > 0)) {
          // A failed refresh is retried with backoff, because the writes on
          // screen wait for it.
          const backoff = Math.min(refreshMaxWait, Math.max(refreshDelay, 1000) * 2 ** (failed.count - 1));
          wanted.push({ at: failed.at + backoff, why: atOnce ? "atOnce" : "maxWait" });
        } else if (atOnce) {
          due(p, "atOnce");
        } else if (dirtyOps.length > 0) {
          const busy = state.log.some(
            (o) => (o.outcome.tag === "queued" || o.outcome.tag === "inFlight") && reaches(state, o).includes(p),
          );
          const first = Math.min(...dirtyOps.map((o) => settledAt(o)!));
          if (!busy) wanted.push({ at: wallOf(last) + refreshDelay, why: "quiet" });
          wanted.push({ at: wallOf(first) + refreshMaxWait, why: "maxWait" });
        }
      }
      const current = timers.get(p) ?? [];
      const same =
        current.length === wanted.length && current.every((c, i) => c.at === wanted[i].at && c.why === wanted[i].why);
      if (same) continue;
      clearTimers(p);
      const set: { at: number; why: Why; handle: ReturnType<typeof setTimeout> }[] = [];
      for (const w of wanted) {
        if (w.at <= t) {
          due(p, w.why);
          continue;
        }
        const handle = setTimeout(() => {
          const list = timers.get(p);
          if (list) {
            const rest = list.filter((x) => x.handle !== handle);
            if (rest.length) timers.set(p, rest);
            else timers.delete(p);
          }
          input({ e: "due", path: p, why: w.why });
        }, w.at - t);
        set.push({ ...w, handle });
      }
      if (set.length) timers.set(p, set);
    }
  }

  // --------------------------------------------------------------- publish

  function publish(): void {
    for (const [path, set] of listeners) {
      for (const fn of [...set]) {
        try {
          fn();
        } catch (error) {
          report(error);
        }
      }
      void path;
    }
    const tells = pendingTells;
    pendingTells = [];
    for (const st of tells) tellHost(st);
    const ops = pendingOpSettles;
    pendingOpSettles = [];
    for (const fn of ops) {
      try {
        fn();
      } catch (error) {
        report(error);
      }
    }
    const loads = pendingFetchSettles;
    pendingFetchSettles = [];
    for (const fn of loads) {
      try {
        fn();
      } catch (error) {
        report(error);
      }
    }
  }

  // ---------------------------------------------------------------- dispose

  function dispose(): void {
    if (disposed) return;
    input({ e: "dispose" });
    disposed = true;
    for (const f of fetches.values()) f.controller.abort();
    fetches.clear();
    for (const p of [...timers.keys()]) clearTimers(p);
    const left = [...watchers.values()].flat();
    watchers.clear();
    for (const fn of left) {
      try {
        fn({ kind: "closed" });
      } catch (error) {
        report(error);
      }
    }
    for (const list of fetchWatchers.values()) for (const w of list) w.settle("closed");
    fetchWatchers.clear();
    for (const p of [...adapterLevels.keys()]) forgetLevel(p);
    listeners.clear();
    writeListeners.clear();
    renameListeners.clear();
    rowsChangedOff?.();
    try {
      adapter.dispose?.();
    } catch (error) {
      report(error);
    }
  }

  if (adapter.onRowsChanged) {
    rowsChangedOff = adapter.onRowsChanged((path) => input({ e: "rowsChanged", path }));
  }

  return {
    input,
    state: () => state,
    adapter,
    adapterLevel,
    attach(path, listener) {
      let set = listeners.get(path);
      if (!set) listeners.set(path, (set = new Set()));
      set.add(listener);
      return () => {
        set!.delete(listener);
        if (set!.size === 0 && listeners.get(path) === set) listeners.delete(path);
      };
    },
    watch(id, settle) {
      if (disposed) {
        settle({ kind: "closed" });
        return;
      }
      watchers.set(id, [...(watchers.get(id) ?? []), settle]);
    },
    watchFetch(path, sentAt, settle) {
      if (disposed) {
        settle("closed");
        return;
      }
      const list = fetchWatchers.get(path) ?? [];
      list.push({ sentAt, settle });
      fetchWatchers.set(path, list);
    },
    onWrite(fn) {
      writeListeners.add(fn);
      return () => writeListeners.delete(fn);
    },
    onRename(fn) {
      renameListeners.add(fn);
      return () => renameListeners.delete(fn);
    },
    config,
    dispose,
  };
}

function settle<T>(value: T | Promise<T>, ok: (v: T) => void, fail: (e: unknown) => void): void {
  if (value !== null && typeof value === "object" && typeof (value as Promise<T>).then === "function") {
    (value as Promise<T>).then(ok, fail);
    return;
  }
  ok(value as T);
}

function isTreeNode(v: unknown): v is TreeNode {
  return (
    v !== null &&
    typeof v === "object" &&
    typeof (v as TreeNode).rowKey === "string" &&
    (v as TreeNode).rowKey !== "" &&
    typeof (v as TreeNode).columns === "object" &&
    (v as TreeNode).columns !== null
  );
}

function errorOf(error: unknown): Error {
  return error instanceof Error ? error : new Error(reasonText(error));
}

export type { RowKey };
