// Carries out one step of a plan on the kernel's state, and decides
// nothing: ids, epochs and clock stamps are in the step. Returns a new
// state that shares what the step didn't change.

import type { ColId, RowKey } from "../types/identity";
import {
  belowPrefix,
  rowIndex,
  type Clock,
  type Epoch,
  type FetchedRows,
  type LevelRecord,
  type LevelShape,
  type LoggedOp,
  type OpId,
  type Outcome,
  type Path,
  type SyncAnswer,
  type SyncOp,
  type SyncState,
} from "./state";
import type { Ask } from "./view";
import type { Rule } from "./rules";

export type DropReason =
  | "coalesced"
  | "draftEdited"
  | "replaced"
  | "superseded"
  | "notNeeded"
  | "keptServerValue"
  | "retried"
  | "discarded"
  | "nothingToRemove"
  | "disposed";

export type SyncStep =
  // A new op at the back of the log.
  | { readonly step: "make"; readonly rule: Rule; readonly id: OpId; readonly op: SyncOp; readonly outcome: "queued" | "draft"; readonly madeIn: Epoch }
  // The insert's own row takes a value.
  | { readonly step: "editDraft"; readonly rule: Rule; readonly id: OpId; readonly col: ColId; readonly value: unknown }
  // The op leaves its place and goes to the back, queued, under a new id.
  | { readonly step: "requeue"; readonly rule: Rule; readonly id: OpId; readonly newId: OpId; readonly op: SyncOp; readonly madeIn: Epoch; readonly earlier: Clock | null }
  // The op's outcome changes. `at`: the clock the step stamps, when it
  // stamps one.
  | { readonly step: "outcome"; readonly rule: Rule; readonly id: OpId; readonly outcome: Outcome; readonly at?: Clock }
  | { readonly step: "drop"; readonly rule: Rule; readonly id: OpId; readonly reason: DropReason; readonly by: OpId | null }
  // Every op that names the draft's key names its saved key.
  | { readonly step: "rename"; readonly rule: Rule; readonly path: Path; readonly from: RowKey; readonly to: RowKey }
  // A commit goes out. Effect: the adapter's commit endpoint for the path.
  | { readonly step: "send"; readonly rule: Rule; readonly path: Path; readonly ids: readonly OpId[]; readonly at: Clock }
  // The commit in flight is over.
  | { readonly step: "received"; readonly rule: Rule; readonly at: Clock }
  // A fetch goes out, in place of the one before. Effect: the adapter's
  // fetch.
  | { readonly step: "fetch"; readonly rule: Rule; readonly path: Path; readonly at: Clock; readonly load: boolean }
  // The fetch that is out becomes the level's last fetch.
  | { readonly step: "land"; readonly rule: Rule; readonly path: Path; readonly at: Clock; readonly rows: FetchedRows; readonly request: unknown }
  // The fetch that is out failed.
  | { readonly step: "fetchFailed"; readonly rule: Rule; readonly path: Path; readonly at: Clock; readonly error: Error }
  // The unknown ops go to the host's resolveUnknown. Effect: the call.
  | { readonly step: "resolve"; readonly rule: Rule; readonly ids: readonly OpId[]; readonly at: Clock }
  | { readonly step: "query"; readonly rule: Rule; readonly path: Path; readonly epoch: Epoch }
  | { readonly step: "open"; readonly rule: Rule; readonly path: Path; readonly epoch: Epoch; readonly shape: LevelShape }
  | { readonly step: "close"; readonly rule: Rule; readonly path: Path; readonly reopen: boolean }
  | { readonly step: "editor"; readonly rule: Rule; readonly path: Path; readonly open: boolean }
  | { readonly step: "dispose"; readonly rule: Rule }
  // The host is told of a write. Effect: the host's listener.
  // `draftKey`: an insert's key before its answer renamed it.
  | { readonly step: "emit"; readonly rule: Rule; readonly event: "saved"; readonly id: OpId; readonly op: SyncOp; readonly answer: SyncAnswer; readonly draftKey?: RowKey }
  | { readonly step: "emit"; readonly rule: Rule; readonly event: "failed"; readonly id: OpId; readonly op: SyncOp; readonly why: Ask; readonly reason: string }
  // A promise the grid gave the host for an op is made, follows its op into
  // another (`to`), or settles (the rule says how; `reason`: why a dropped
  // op left). Effect: the host's promise.
  | { readonly step: "promise"; readonly rule: Rule; readonly id: OpId; readonly to?: OpId; readonly reason?: DropReason };

