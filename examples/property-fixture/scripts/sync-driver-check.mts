// The product's sync driver (packages/grid/src/core/sync/driver.ts), with a
// level source over each open level (level.ts), against the reference
// model (model/sync-model.ts). fast-check picks the model's events, as in
// sync-kernel-check.mts. The user's go to the driver as inputs; the
// server's answers go through a fake adapter, whose commits, fetches and
// resolveUnknown calls return a thenable that the run settles when the
// model's server answers. The driver's refresh timers run on a fake clock,
// and a run fires them at random. A refresh the driver plans for itself
// (its timers, or one due at once) reaches the model as the `due` event
// whose plan makes the same call; the model's own checks judge it.
//
// After every event:
// - the adapter calls the model's plans made were made, in order, and
//   nothing else;
// - every level source has published what it shows, and what it shows
//   equals the model's `view`: rows, drafts, marks and footer;
// - `hasUnsavedWork` equals the model's answer;
// - the host was told what the model's plans told it, and each promise of
//   a save or remove settled as the model's did;
// and each commit sent carries the model's ops and satisfies its `after`:
// no two of its ops conflict, and none goes ahead of a queued op it must
// follow. At the end of a run every refresh timer fires, in time order, and
// then no live level is left behind its writes without a fetch.
//
// Then the run is played again with an adapter that answers at once: when
// the next events are the server handling a request and then its answer,
// the answer is the call's return value. It must lead the driver to the
// same states, event for event.
//
// The model imports nothing of the grid. The product is used as a host
// uses it, with no test hooks: the driver's `now` and the adapter are the
// host's to give. With DEBUG set, a failure prints what the run did.
//
// Run from examples/property-fixture (quick by default; fast-check picks a
// seed, printed on failure):
//
//   node --experimental-strip-types scripts/sync-driver-check.mts [--runs N] [--seed S] [scope...]
import fc from "fast-check";
import * as model from "../model/sync-model.ts";
import type { Event, GridStep, LoggedOp as MLoggedOp, Op, Path as MPath, Result, Scope, State, Step } from "../model/sync-model.ts";
import { scopes } from "../model/sync-scopes.ts";
import { cellsText, describeEvent, describePlan } from "../model/sync-invariants.ts";
import {
  KV,
  cellsOf,
  footerOf,
  input,
  kPath,
  load,
  mPath,
  nodeOf,
  resultOf,
  rowsOf,
  shapeOf,
  valText,
  vite,
  type SyncOp,
  type SyncState,
} from "./sync-bridge.mts";

type DriverMod = typeof import("../../../packages/grid/src/core/sync/driver.ts");
type LevelMod = typeof import("../../../packages/grid/src/core/sync/level.ts");
type Types = typeof import("../../../packages/grid/src/core/data-sources/types.ts");
const KD = (await load("driver.ts")) as unknown as DriverMod;
const KL = (await load("level.ts")) as unknown as LevelMod;
type SyncDriver = ReturnType<DriverMod["createSyncDriver"]>;
type LevelSource = ReturnType<LevelMod["createLevelSource"]>;
type LevelState = ReturnType<LevelSource["state"]>;
type GridAdapter = import("../../../packages/grid/src/core/data-sources/types.ts").GridAdapter;
type CommitOp = import("../../../packages/grid/src/core/data-sources/types.ts").CommitOp;
type CommitResult = import("../../../packages/grid/src/core/data-sources/types.ts").CommitResult;
type FetchAnswer = import("../../../packages/grid/src/core/data-sources/types.ts").FetchAnswer;
type Resolution = import("../../../packages/grid/src/core/data-sources/types.ts").Resolution;
void (null as unknown as Types);

// An event of a run: the model's, or a refresh timer of the driver's firing.
type Ev = Event | { e: "tick"; n: number };
const describe = (ev: Ev): string => (ev.e === "tick" ? `a refresh timer fires (#${ev.n})` : describeEvent(ev));

