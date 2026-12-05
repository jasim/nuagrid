// What the grid does with one input: an ordered list of steps, each naming
// the rule that produced it. `plan` holds every rule of ordering, outcomes,
// new rows, refreshes and what the host is told, in the design's four
// phases: what the input does, what follows from the state (to a fixpoint),
// what goes out, and what the host is told. It doesn't change the state it
// is given: each step is carried out on the state the steps before it left.

import type { ColId, RowKey } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import { apply, type DropReason, type SyncStep } from "./apply";
import {
  covers,
  dependents,
  dirtying,
  includedIn,
  insertOn,
  mayHaveLanded,
  needed,
  reaches,
  replaces,
  takeCommit,
} from "./relations";
import type { Rule } from "./rules";
import {
  atOrBelow,
  masterOf,
  rowOf,
  sameRow,
  settledAt,
  type Clock,
  type FetchedRows,
  type LevelShape,
  type LoggedOp,
  type OpId,
  type Path,
  type SyncAnswer,
  type SyncOp,
  type SyncState,
} from "./state";
import { asks, displayed, isDisplayed, isDraftKind, openBelow, sameValue, view } from "./view";

// ------------------------------------------------------------------ inputs

// One op's result, as the driver read it from the adapter's answer.
export type OpResult =
  | { readonly tag: "fulfilled"; readonly answer: SyncAnswer }
  | { readonly tag: "rejected"; readonly reason: string }
  | { readonly tag: "unknown"; readonly reason: string };

export type Resolution =
  | { readonly tag: "applied"; readonly answer: SyncAnswer }
  | { readonly tag: "notApplied"; readonly reason: string }
  | { readonly tag: "stillUnknown" };

export type CellEdit = {
  readonly key: RowKey;
  readonly col: ColId;
  readonly value: unknown;
  // The row's values as the grid last showed them, for a row the view
  // doesn't show now.
  readonly row?: Readonly<Record<ColId, unknown>>;
};

export type SyncInput =
  // The user's actions.
  | { readonly e: "edit"; readonly path: Path; readonly edits: readonly CellEdit[] }
  // `promise`: the host's call returns a promise of the write.
  | { readonly e: "remove"; readonly path: Path; readonly keys: readonly RowKey[]; readonly promise?: boolean }
  | { readonly e: "newDraft"; readonly path: Path; readonly node: TreeNode; readonly atIndex?: number; readonly hostAdded?: boolean }
  | { readonly e: "save"; readonly path: Path; readonly key: RowKey; readonly promise?: boolean }
  | { readonly e: "discard"; readonly path: Path; readonly key: RowKey }
  | { readonly e: "retry"; readonly id: OpId }
  | { readonly e: "keep"; readonly id: OpId }
  // A level's.
  | { readonly e: "open"; readonly path: Path; readonly shape: LevelShape }
  | { readonly e: "close"; readonly path: Path }
  | { readonly e: "query"; readonly path: Path }
  | { readonly e: "refetch"; readonly path: Path; readonly newEpoch?: boolean }
  | { readonly e: "editor"; readonly path: Path; readonly open: boolean }
  // An adapter call that finished.
  | { readonly e: "answered"; readonly results: readonly OpResult[] }
  | { readonly e: "landed"; readonly path: Path; readonly sentAt: Clock; readonly request: unknown; readonly rows: FetchedRows }
  | { readonly e: "fetchFailed"; readonly path: Path; readonly sentAt: Clock; readonly error: Error }
  | { readonly e: "resolved"; readonly results: ReadonlyMap<OpId, Resolution> }
  // A refresh that came due.
  | { readonly e: "due"; readonly path: Path; readonly why: "quiet" | "maxWait" | "atOnce" }
  // The adapter says the rows at a path changed outside the grid.
  | { readonly e: "rowsChanged"; readonly path: Path }
  | { readonly e: "dispose" };