function opIndex(s: SyncState, id: OpId): number {
  const i = s.log.findIndex((o) => o.id === id);
  if (i < 0) throw new Error(`sync: a step names op ${id}, which isn't in the log`);
  return i;
}

function withOp(s: SyncState, id: OpId, change: (o: LoggedOp) => LoggedOp): SyncState {
  const i = opIndex(s, id);
  const log = s.log.slice();
  log[i] = Object.freeze(change(log[i]));
  return { ...s, log: Object.freeze(log) };
}

function withLevel(s: SyncState, path: Path, change: (l: LevelRecord) => LevelRecord): SyncState {
  const l = s.levels[path];
  if (!l) throw new Error(`sync: a step names level "${path}", which the data source never opened`);
  return { ...s, levels: Object.freeze({ ...s.levels, [path]: Object.freeze(change(l)) }) };
}

const stamp = (s: SyncState, at: Clock): SyncState => ({ ...s, clock: at });

// Rewrites a path under the row `(path, from)` to sit under `(path, to)`.
function renamePath(q: string, path: Path, from: RowKey, to: RowKey): Path {
  const prefix = belowPrefix(path, from);
  return (q.startsWith(prefix) ? belowPrefix(path, to) + q.slice(prefix.length) : q) as Path;
}

function renameOp(op: SyncOp, path: Path, from: RowKey, to: RowKey): SyncOp {
  const p = renamePath(op.path, path, from, to);
  const key = op.path === path && op.key === from ? to : op.key;
  const up = op.path === path && op.up.includes(from) ? op.up.map((k) => (k === from ? to : k)) : op.up;
  if (p === op.path && key === op.key && up === op.up) return op;
  if (op.kind === "insert") return { ...op, path: p, key, up, node: key === op.node.rowKey ? op.node : { ...op.node, rowKey: key } };
  return { ...op, path: p, key, up };
}