// An answer given later: a thenable the run settles.
type Later<T> = PromiseLike<T> & { resolve: (v: T) => void; reject: (e: unknown) => void };
function later<T>(): Later<T> {
  let ok: ((v: T) => void) | undefined;
  let fail: ((e: unknown) => void) | undefined;
  const l = {
    then(o?: ((v: T) => unknown) | null, f?: ((e: unknown) => unknown) | null) {
      ok = (v) => void o?.(v);
      fail = (e) => void f?.(e);
      return l as never;
    },
    resolve: (v: T) => ok?.(v),
    reject: (e: unknown) => fail?.(e),
  };
  return l as Later<T>;
}
// A failure given at once.
const failed = <T,>(error: Error): PromiseLike<T> => ({ then: (_ok, f) => (f?.(error), undefined) as never });

// ------------------------------------------------------------------ text

function commitOpText(op: CommitOp): string {
  if (op.kind === "set") return `set ${op.rowKey}.${op.colId}=${op.value}`;
  if (op.kind === "remove") return `remove ${op.rowKey}`;
  return `insert ${op.node.rowKey}=${valText(cellsOf(op.node.columns))}`;
}
function modelOpText(op: Op): string {
  if (op.kind === "set") return `set ${op.key}.${op.c}=${op.v}`;
  if (op.kind === "remove") return `remove ${op.key}`;
  return `insert ${op.key}=${cellsText(op.v)}`;
}

// The kernel's op as the model's, for `after`.
function modelOp(op: SyncOp): Op {
  const path = mPath(op.path);
  const up = [...op.up];
  if (op.kind === "set") return { kind: "set", path, key: op.key, c: op.col as never, v: op.value as never, up };
  if (op.kind === "remove") return { kind: "remove", path, key: op.key, up };
  return { kind: "insert", path, key: op.key, v: (cellsOf(op.node.columns) ?? {}) as never, written: [...op.written] as never, up };
}

// The adapter's result for the `i`th op of the commit out. An insert's
// answer carries its saved row, as the adapter's contract asks.
function commitResult(scope: Scope, s: State, i: number, result: Result): CommitResult {
  const r = resultOf(scope, s, i, result);
  if (r.tag === "unknown") return { status: "unknown", reason: r.reason };
  if (r.tag === "rejected") return { status: "rejected", reason: r.reason };
  const op = s.commit![i].op;
  const { node = op.kind === "insert" ? nodeOf(scope, op.path, op.key, op.v) : undefined, ...rest } = r.answer;
  if (node) return { status: "fulfilled", value: (Object.keys(rest).length ? { node, ...rest } : node) as never };
  return { status: "fulfilled", value: rest as never };
}

// The driver's state as text, to compare two runs.
const stateText = (s: SyncState): string =>
  JSON.stringify(s, (_k, v: unknown) => (v instanceof Map ? undefined : v instanceof Error ? `Error ${v.message}` : v));

// A promise's settlement as text.
const PROMISE_KIND: Record<string, string> = {
  "promise.saved": "saved",
  "promise.failed": "failed",
  "promise.dropped": "dropped",
  "promise.closed": "closed",
};

// ------------------------------------------------------------- the clock

type Timer = { at: number; fn: () => void };
let now = 0;
let timers: Timer[] = [];
const realSet = globalThis.setTimeout;
const realClear = globalThis.clearTimeout;
function fakeTimers(on: boolean): void {
  if (on) {
    now = 0;
    timers = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      const t = { at: now + (ms ?? 0), fn };
      timers.push(t);
      return t;
    }) as never;
    globalThis.clearTimeout = ((t: Timer) => {
      timers = timers.filter((x) => x !== t);
    }) as never;
  } else {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
}

// ------------------------------------------------------------------ a run

type Mode = "later" | "atOnce";
const DEBUG = process.env.DEBUG !== undefined;

class Harness {
  scope: Scope;
  mode: Mode;
  s: State;
  driver: SyncDriver;
  // The events of the run, and the one being handled. An adapter that
  // answers at once reads ahead, and handles the events it answers with.
  trace: Ev[];
  cursor = 0;
  sources = new Map<MPath, { src: LevelSource; seen: LevelState }>();
  // The adapter calls the model's plans made that the driver hasn't yet.
  expected: string[] = [];
  setup = true;
  commit: Later<readonly CommitResult[]> | null = null;
  fetches = new Map<MPath, Later<FetchAnswer>>();
  // The driver's resolveUnknown calls out. It asks again of the ops that go
  // unknown while one is out. The model's `resolved` answers every op out,
  // so the run gives it to the model call by call, as the host answers.
  resolving: { later: Later<readonly Resolution[]>; ids: number[] }[] = [];
  resolveIds: number[] = [];
  // Set while a `resolved` answering several calls is given call by call:
  // the event isn't over, so the adapter answers nothing at once until the
  // last call has its answer. Else an answer at once would come between two
  // halves of one event, which the run that answers later never does.
  splitting = false;
  modelTold: string[] = [];
  hostTold: string[] = [];
  modelPromises: { op: number; settled: string | null }[] = [];
  hostPromises: (string | null)[] = [];
  states: string[] = [];
  // A check that failed inside a call of the driver's, which the driver
  // would take as the adapter's or a listener's error.
  broken: string | null = null;
  // With DEBUG set, what the run did, printed when it fails.
  notes: string[] = [];