// The data source's settings the planner reads.
export type PlanConfig = {
  // The host can check an unknown op itself (`resolveUnknown`).
  readonly resolver: boolean;
};

const DEFAULT_CONFIG: PlanConfig = { resolver: false };

// ------------------------------------------------------------------- plan

type Ctx = {
  w: SyncState;
  readonly emit: (st: SyncStep) => void;
  readonly config: PlanConfig;
};

export type PlanResult = { readonly steps: readonly SyncStep[]; readonly state: SyncState };

export function plan(s: SyncState, input: SyncInput, config: PlanConfig = DEFAULT_CONFIG): PlanResult {
  const steps: SyncStep[] = [];
  const c: Ctx = {
    w: s,
    config,
    emit: (st) => {
      steps.push(st);
      c.w = apply(c.w, st);
    },
  };
  if (s.closed) return { steps, state: s };
  planInput(c, input);
  planConsequences(c);
  planSchedule(c);
  planNotify(c, s, steps);
  return { steps, state: c.w };
}

// ----------------------------------------------------------- the helpers

// The rows above `key` in the tree at `path`, nearest first, read from the
// rows the level shows and the drafts in the log.
export function upOf(s: SyncState, path: Path, key: RowKey, own?: TreeNode): RowKey[] {
  const field = s.levels[path]?.shape.parentKeyField;
  if (field === undefined) return [];
  const parents = new Map<RowKey, RowKey | null>();
  const note = (n: TreeNode): void => {
    const v = n.columns[field];
    parents.set(n.rowKey, v === null || v === undefined || v === "" ? null : String(v));
  };
  for (const n of s.levels[path]?.last?.rows.nodes ?? []) note(n);
  for (const o of s.log) if (o.op.kind === "insert" && o.op.path === path) note(o.op.node);
  if (own) note(own);
  const out: RowKey[] = [];
  const seen = new Set<RowKey>([key]);
  for (let p = parents.get(key) ?? null; p !== null && !seen.has(p); p = parents.get(p) ?? null) {
    seen.add(p);
    out.push(p);
  }
  return out;
}

function withUp<T extends SyncOp>(s: SyncState, op: T): T {
  return { ...op, up: upOf(s, op.path, op.key, op.kind === "insert" ? op.node : undefined) };
}

const epochOf = (s: SyncState, path: Path): number => s.levels[path]?.epoch ?? 0;

function make(c: Ctx, rule: Rule, made: SyncOp, outcome: "queued" | "draft" = "queued"): OpId {
  const id = c.w.nextOp;
  c.emit({ step: "make", rule, id, op: withUp(c.w, made), outcome, madeIn: epochOf(c.w, made.path) });
  return id;
}

const sendFetch = (c: Ctx, rule: Rule, path: Path, load: boolean): void =>
  c.emit({ step: "fetch", rule, path, at: c.w.clock + 1, load });

function discard(c: Ctx, rule: Rule, ins: LoggedOp, reason: DropReason = "discarded"): void {
  for (const d of dependents(c.w, ins)) c.emit({ step: "drop", rule, id: d.id, reason, by: ins.id });
  c.emit({ step: "drop", rule, id: ins.id, reason, by: null });
}

// The row's values as the grid shows it now, for a set's context.
function shownValues(s: SyncState, path: Path, key: RowKey): Readonly<Record<ColId, unknown>> | undefined {
  return view(s, path)?.byKey.get(key)?.node.columns;
}

function removeRow(c: Ctx, path: Path, key: RowKey): void {
  const ins = insertOn(c.w, { path, key });
  if (ins && ins.outcome.tag !== "answered" && !mayHaveLanded(ins)) {
    discard(c, "remove.discards-draft", ins);
    return;
  }
  make(c, "remove", { kind: "remove", path, key, up: [] });
}