export function apply(s: SyncState, st: SyncStep): SyncState {
  switch (st.step) {
    case "make": {
      const o: LoggedOp = Object.freeze({ id: st.id, op: st.op, madeIn: st.madeIn, outcome: { tag: st.outcome }, earlier: null });
      return { ...s, log: Object.freeze([...s.log, o]), nextOp: st.id + 1 };
    }
    case "editDraft":
      return withOp(s, st.id, (o) => {
        if (o.op.kind !== "insert") throw new Error(`sync: op ${st.id} isn't an insert`);
        const written = o.op.written.includes(st.col) ? o.op.written : [...o.op.written, st.col];
        return { ...o, op: { ...o.op, node: { ...o.op.node, columns: { ...o.op.node.columns, [st.col]: st.value } }, written } };
      });
    case "requeue": {
      const log = s.log.filter((o) => o.id !== st.id);
      log.push(Object.freeze<LoggedOp>({ id: st.newId, op: st.op, madeIn: st.madeIn, outcome: { tag: "queued" }, earlier: st.earlier }));
      return { ...s, log: Object.freeze(log), nextOp: st.newId + 1 };
    }
    case "outcome": {
      const next = withOp(s, st.id, (o) => ({ ...o, outcome: st.outcome }));
      return st.at === undefined ? next : stamp(next, st.at);
    }
    case "drop":
      opIndex(s, st.id);
      return { ...s, log: Object.freeze(s.log.filter((o) => o.id !== st.id)) };
    case "rename": {
      const log = s.log.map((o) => {
        const op = renameOp(o.op, st.path, st.from, st.to);
        return op === o.op ? o : Object.freeze({ ...o, op });
      });
      const levels: Record<string, LevelRecord> = {};
      for (const [p, l] of Object.entries(s.levels)) levels[renamePath(p, st.path, st.from, st.to)] = l;
      return { ...s, log: Object.freeze(log), levels: Object.freeze(levels) };
    }
    case "send": {
      let next: SyncState = s;
      for (const id of st.ids) next = withOp(next, id, (o) => ({ ...o, outcome: { tag: "inFlight" } }));
      return { ...stamp(next, st.at), commit: Object.freeze({ path: st.path, ids: Object.freeze([...st.ids]), sentAt: st.at }) };
    }
    case "received":
      return { ...stamp(s, st.at), commit: null };
    case "fetch": {
      if (s.closed) throw new Error("sync: a fetch was sent after the data source was disposed");
      const next = withLevel(s, st.path, (l) => ({
        ...l,
        out: Object.freeze({ sentAt: st.at, epoch: l.epoch, load: st.load }),
        phase: st.load ? (l.last ? { tag: "refreshing" } : { tag: "initialLoading" }) : l.phase,
      }));
      return stamp(next, st.at);
    }
    case "land": {
      const next = withLevel(s, st.path, (l) => {
        const out = l.out!;
        const prev = l.last;
        const byKey =
          prev && st.rows.change && st.rows.change.from === prev.rows.nodes
            ? rowIndex(st.rows.nodes, prev.byKey.positions)
            : rowIndex(st.rows.nodes, st.rows.positions && (() => st.rows.positions!));
        return {
          ...l,
          last: Object.freeze({ rows: st.rows, epoch: out.epoch, request: st.request, sentAt: out.sentAt, byKey }),
          out: null,
          phase: { tag: "ready" },
        };
      });
      return stamp(next, st.at);
    }
    case "fetchFailed": {
      const next = withLevel(s, st.path, (l) => ({
        ...l,
        out: null,
        phase: l.last ? { tag: "refreshError", error: st.error } : { tag: "initialError", error: st.error },
      }));
      return stamp(next, st.at);
    }
    case "resolve": {
      let next: SyncState = s;
      for (const id of st.ids)
        next = withOp(next, id, (o) => (o.outcome.tag === "unknown" ? { ...o, outcome: { ...o.outcome, resolving: "out" } } : o));
      return stamp(next, st.at);
    }
    case "query":
      return { ...withLevel(s, st.path, (l) => ({ ...l, epoch: st.epoch })), nextEpoch: st.epoch + 1 };
    case "open": {
      const record: LevelRecord = Object.freeze<LevelRecord>({
        live: true,
        epoch: st.epoch,
        last: null,
        out: null,
        phase: { tag: "initialLoading" },
        reopen: false,
        editing: s.levels[st.path]?.editing ?? false,
        shape: st.shape,
      });
      return { ...s, levels: Object.freeze({ ...s.levels, [st.path]: record }), nextEpoch: st.epoch + 1 };
    }
    case "close":
      return withLevel(s, st.path, (l) => ({ ...l, live: false, last: null, out: null, reopen: st.reopen, phase: { tag: "initialLoading" } }));
    case "editor":
      return withLevel(s, st.path, (l) => ({ ...l, editing: st.open }));
    case "dispose":
      return { ...s, closed: true };
    case "emit":
      return s;
    case "promise":
      if (st.rule === "promise.made") return { ...s, promises: [...s.promises, st.id] };
      if (st.rule === "promise.follows") return { ...s, promises: s.promises.map((id) => (id === st.id ? st.to! : id)) };
      return { ...s, promises: s.promises.filter((id) => id !== st.id) };
  }
}