  constructor(scope: Scope, mode: Mode, trace: Ev[]) {
    this.scope = scope;
    this.mode = mode;
    this.trace = trace;
    this.s = model.initial(scope);
    const adapter: GridAdapter = {
      rootPath: kPath("") as never,
      level: (path) => {
        const p = mPath(path);
        return {
          fetch: () => ({ request: null, answer: this.guard(() => this.fetch(p)) as never }),
          commit: (ops) => this.guard(() => this.commitCall(path, ops)) as never,
          ...shapeOf(scope, p),
        };
      },
      canHaveChildRows: () => true,
      ...(this.s.resolver ? { resolveUnknown: (ops) => this.guard(() => this.resolveCall(ops)) as never } : {}),
    };
    this.driver = KD.createSyncDriver({
      adapter,
      now: () => now,
      onObserverError: (error) => {
        this.broken ??= error instanceof Error ? error.message : String(error);
      },
    });
    this.driver.onWrite((e) => {
      const key = e.op.kind === "insert" ? (e.kind === "saved" ? (e.draftKey ?? e.op.node.rowKey) : e.op.node.rowKey) : e.op.rowKey;
      this.hostTold.push(`${e.kind} "${mPath(e.path)}" ${e.op.kind} ${key}`);
      if (DEBUG) this.notes.push(`[${this.mode}] host told: ${e.kind} ${key}`);
    });
    for (const p of scope.live) this.open(p);
    this.setup = false;
    this.check();
  }

  // A failure inside a call of the driver's, which the driver would take as
  // the adapter's error, is the run's.
  guard<T>(fn: () => T): T {
    try {
      return fn();
    } catch (error) {
      this.broken ??= error instanceof Error ? (error.stack ?? error.message) : String(error);
      throw error;
    }
  }

  // ------------------------------------------------------------- the model

  step(ev: Event): string[] {
    const r = model.step(this.s, ev, this.scope);
    if (r.violations.length > 0) this.broken ??= `the model's checks fail on ${describeEvent(ev)}: ${r.violations.join("; ")}`;
    this.s = r.s;
    if (DEBUG) this.notes.push(`[${this.mode}] model: ${describeEvent(ev)}\n  ${describePlan(r.plan).join("\n  ")}`);
    return this.read(r.plan);
  }

  // What a plan of the model's tells the host and asks of the adapter.
  read(plan: Step[]): string[] {
    const calls: string[] = [];
    for (const st of plan.filter(model.isGridStep) as GridStep[]) {
      if (st.step === "send") calls.push(`commit "${st.path}" [${st.ids.join(" ")}]`);
      else if (st.step === "fetch") calls.push(`fetch "${st.path}"`);
      else if (st.step === "resolve") {
        const first = this.s.log.find((o) => o.id === st.ids[0])!;
        calls.push(`resolve "${first.op.path}" ${st.ids.length}`);
        this.resolveIds = st.ids;
      } else if (st.step === "emit") this.modelTold.push(`${st.event} "${st.op.path}" ${st.op.kind} ${st.op.key}`);
      else if (st.step === "promise") {
        if (st.rule === "promise.made") this.modelPromises.push({ op: st.id, settled: null });
        else
          for (const p of this.modelPromises)
            if (p.settled === null && p.op === st.id) {
              if (st.rule === "promise.follows") p.op = st.to!;
              else p.settled = PROMISE_KIND[st.rule];
            }
      }
    }
    return calls;
  }

  // ----------------------------------------------------------- the adapter