// A fetch showing a draft's key retires its insert as saved.
function retireAsSaved(c: Ctx, rule: Rule, o: LoggedOp, fetched: TreeNode, t: Clock): void {
  c.emit({ step: "outcome", rule, id: o.id, outcome: { tag: "answered", t, answer: { node: fetched }, via: "fetch" } });
  for (const d of dependents(c.w, o))
    if (d.outcome.tag === "refused" && d.outcome.by === "local")
      c.emit({ step: "outcome", rule: "retire.requeue", id: d.id, outcome: { tag: "queued" } });
  if (o.op.kind !== "insert") return;
  const op = o.op;
  for (const col of op.written) {
    if (sameValue(op.node.columns[col], fetched.columns[col])) continue;
    const later = c.w.log.some((x) => x.op.kind === "set" && x.id > o.id && sameRow(x.op, op) && x.op.col === col);
    if (later) continue;
    const row = { ...fetched.columns, [col]: op.node.columns[col] };
    make(c, "retire.resend-edit", { kind: "set", path: op.path, key: op.key, col, value: op.node.columns[col], row, up: [] });
  }
}

// The latest settle of the ops that keep a level dirty.
function lastSettle(s: SyncState, path: Path): Clock {
  return Math.max(0, ...dirtying(s, path).map((o) => settledAt(o)!));
}

// A level due at once: an unknown op no fetch includes, or an insert
// answered under another epoch than the last fetch's.
export function dueAtOnce(s: SyncState, path: Path): LoggedOp[] {
  const l = s.levels[path];
  if (!l || !l.live) return [];
  const epoch = l.last ? l.last.epoch : l.epoch;
  return s.log.filter((o) => {
    if (o.op.path !== path || includedIn(o, l.last)) return false;
    if (o.outcome.tag === "unknown") return o.outcome.resolving !== "out";
    return o.op.kind === "insert" && o.outcome.tag === "answered" && o.madeIn !== epoch;
  });
}

// --------------------------------------------------------- what the input does

function planInput(c: Ctx, ev: SyncInput): void {
  const { emit } = c;
  switch (ev.e) {
    case "edit": {
      for (const e of ev.edits) {
        const w = c.w;
        const ins = insertOn(w, { path: ev.path, key: e.key });
        if (ins && (ins.outcome.tag === "draft" || ins.outcome.tag === "refused")) {
          emit({ step: "editDraft", rule: "edit.draft", id: ins.id, col: e.col, value: e.value });
          for (const o of [...c.w.log])
            if (o.op.kind === "set" && o.outcome.tag === "refused" && sameRow(o.op, ins.op) && o.op.col === e.col)
              emit({ step: "drop", rule: "edit.draft-clears-refused", id: o.id, reason: "draftEdited", by: ins.id });
          continue;
        }
        for (const o of [...w.log])
          if (o.op.kind === "set" && o.outcome.tag === "queued" && o.op.path === ev.path && o.op.key === e.key && o.op.col === e.col)
            emit({ step: "drop", rule: "edit.coalesce", id: o.id, reason: "coalesced", by: c.w.nextOp });
        const shown = shownValues(c.w, ev.path, e.key) ?? e.row ?? {};
        make(c, "edit.set", { kind: "set", path: ev.path, key: e.key, col: e.col, value: e.value, row: { ...shown, [e.col]: e.value }, up: [] });
      }
      return;
    }
    case "retry": {
      const old = c.w.log.find((o) => o.id === ev.id);
      if (!old || old.outcome.tag !== "unknown") return;
      if (old.op.kind === "set") {
        make(c, "retry.set", { ...old.op });
      } else if (old.op.kind === "remove") {
        emit({ step: "drop", rule: "retry.remove", id: old.id, reason: "retried", by: c.w.nextOp });
        make(c, "retry.remove", { ...old.op });
      }
      return;
    }
    case "keep": {
      if (!c.w.log.some((o) => o.id === ev.id)) return;
      emit({ step: "drop", rule: "keep", id: ev.id, reason: "keptServerValue", by: null });
      return;
    }
    case "remove": {
      // A delete of several rows is made deepest row first.
      const depth = (k: RowKey): number => upOf(c.w, ev.path, k).length;
      const keys =
        ev.keys.length <= 1
          ? ev.keys
          : [...ev.keys].sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : a > b ? 1 : 0));
      const from = c.w.nextOp;
      for (const k of keys) removeRow(c, ev.path, k);
      if (ev.promise)
        for (const o of [...c.w.log]) if (o.id >= from && o.op.kind === "remove") emit({ step: "promise", rule: "promise.made", id: o.id });
      return;
    }
    case "newDraft": {
      const written = Object.entries(ev.node.columns)
        .filter(([, v]) => v !== null && v !== undefined && v !== "")
        .map(([col]) => col);
      make(
        c,
        "draft.new",
        {
          kind: "insert",
          path: ev.path,
          key: ev.node.rowKey,
          node: ev.node,
          ...(ev.atIndex === undefined ? {} : { atIndex: ev.atIndex }),
          written,
          ...(ev.hostAdded ? { hostAdded: true } : {}),
          up: [],
        },
        "draft",
      );
      return;
    }
    case "save": {
      const w = c.w;
      const ins = insertOn(w, { path: ev.path, key: ev.key });
      if (!ins || ins.op.kind !== "insert") return;
      // A draft whose insert is on its way isn't saved again; the promise is
      // of that insert.
      if (ins.outcome.tag === "queued" || ins.outcome.tag === "inFlight") {
        if (ev.promise && !w.promises.includes(ins.id)) emit({ step: "promise", rule: "promise.made", id: ins.id });
        return;
      }
      if (ins.outcome.tag === "answered") return;
      const seen = view(w, ev.path)?.byKey.get(ev.key);
      const node = seen && isDraftKind(seen.kind) ? seen.node : ins.op.node;
      const written = [...ins.op.written];
      for (const o of w.log)
        if (o.op.kind === "set" && sameRow(o.op, ins.op) && !written.includes(o.op.col)) written.push(o.op.col);
      const sent: SyncOp = { ...ins.op, node, written };
      const earlier = ins.outcome.tag === "unknown" ? ins.outcome.t : ins.earlier;
      const deps = dependents(w, ins).filter((o) => o.outcome.tag === "queued" || o.outcome.tag === "refused");
      for (const o of [ins, ...deps]) {
        const made = o === ins ? sent : o.op;
        emit({
          step: "requeue",
          rule: o === ins ? "save.insert" : "save.dependent",
          id: o.id,
          newId: c.w.nextOp,
          op: withUp(c.w, made),
          madeIn: epochOf(c.w, made.path),
          earlier: o === ins ? earlier : null,
        });
      }
      if (ev.promise) {
        const saved = insertOn(c.w, { path: ev.path, key: ev.key });
        if (saved) emit({ step: "promise", rule: "promise.made", id: saved.id });
      }
      return;
    }
    case "discard": {
      const ins = insertOn(c.w, { path: ev.path, key: ev.key });
      if (!ins || ins.outcome.tag === "answered") return;
      discard(c, "discard", ins);
      return;
    }
    case "open": {
      const l = c.w.levels[ev.path];
      if (l?.live) return;
      emit({ step: "open", rule: "expand", path: ev.path, epoch: c.w.nextEpoch, shape: ev.shape });
      sendFetch(c, "expand", ev.path, true);
      return;
    }
    case "close": {
      if (!c.w.levels[ev.path]?.live) return;
      emit({ step: "close", rule: "collapse", path: ev.path, reopen: false });
      return;
    }
    case "query": {
      if (!c.w.levels[ev.path]?.live) return;
      emit({ step: "query", rule: "query", path: ev.path, epoch: c.w.nextEpoch });
      sendFetch(c, "query", ev.path, true);
      return;
    }
    case "refetch": {
      if (!c.w.levels[ev.path]?.live) return;
      if (ev.newEpoch) emit({ step: "query", rule: "query", path: ev.path, epoch: c.w.nextEpoch });
      sendFetch(c, ev.newEpoch ? "query" : "refetch", ev.path, true);
      return;
    }
    case "rowsChanged": {
      if (!c.w.levels[ev.path]?.live) return;
      sendFetch(c, "refetch", ev.path, false);
      return;
    }
    case "editor": {
      const l = c.w.levels[ev.path];
      if (!l || l.editing === ev.open) return;
      emit({ step: "editor", rule: "editor", path: ev.path, open: ev.open });
      return;
    }
    case "dispose": {
      emit({ step: "dispose", rule: "close" });
      for (const o of [...c.w.log]) emit({ step: "drop", rule: "close", id: o.id, reason: "disposed", by: null });
      for (const p of Object.keys(c.w.levels) as Path[]) emit({ step: "close", rule: "close", path: p, reopen: false });
      return;
    }
    case "landed": {
      const l = c.w.levels[ev.path];
      // Only the last fetch sent at a level lands.
      if (!l || !l.live || !l.out || l.out.sentAt !== ev.sentAt) return;
      emit({ step: "land", rule: "land", path: ev.path, at: c.w.clock + 1, rows: ev.rows, request: ev.request });
      const f = c.w.levels[ev.path].last!;
      for (const o of [...c.w.log]) {
        if (o.op.path !== ev.path || o.outcome.tag !== "unknown") continue;
        if (!c.w.log.some((x) => x.id === o.id)) continue;
        const t = o.outcome.t;
        const node = f.byKey.get(o.op.key);
        if (o.op.kind === "set" && t < f.sentAt && node && sameValue(node.columns[o.op.col], o.op.value))
          emit({ step: "outcome", rule: "land.confirms-set", id: o.id, outcome: { tag: "answered", t, answer: {}, via: "fetch" } });
        if (o.op.kind === "insert" && node) retireAsSaved(c, "land.retires-insert", o, node, t);
      }
      return;
    }
    case "fetchFailed": {
      const l = c.w.levels[ev.path];
      if (!l || !l.live || !l.out || l.out.sentAt !== ev.sentAt) return;
      emit({ step: "fetchFailed", rule: "fetch.failed", path: ev.path, at: c.w.clock + 1, error: ev.error });
      return;
    }
    case "due": {
      const l = c.w.levels[ev.path];
      if (!l || !l.live || l.editing) return;
      // A fetch of the level sent after its last settle will clear it.
      if (l.out && l.out.sentAt > lastSettle(c.w, ev.path)) return;
      if (ev.why === "atOnce") {
        const ops = dueAtOnce(c.w, ev.path);
        if (ops.length === 0) return;
        const ask = c.config.resolver ? ops.filter((o) => o.outcome.tag === "unknown" && o.outcome.resolving === undefined) : [];
        if (ask.length > 0 && ask.length === ops.length) {
          emit({ step: "resolve", rule: "resolve.ask", ids: ask.map((o) => o.id), at: c.w.clock + 1 });
          return;
        }
        sendFetch(c, "refresh.at-once", ev.path, false);
        return;
      }
      const dirtyOps = dirtying(c.w, ev.path);
      if (dirtyOps.length === 0) return;
      if (ev.why === "quiet") {
        const busy = c.w.log.some(
          (o) => (o.outcome.tag === "queued" || o.outcome.tag === "inFlight") && reaches(c.w, o).includes(ev.path),
        );
        if (busy) return;
        sendFetch(c, "refresh.quiet", ev.path, false);
        return;
      }
      sendFetch(c, "refresh.max-wait", ev.path, false);
      return;
    }
    case "answered": {
      const commit = c.w.commit;
      if (!commit) return;
      const t = c.w.clock + 1;
      emit({ step: "received", rule: "answer.received", at: t });
      commit.ids.forEach((id, i) => {
        const res: OpResult = ev.results[i] ?? { tag: "unknown", reason: "the commit returned no result for this op" };
        const o = c.w.log.find((x) => x.id === id);
        if (!o) return; // left the log while its request was out
        if (res.tag === "fulfilled") {
          emit({ step: "outcome", rule: "answer.fulfilled", id: o.id, outcome: { tag: "answered", t, answer: res.answer, via: "server" } });
          const saved = res.answer.node?.rowKey;
          if (o.op.kind === "insert" && saved !== undefined && saved !== o.op.key)
            emit({ step: "rename", rule: "answer.fulfilled", path: o.op.path, from: o.op.key, to: saved });
          return;
        }
        if (res.tag === "unknown") {
          emit({ step: "outcome", rule: "answer.unknown", id: o.id, outcome: { tag: "unknown", t, reason: res.reason } });
          return;
        }
        if (o.op.kind === "insert" && o.earlier !== null) {
          emit({ step: "outcome", rule: "insert.refused-again", id: o.id, outcome: { tag: "unknown", t, reason: res.reason, refused: res.reason } });
        } else if (o.op.kind === "insert" && dependents(c.w, o).some((d) => d.op.kind === "remove" && sameRow(d.op, o.op))) {
          discard(c, "insert.refused-nothing-to-remove", o, "nothingToRemove");
        } else {
          emit({ step: "outcome", rule: "answer.refused", id: o.id, outcome: { tag: "refused", by: "server", reason: res.reason } });
          if (o.op.kind === "insert")
            for (const d of dependents(c.w, o))
              if (d.outcome.tag === "queued")
                emit({ step: "outcome", rule: "insert.local-refusal", id: d.id, outcome: { tag: "refused", by: "local", reason: res.reason } });
        }
      });
      return;
    }
    case "resolved": {
      const t = c.w.clock + 1;
      let stamped = false;
      for (const [id, r] of ev.results) {
        const o = c.w.log.find((x) => x.id === id);
        if (!o || o.outcome.tag !== "unknown" || o.outcome.resolving !== "out") continue;
        const at = stamped ? undefined : t;
        stamped = true;
        if (r.tag === "applied")
          emit({ step: "outcome", rule: "resolve.applied", id, outcome: { tag: "answered", t, answer: r.answer, via: "fetch" }, ...(at ? { at } : {}) });
        else if (r.tag === "notApplied" && o.op.kind === "insert") {
          // An insert the host says wasn't applied is refused as the server's
          // no would refuse it, with what follows from that.
          if (o.earlier !== null)
            emit({
              step: "outcome",
              rule: "resolve.not-applied",
              id,
              outcome: { tag: "unknown", t: o.outcome.t, reason: o.outcome.reason, refused: r.reason, resolving: "done" },
              ...(at ? { at } : {}),
            });
          else if (dependents(c.w, o).some((d) => d.op.kind === "remove" && sameRow(d.op, o.op))) {
            if (at) stamped = false;
            discard(c, "insert.refused-nothing-to-remove", o, "nothingToRemove");
          } else {
            emit({ step: "outcome", rule: "resolve.not-applied", id, outcome: { tag: "refused", by: "server", reason: r.reason }, ...(at ? { at } : {}) });
            for (const d of dependents(c.w, o))
              if (d.outcome.tag === "queued")
                emit({ step: "outcome", rule: "insert.local-refusal", id: d.id, outcome: { tag: "refused", by: "local", reason: r.reason } });
          }
        } else if (r.tag === "notApplied")
          emit({ step: "outcome", rule: "resolve.not-applied", id, outcome: { tag: "refused", by: "server", reason: r.reason }, ...(at ? { at } : {}) });
        else emit({ step: "outcome", rule: "resolve.unknown", id, outcome: { ...o.outcome, resolving: "done" }, ...(at ? { at } : {}) });
      }
      return;
    }
  }
}