  // The answers given at once that the driver hasn't handled yet. It
  // handles them once its queue is empty, so the model takes each when the
  // driver's state shows it handled.
  pending: { ev: Event; seen: (st: SyncState) => "handled" | "dropped" | "waiting" }[] = [];

  catchUp(): void {
    while (this.pending.length > 0) {
      const p = this.pending[0];
      const seen = p.seen(this.driver.state());
      if (seen === "waiting") return;
      if (seen === "dropped") {
        this.broken ??= `the driver dropped an answer it was given at once: ${describe(p.ev)}`;
        return;
      }
      this.pending.shift();
      this.expected.push(...this.step(p.ev));
    }
  }

  called(text: string): void {
    if (this.setup) return;
    if (DEBUG) {
      const st = this.driver.state();
      this.notes.push(`[${this.mode}] call: ${text} (clock ${st.clock}, ${st.log.map((o) => `#${o.id} ${o.outcome.tag}`).join(", ")}, out ${JSON.stringify(Object.fromEntries(Object.entries(st.levels).map(([k, l]) => [k, l.out?.sentAt])))}, pending ${this.pending.map((x) => describe(x.ev)).join("; ")}, cursor ${this.cursor})`);
    }
    this.catchUp();
    if (this.expected[0] === text) {
      this.expected.shift();
      return;
    }
    // A refresh the driver planned for itself: the model's `due` whose plan
    // makes this call.
    const m = /^(?:fetch|resolve) "([^"]*)"/.exec(text);
    if (m) {
      for (const why of ["atOnce", "maxWait", "quiet"] as const) {
        const ev: Event = { e: "due", path: m[1], why };
        let r;
        try {
          r = model.step(this.s, ev, this.scope);
        } catch {
          continue;
        }
        const before = this.s;
        this.s = r.s;
        const calls = this.read(r.plan);
        if (calls[0] === text) {
          if (r.violations.length > 0) this.broken ??= `the model's checks fail on the driver's refresh at "${m[1]}": ${r.violations.join("; ")}`;
          if (DEBUG) this.notes.push(`[${this.mode}] model: due ${why} at "${m[1]}"\n  ${describePlan(r.plan).join("\n  ")}`);
          this.expected.unshift(...calls.slice(1));
          return;
        }
        this.s = before;
        this.modelTold.length -= r.plan.filter((st) => st.step === "emit").length;
      }
    }
    this.broken ??= `the driver made a call no plan of the model's made: ${text} (the model expected ${this.expected[0] ?? "none"})`;
    throw new Error(this.broken);
  }

  commitCall(path: string, ops: readonly CommitOp[]): readonly CommitResult[] | PromiseLike<readonly CommitResult[]> {
    const st = this.driver.state();
    const ids = st.log.filter((o) => o.outcome.tag === "inFlight").map((o) => o.id);
    this.called(`commit "${mPath(path)}" [${ids.join(" ")}]`);
    this.checkSent(st, path, ids, ops);
    if (this.mode === "atOnce") {
      const j = this.ahead(
        (ev) => ev.e === "answer",
        (ev) => ev.e === "deliver" && ids.includes(ev.opId),
      );
      if (j !== null) {
        const ev = this.trace[j] as Extract<Event, { e: "answer" }>;
        const results = ev.results.map((r, i) => commitResult(this.scope, this.s, i, r));
        this.pending.push({
          ev,
          seen: (s) => (s.log.some((o) => ids.includes(o.id) && o.outcome.tag === "inFlight") ? "waiting" : "handled"),
        });
        return results;
      }
    }
    this.commit = later();
    return this.commit;
  }

  fetch(p: MPath): FetchAnswer | PromiseLike<FetchAnswer> {
    if (this.setup) {
      const last = this.s.levels[p].last!;
      return rowsOf(this.scope, p, last.rows, last.footer) as never;
    }
    this.called(`fetch "${p}"`);
    // An answer that waits to be handled before this one could make the
    // level due again, and a newer fetch would drop this one's answer. The
    // adapter answers later then.
    if (this.mode === "atOnce" && this.pending.length === 0) {
      const j = this.ahead(
        (ev) => (ev.e === "land" || ev.e === "failFetch") && ev.path === p,
        (ev) => ev.e === "serve" && ev.path === p,
      );
      if (j !== null) {
        const ev = this.trace[j] as Extract<Event, { e: "land" | "failFetch" }>;
        const rows = ev.e === "land" ? this.served(p) : null;
        const sentAt = this.driver.state().levels[kPath(p)]!.out!.sentAt;
        const error = new Error("down");
        this.pending.push({
          ev,
          seen: (s) => {
            const l = s.levels[kPath(p)];
            const phase = l?.phase as { error?: unknown } | undefined;
            if (ev.e === "land" ? l?.last?.sentAt === sentAt : phase?.error === error) return "handled";
            return l?.out?.sentAt === sentAt ? "waiting" : "dropped";
          },
        });
        return rows ?? failed(error);
      }
    }
    const l = later<FetchAnswer>();
    this.fetches.set(p, l);
    return l;
  }

  resolveCall(ops: readonly { path: string; op: CommitOp }[]): readonly Resolution[] | PromiseLike<readonly Resolution[]> {
    this.called(`resolve "${mPath(ops[0].path)}" ${ops.length}`);
    const ids = this.resolveIds;
    const only = (ev: Ev) =>
      ev.e === "resolved" && ev.results.length === ids.length && ev.results.every((r) => ids.includes(r.opId));
    if (this.mode === "atOnce" && this.pending.length === 0 && this.resolving.length === 0) {
      const j = this.ahead(only);
      if (j !== null) {
        const ev = this.trace[j] as Extract<Event, { e: "resolved" }>;
        const out = resolutions(ev, ids);
        this.pending.push({
          ev,
          seen: (s) =>
            s.log.some((o) => ids.includes(o.id) && o.outcome.tag === "unknown" && o.outcome.resolving === "out") ? "waiting" : "handled",
        });
        return out;
      }
    }
    const l = later<readonly Resolution[]>();
    this.resolving.push({ later: l, ids });
    return l;
  }

  // An adapter that answers at once: when the next events are the server
  // handling the request (`on`) and then its answer, the model handles them
  // up to the answer, and the answer is given now. The index of the answer,
  // or null.
  ahead(answers: (ev: Ev) => boolean, on: (ev: Ev) => boolean = () => false): number | null {
    if (this.splitting) return null;
    let j = this.cursor + 1;
    while (j < this.trace.length && on(this.trace[j])) j++;
    if (j >= this.trace.length || !answers(this.trace[j])) return null;
    for (let i = this.cursor + 1; i < j; i++) this.expected.push(...this.step(this.trace[i] as Event));
    this.cursor = j;
    return j;
  }

  served(p: MPath): FetchAnswer {
    const served = this.s.levels[p].out!.served!;
    return rowsOf(this.scope, p, served.rows, served.footer) as never;
  }

  // ------------------------------------------------------------- the user

  open(p: MPath): void {
    const src = KL.createLevelSource(this.driver, kPath(p) as never);
    const entry = { src, seen: src.state() };
    src.subscribe(() => {
      entry.seen = src.state();
    });
    this.sources.set(p, entry);
  }

  handle(ev: Ev): void {
    switch (ev.e) {
      case "tick": {
        if (timers.length === 0) return;
        const t = timers.splice(ev.n % timers.length, 1)[0];
        now = Math.max(now, t.at);
        t.fn();
        return;
      }
      case "serve":
      case "deliver":
      case "other":
      case "lose":
        this.expected.push(...this.step(ev));
        return;
      case "answer": {
        const results = ev.results.map((r, i) => commitResult(this.scope, this.s, i, r));
        this.expected.push(...this.step(ev));
        const l = this.commit;
        this.commit = null;
        l?.resolve(results);
        return;
      }
      case "land": {
        const rows = this.served(ev.path);
        this.expected.push(...this.step(ev));
        this.fetches.get(ev.path)?.resolve(rows);
        return;
      }
      case "failFetch":
        this.expected.push(...this.step(ev));
        this.fetches.get(ev.path)?.reject(new Error("down"));
        return;
      case "resolved": {
        const calls = this.resolving;
        this.resolving = [];
        const asked = calls.flatMap((r) => r.ids);
        if (ev.results.some((r) => !asked.includes(r.opId))) throw new Error("the model resolved an op the driver didn't ask about");
        calls.forEach((r, i) => {
          this.expected.push(...this.step({ e: "resolved", results: ev.results.filter((x) => r.ids.includes(x.opId)) }));
          this.splitting = i < calls.length - 1;
          r.later.resolve(resolutions(ev, r.ids));
        });
        this.splitting = false;
        return;
      }
      case "expand":
        this.expected.push(...this.step(ev));
        this.open(ev.path);
        return;
      case "collapse":
        this.expected.push(...this.step(ev));
        this.sources.get(ev.path)?.src.dispose();
        this.sources.delete(ev.path);
        return;
      case "close":
        this.expected.push(...this.step(ev));
        this.driver.dispose();
        return;
      case "due":
        throw new Error("a due is the driver's to plan");
      default: {
        const kin = input(this.scope, this.s, this.driver.state(), ev)!;
        this.expected.push(...this.step(ev));
        this.driver.input(kin, (steps) => {
          for (const st of steps)
            if (st.step === "promise" && st.rule === "promise.made") {
              const no = this.hostPromises.length;
              this.hostPromises.push(null);
              this.driver.watch(st.id, (settled) => {
                if (this.hostPromises[no] !== null) throw new Error(`the promise of op ${st.id} settled twice`);
                this.hostPromises[no] = settled.kind;
              });
            }
        });
      }
    }
  }

  // ------------------------------------------------------------ the checks

  // A commit the driver sends: its ops are the model's, of one path, no two
  // conflict, and none goes ahead of a queued op it must follow unless that
  // op is held and the sent op covers it.
  checkSent(st: SyncState, path: string, ids: number[], ops: readonly CommitOp[]): void {
    const log = st.log.map((o) => ({ id: o.id, op: modelOp(o.op), outcome: { tag: o.outcome.tag } })) as unknown as MLoggedOp[];
    const ms = { log } as unknown as State;
    const sent = log.filter((o) => ids.includes(o.id));
    const bad = (why: string) => {
      this.broken ??= `the commit to "${mPath(path)}" [${ids.join(" ")}] ${why}`;
      throw new Error(this.broken);
    };
    const want = ids.map((id) => modelOpText(this.s.log.find((o) => o.id === id)!.op)).join(", ");
    const got = ops.map(commitOpText).join(", ");
    if (want !== got) bad(`carries ${got}; the model's ops are ${want}`);
    for (const b of sent) {
      if (b.op.path !== mPath(path)) bad(`holds op ${b.id} of "${b.op.path}"`);
      for (const a of log) {
        if (a === b || !model.after(a, b)) continue;
        if (ids.includes(a.id)) bad(`holds ops ${a.id} and ${b.id}, which conflict`);
        if (a.outcome.tag === "queued" && !(model.held(ms, a) && model.covers(b.op, a.op)))
          bad(`sends op ${b.id} ahead of op ${a.id}, which it must follow`);
      }
    }
  }

  check(): void {
    const fail = (why: string) => {
      throw new Error(why);
    };
    if (this.broken) fail(this.broken);
    this.catchUp();
    if (this.pending.length > 0) fail(`the driver didn't handle the answer it was given at once: ${describe(this.pending[0].ev)}`);
    if (this.expected.length > 0) fail(`the driver didn't make the calls the model's plans made: ${this.expected.join(", ")}`);
    if (!this.s.closed)
      for (const p of Object.keys(this.s.levels)) {
        const mv = model.view(this.s, p);
        const entry = this.sources.get(p);
        if (!mv) continue;
        if (!entry) fail(`level "${p}" is live in the model, and no level source shows it`);
        const st = entry!.src.state();
        if (st !== entry!.seen) fail(`level "${p}" changed what it shows without publishing it`);
        const snap = st.snapshot;
        const draftKind = { draft: "editing", saving: "saving", maybeSaved: "maybeSaved", rejectedDraft: "failed" } as const;
        const mRows = Object.entries(mv)
          .filter(([, r]) => !model.isDraftKind(r.kind))
          .map(([k, r]) => `${k}=${cellsText(r.cells)}`)
          .sort();
        const kRows = snap.nodes.map((n) => `${n.rowKey}=${valText(cellsOf(n.columns))}`).sort();
        if (mRows.join(" ") !== kRows.join(" ")) {
          if (DEBUG) this.notes.push(JSON.stringify(st, (_k, v) => (v instanceof Map ? [...v] : v)), "\nKV:", JSON.stringify(KV.view(this.driver.state(), kPath(p) as never)?.nodes), "\nstate:", stateText(this.driver.state()));
          fail(`level "${p}" shows ${kRows.join(" ")}; the model shows ${mRows.join(" ")}`);
        }
        const mDrafts = Object.entries(mv)
          .filter(([, r]) => model.isDraftKind(r.kind))
          .map(([k, r]) => `${k}=${cellsText(r.cells)}:${draftKind[r.kind as keyof typeof draftKind]}`)
          .sort();
        const kDrafts = (snap.drafts ?? []).map((d) => `${d.rowKey}=${valText(cellsOf(d.columns))}:${d.state.kind}`).sort();
        if (mDrafts.join(" ") !== kDrafts.join(" ")) fail(`level "${p}" shows drafts ${kDrafts.join(" ")}; the model shows ${mDrafts.join(" ")}`);
        for (const key of Object.keys(mv)) {
          for (const c of model.COLS) {
            const mm = model.cellMark(this.s, p, key, c);
            const km = snap.cellWrites?.get(key)?.get(c);
            const mt = !mm ? "none" : mm.kind === "pending" ? "pending" : `${mm.kind} ${mm.v}`;
            const kt = !km ? "none" : km.kind === "pending" ? "pending" : `${km.kind} ${km.value}`;
            if (mt !== kt) fail(`cell ${p}:${key}.${c} is marked ${kt}; the model marks it ${mt}`);
          }
          const mr = model.rowMark(this.s, p, key);
          const mrt = !mr ? "none" : mr.kind === "deleteRejected" ? "rejected" : "unconfirmed";
          const krt = snap.rowWrites?.get(key)?.kind ?? "none";
          if (mrt !== krt) fail(`row ${p}:${key} is marked ${krt}; the model marks it ${mrt}`);
        }
        if (model.footer(this.s, p) !== footerOf(snap.footerRows as never))
          fail(`level "${p}" shows footer ${footerOf(snap.footerRows as never)}; the model shows ${model.footer(this.s, p)}`);
      }
    if (model.unsaved(this.s) !== KV.hasUnsavedWork(this.driver.state()))
      fail(`hasUnsavedWork is ${KV.hasUnsavedWork(this.driver.state())}; the model's answer is ${model.unsaved(this.s)}`);
    if (this.hostTold.join("\n") !== this.modelTold.join("\n"))
      fail(`the host was told:\n    ${this.hostTold.join("\n    ")}\n  the model told it:\n    ${this.modelTold.join("\n    ")}`);
    const mp = this.modelPromises.map((p) => p.settled ?? "unsettled").join(" ");
    const hp = this.hostPromises.map((p) => p ?? "unsettled").join(" ");
    if (mp !== hp) fail(`the host's promises are ${hp || "none"}; the model's are ${mp || "none"}`);
  }

  // The refresh timers, fired in time order until none is left: then no
  // live level the model holds behind its writes, with no editor open, is
  // without a fetch sent after them, or a resolveUnknown call for them.
  catchUpRefreshes(): void {
    for (let i = 0; i < 100 && timers.length > 0 && !this.s.closed; i++) {
      const t = timers.reduce((a, b) => (b.at < a.at ? b : a));
      timers = timers.filter((x) => x !== t);
      now = Math.max(now, t.at);
      t.fn();
      this.check();
    }
    if (this.s.closed) return;
    for (const [p, l] of Object.entries(this.s.levels)) {
      if (!l.live || l.editing) continue;
      const behind = [...model.dirtying(this.s, p), ...model.dueAtOnce(this.s, p)];
      if (behind.length === 0) continue;
      const last = Math.max(...behind.map((o) => model.settledAt(o) ?? 0));
      const asked = behind.every((o) => o.outcome.tag === "unknown" && o.outcome.resolving === "out");
      if (!asked && !(l.out && l.out.sentAt > last))
        throw new Error(`level "${p}" is behind its writes (ops ${behind.map((o) => o.id).join(", ")}), and once every refresh timer fired the driver hadn't fetched it`);
    }
  }

  // Handles the events from the cursor on.
  play(): void {
    for (; this.cursor < this.trace.length; this.cursor++) {
      played++;
      this.handle(this.trace[this.cursor]);
      this.check();
      this.states[this.cursor] = stateText(this.driver.state());
    }
  }
}