// ------------------------------------------------- what follows from the state

// The grid's own remove has the row out of view.
function removedByGrid(s: SyncState, path: Path, key: RowKey): boolean {
  const r = { path, key, up: upOf(s, path, key) };
  return s.log.some(
    (o) =>
      o.op.kind === "remove" &&
      o.outcome.tag !== "refused" &&
      atOrBelow(r, rowOf(o.op)) &&
      !includedIn(o, s.levels[o.op.path]?.last ?? null),
  );
}

function masterShown(s: SyncState, path: Path): boolean {
  const m = masterOf(path);
  const r = m ? displayed(s, m.path)?.byKey.get(m.key) : undefined;
  return r !== undefined && !isDraftKind(r.kind);
}

const CONSEQUENCES: ((c: Ctx) => boolean)[] = [
  function retireRefusedInsert(c) {
    const w = c.w;
    const found = w.log.find(
      (o) => o.op.kind === "insert" && o.outcome.tag === "refused" && w.levels[o.op.path]?.last?.byKey.has(o.op.key),
    );
    if (!found) return false;
    retireAsSaved(c, "retire.refused-insert", found, w.levels[found.op.path].last!.byKey.get(found.op.key)!, w.clock);
    return true;
  },
  function supersede(c) {
    const w = c.w;
    for (const y of w.log) {
      if (y.outcome.tag !== "answered") continue;
      const victim = w.log.find((x) => x.id < y.id && covers(y.op, x.op));
      if (!victim) continue;
      c.emit({ step: "drop", rule: "supersede", id: victim.id, reason: "superseded", by: y.id });
      return true;
    }
    return false;
  },
  function replace(c) {
    const w = c.w;
    for (const x of w.log) {
      const y = w.log.find((later) => replaces(later, x));
      if (!y) continue;
      c.emit({ step: "drop", rule: "replace", id: x.id, reason: "replaced", by: y.id });
      return true;
    }
    return false;
  },
  function release(c) {
    const done = c.w.log.find((o) => o.outcome.tag === "answered" && !needed(c.w, o));
    if (!done) return false;
    c.emit({ step: "drop", rule: "release", id: done.id, reason: "notNeeded", by: null });
    return true;
  },
  function levels(c) {
    let changed = false;
    for (const p of Object.keys(c.w.levels) as Path[]) {
      const m = masterOf(p);
      const l = c.w.levels[p];
      if (!m || !l) continue;
      // A level whose master's level isn't live can't be judged: a data
      // source may open a detail level before its parent.
      if (l.live && c.w.levels[m.path]?.live && !isDisplayed(c.w, p)) {
        c.emit({ step: "close", rule: "level.closes", path: p, reopen: removedByGrid(c.w, m.path, m.key) });
        changed = true;
      } else if (!l.live && l.reopen && masterShown(c.w, p)) {
        c.emit({ step: "open", rule: "level.reopens", path: p, epoch: c.w.nextEpoch, shape: l.shape });
        sendFetch(c, "level.reopens", p, true);
        changed = true;
      }
    }
    return changed;
  },
];

function planConsequences(c: Ctx): void {
  if (c.w.closed) return;
  for (let guard = 0; CONSEQUENCES.some((rule) => rule(c)); guard++)
    if (guard > 10000) throw new Error("sync: the consequences of an input didn't reach a fixpoint");
}

// --------------------------------------------------------- what goes out

function planSchedule(c: Ctx): void {
  if (c.w.commit !== null || c.w.closed) return;
  const ops = takeCommit(c.w);
  if (ops.length > 0)
    c.emit({ step: "send", rule: "commit.next", path: ops[0].op.path, ids: ops.map((o) => o.id), at: c.w.clock + 1 });
}

// --------------------------------------------------- what the host is told

function planNotify(c: Ctx, before: SyncState, planned: SyncStep[]): void {
  if (before.closed) return;
  if (!c.w.closed) planEvents(c, before, planned);
  planPromises(c, before, [...planned]);
}

function planEvents(c: Ctx, before: SyncState, planned: SyncStep[]): void {
  for (const st of [...planned]) {
    if (st.step !== "outcome" || st.outcome.tag !== "answered") continue;
    const o = c.w.log.find((x) => x.id === st.id) ?? before.log.find((x) => x.id === st.id);
    if (!o) continue;
    const was = before.log.find((x) => x.id === st.id);
    const draftKey = was?.op.kind === "insert" ? was.op.key : undefined;
    c.emit({
      step: "emit",
      rule: "host.saved",
      event: "saved",
      id: o.id,
      op: o.op,
      answer: st.outcome.answer,
      ...(draftKey !== undefined ? { draftKey } : {}),
    });
  }
  for (const o of c.w.log) {
    const why = asks(c.w, o);
    if (why === null) continue;
    const was = before.log.find((x) => x.id === o.id);
    if (was && asks(before, was) !== null) continue;
    c.emit({ step: "emit", rule: "host.failed", event: "failed", id: o.id, op: o.op, why, reason: reasonOf(o) });
  }
}