function resolutions(ev: Extract<Event, { e: "resolved" }>, ids: number[]): Resolution[] {
  return ids.map((id) => {
    const r = ev.results.find((x) => x.opId === id)?.r ?? "stillUnknown";
    return r === "applied" ? { kind: "applied" } : r === "notApplied" ? { kind: "notApplied", reason: "no" } : { kind: "stillUnknown" };
  });
}

// ------------------------------------------------------------------ the run

const KINDS: Ev["e"][] = [
  "edit", "remove", "removeBranch", "newDraft", "save", "discard", "retry", "keep", "query", "expand", "collapse",
  "close", "fetch", "serve", "land", "deliver", "answer", "lose", "other", "failFetch", "editor", "resolved", "tick",
];

type Run = { h: Harness };
let played = 0;

class Act implements fc.Command<Run, object> {
  kind: Ev["e"];
  n: number;
  scope: Scope;
  constructor(kind: Ev["e"], n: number, scope: Scope) {
    this.kind = kind;
    this.n = n;
    this.scope = scope;
  }
  options(m: Readonly<Run>): Ev[] {
    if (this.kind === "tick") return timers.length > 0 ? [{ e: "tick", n: this.n }] : [];
    const all = model.enabled(m.h.s, this.scope).filter((e) => e.e !== "due");
    const mine = all.filter((e) => e.e === this.kind);
    return mine.length > 0 ? mine : all;
  }
  check(m: Readonly<Run>): boolean {
    return this.options(m).length > 0;
  }
  run(m: Run): void {
    const options = this.options(m);
    m.h.trace.push(options[this.n % options.length]);
    m.h.play();
  }
  toString(): string {
    return `${this.kind}#${this.n}`;
  }
}