// The promises the grid gave the host for its saves and removes, read off
// the plan in order, once the host's events are planned. A promise follows
// its op through a save again, and into a newer op of the same kind on the
// same cell or row that takes its place. It settles on the host's event
// for its op, saved or failed, and a saved event wins over the op leaving
// the log in the same plan. Otherwise it settles as dropped when its op
// leaves the log, and as closed when the data source is disposed.
function planPromises(c: Ctx, before: SyncState, planned: readonly SyncStep[]): void {
  const live = new Set(before.promises);
  const answered = new Set<OpId>();
  const opOf = (id: OpId): SyncOp | undefined =>
    (c.w.log.find((x) => x.id === id) ?? before.log.find((x) => x.id === id))?.op;
  for (const st of planned) {
    switch (st.step) {
      case "promise":
        if (st.rule === "promise.made") live.add(st.id);
        break;
      case "outcome":
        if (st.outcome.tag === "answered") answered.add(st.id);
        break;
      case "requeue":
        if (!live.has(st.id)) break;
        c.emit({ step: "promise", rule: "promise.follows", id: st.id, to: st.newId });
        live.delete(st.id);
        live.add(st.newId);
        break;
      case "dispose":
        for (const id of live) c.emit({ step: "promise", rule: "promise.closed", id });
        live.clear();
        break;
      case "drop": {
        if (!live.has(st.id) || answered.has(st.id)) break;
        const op = opOf(st.id);
        const by = st.by === null ? undefined : opOf(st.by);
        live.delete(st.id);
        if (op && by && st.by !== null && sameWork(op, by)) {
          c.emit({ step: "promise", rule: "promise.follows", id: st.id, to: st.by });
          live.add(st.by);
        } else c.emit({ step: "promise", rule: "promise.dropped", id: st.id, reason: st.reason });
        break;
      }
      case "emit":
        if (!live.has(st.id)) break;
        c.emit({ step: "promise", rule: st.event === "saved" ? "promise.saved" : "promise.failed", id: st.id });
        live.delete(st.id);
        break;
      default:
        break;
    }
  }
}

// `b` does what `a` did: a set to the same cell, an insert of the same row,
// or a remove of the same row or a row above it, which deletes it too.
const sameWork = (a: SyncOp, b: SyncOp): boolean => {
  if (a.kind === "remove") return b.kind === "remove" && atOrBelow(rowOf(a), rowOf(b));
  return a.kind === b.kind && a.path === b.path && a.key === b.key && (a.kind !== "set" || (b.kind === "set" && a.col === b.col));
};

function reasonOf(o: LoggedOp): string {
  const out = o.outcome;
  if (out.tag === "refused") return out.reason;
  if (out.tag === "unknown") return out.refused ?? "the grid couldn't confirm the write";
  return "";
}

export { openBelow };