function withTrace(h: Harness, error: unknown): Error {
  const lines = h.trace.slice(0, h.cursor + 1).map((e) => `    ${describe(e)}`);
  return new Error(`${DEBUG ? `${h.notes.join("\n")}\n\n` : ""}${error instanceof Error ? error.message : String(error)}\n\n  ${h.mode === "later" ? "trace" : "trace, answered at once"}:\n${lines.join("\n")}`);
}

function check(scope: Scope, numRuns: number, seed: number | undefined): string | null {
  const commands = KINDS.map((k) => fc.nat({ max: 63 }).map((n) => new Act(k, n, scope)));
  const property = fc.property(fc.commands(commands, { maxCommands: 60, size: "max" }), (cmds) => {
    fakeTimers(true);
    try {
      const run: Run = { h: new Harness(scope, "later", []) };
      try {
        fc.modelRun(() => ({ model: run, real: {} }), cmds);
        run.h.catchUpRefreshes();
      } catch (error) {
        throw withTrace(run.h, error);
      }
      // The same events, with an adapter that answers at once.
      const first = run.h;
      fakeTimers(true);
      const again = new Harness(scope, "atOnce", [...first.trace]);
      try {
        again.play();
        again.states.forEach((text, i) => {
          if (text !== first.states[i])
            throw new Error(`after event ${i + 1}, the driver's state differs when the adapter answers at once:\n    later:   ${first.states[i]}\n    at once: ${text}`);
        });
      } catch (error) {
        throw withTrace(again, error);
      }
    } finally {
      fakeTimers(false);
    }
  });
  const out = fc.check(property, { numRuns, ...(seed === undefined ? {} : { seed }) });
  if (!out.failed) return null;
  const err = out.errorInstance;
  return `${err instanceof Error ? err.message : String(err)}\n  (seed ${out.seed})`;
}

// -------------------------------------------------------------------- main

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const numRuns = Number(flag("--runs") ?? 100);
const seedArg = flag("--seed");
const seed = seedArg === undefined ? undefined : Number(seedArg);
const wanted = args.filter((a) => !a.startsWith("--"));
let bad = false;
for (const scope of scopes.filter((s) => wanted.length === 0 || wanted.includes(s.name))) {
  const started = Date.now();
  played = 0;
  const out = check(scope, numRuns, seed);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (out) {
    bad = true;
    console.log(`${scope.name}: FAILED after ${secs}s\n\n${out}\n`);
  } else console.log(`${scope.name}: ${numRuns} runs agree in ${secs}s (${played} events)`);
}

await vite.close();
process.exit(bad ? 1 : 0);
