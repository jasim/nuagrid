// Reader for the async-truth rules (properties/async-truth.ts): one cell,
// `asyncTruth`, which follows the fake REST server's ledger
// (`window.__nuagridFixtureServer`, src/sources/server-store.ts) as calls
// arrive and are answered, and holds the evidence for three rules, the
// moments the async-truth actions (lib/async-actions.ts) wait for, and the
// race shapes the reach rules count. Without the server view
// (`source=memory`) it reports `rest: false` and every list is empty.
//
// What it follows. Only the grid's own calls (`origin: "grid"`): fetches,
// cell writes, inserts and deletes. Each read takes the ledger entries that
// arrived or were answered since the last read (`ledger(since)`), keeps the
// recent ones (and every one still pending) in page memory, and starts
// again for each server instance (a remount builds a new one).
//
// Moments (open now): `openMoments`, read live from the ledger, is the one
// definition of a moment (see its doc). The cell reports them
// (`writePending`, `fetchPending`, `insertPending`) for the generators, and
// the action handlers call the same function in the page to check the
// moment again. `racing` (`racingNow`) lets the spec hold the rest of its
// mix back until a race has settled.
//
// Race shapes (counted once per call, cumulative per server):
// - `overlaps`: a grid write arrived while another grid write to the same
//   cell was still unanswered (two writes to one cell in flight; R5 needs it).
// - `r3`: a grid fetch the server read before it took in a grid insert to
//   the same level, answered after that insert was answered (stored). The
//   grid applies the fetch's rows after it has added the inserted row (R3,
//   insert half).
// - `r3Delete`: a grid fetch the server read before it took in a grid
//   delete on the same level, answered with the deleted row's key after
//   the delete was answered (stored). The grid applies the fetch's rows
//   after it has removed the row (R3, delete half).
// - `r4`: a grid fetch answered with the key of a grid insert to the same
//   level that the server took in before the fetch read and had not
//   answered yet: the grid gets the row from the fetch before the insert's
//   answer (R4).
// `racedLevels` names the server level keys of the latest shapes counted
// (the last 5 distinct ones, latest first), so a reach rule can ask whether
// the settled rules compared the level that raced (`comparedLevels`,
// extract/server-truth.ts).
//
// Rule evidence:
// - Inserts (`insertOutcomeMatchesServer`; the adapter's answers only, so not
//   a refusal the grid makes itself, such as R4's). The insert log
//   (`window.__nuagridFixtureInserts`, src/insert-log.ts) records every
//   insert that reaches the adapter's commit, and what the adapter answered.
//   It records an insert and calls the adapter in one task, and the
//   adapter's `commitEach` calls the server's `insertNode` in that task
//   (src/sources/rest.ts), so the k-th insert-log record of a row key on a
//   level is the k-th grid insert of that key in the ledger. Records and
//   ledger entries are paired by key, not by the order of the saves: an
//   insert the grid drops unsent at closing reaches neither. Each server is paired with the records of the inserts sent to it
//   (the record's `serverGen` stamp equal to the server's `gen()`), from
//   every runtime that used it (a StrictMode trial's on a shared source
//   included). `refusedStored` lists records
//   reported refused whose ledger insert the server stored (outcome
//   `stored`). Both records are final once set, so no window is needed. A
//   rejection the grid gives the host at closing (`DataSourceClosedError`)
//   is no record: the insert log sees only what the adapter answered.
// - Keys (`serverOneRowPerKey`). On every level the grid called on this
//   server, the stored rows (`rows(levelKey)`) hold no row key twice
//   (`duplicateKeys`).
// - Retired servers. A remount builds a new server (src/sources/rest.ts),
//   while the old one still holds the inserts the unmounted grid left in
//   flight (a draft saving when its runtime was disposed: closing drops
//   what isn't sent, but a request already out still reaches the server).
//   The reader keeps following the last `RETIRED` servers it replaced,
//   through the view object it held, and judges both rules there too, each
//   against the insert-log records sent to it, until every grid insert it
//   took is answered and every such record is final. `forgottenChecked`
//   counts the refused records judged while their runtime (the record's
//   `runtime` stamp) was no longer the current one (`currentRuntimeId`,
//   extract/lifecycle.ts: disposed, or replaced).
// - Host events on sets (`reconcileMatchesLedger`). The transport hands a
//   call's answer to the grid in the task it closes the ledger entry in
//   (`close`, src/sources/rest.ts), and the grid tells the host `saved` or
//   `failed` in the task it handles the commit's answer, once its levels
//   have published. Listeners on the runtime's public `on("saved")` and
//   `on("failed")` (installed once per runtime by this reader) read the
//   server's clock at that moment and match each event on a set (`op.kind`
//   "set") to the grid write to the same level, row and column, with the
//   op's value, answered last at or before that tick: exactly the write
//   whose answer the grid is handling (a replaced write fires nothing; the
//   grid never has two commits out at once, one per data source). A
//   `saved` event is one the server did not refuse, and a `failed` event
//   marked `rejected` is one the server answered with an error, which the
//   ledger calls `refused` (`LedgerOutcome`, server-store.ts). A set the
//   grid refused itself (under a refused insert) fires nothing.
//   `reconcileBad` lists the events that break this or match no answered
//   write. The debug bridge's `events()` log has the same events, but with
//   no clock, so an event there cannot be tied to one ledger entry without
//   guessing; hence the listeners.
//
// Never throws (errors go to the action log); lists hold at most 5 items.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import type { LedgerEntry, StoredRow } from "../../src/sources/server-store.ts";
import type { InsertRecord } from "../../src/insert-log-view.ts";
import { pageActionLog } from "../lib/custom.ts";
import { sameValue } from "../lib/values.ts";
import { readableRuntime } from "./debug.ts";
import { currentRuntimeId } from "./lifecycle.ts";

const KEY = "__nuagridSpecAsyncTruth";
const RECONCILE_KEY = "__nuagridSpecAsyncReconcile";
const RETIRED_KEY = "__nuagridSpecAsyncRetired";
const MAX = 5;
/** Replaced servers followed at most (see the header). */
const RETIRED = 5;
/** Answered entries kept in page memory beyond the pending ones. */
const KEEP = 300;

export type PendingCell = { path: string; rowKey: string; colId: string; value: unknown };

export type AsyncTruth = {
  /** The server view is present (`source=rest`). */
  rest: boolean;
  gen: number;
  /** Cells whose grid write is an open moment (`openMoments`), latest arrival first (at most 5). */
  writePending: PendingCell[];
  /** Grid paths of registered levels with a grid fetch, or insert, that is an open moment. */
  fetchPending: string[];
  insertPending: string[];
  /** Two grid calls to one level are in flight (`racingNow`). */
  racing: boolean;
  /** Race shapes seen on this server (see the header). */
  overlaps: number;
  r3: number;
  r3Delete: number;
  r4: number;
  /** Server level keys of the latest race shapes counted, latest first (at most 5, distinct). */
  racedLevels: string[];
  /**
   * Insert-log records reported refused that the server stored. This and the
   * three counts below sum the current server and the retired servers still
   * followed: a retired server's share leaves once it settles.
   */
  refusedStored: string[];
  refusedStoredCount: number;
  /** Refused insert-log records matched to their ledger insert (any outcome). */
  refusedChecked: number;
  /** Of those, the ones judged while their runtime was no longer the current one (`currentRuntimeId`). */
  forgottenChecked: number;
  /** Row keys stored twice at one level: "levelKey rowKey". */
  duplicateKeys: string[];
  /** Reconcile events that do not match the ledger (page lifetime). */
  reconcileBad: string[];
  reconcileBadCount: number;
  /** Reconcile events matched to their write (page lifetime). */
  reconcileMatched: number;
};

/** An empty cell with lists and records of its own, so no read shares one with another. */
function emptyAsyncTruth(): AsyncTruth {
  return {
    rest: false, gen: 0, writePending: [], fetchPending: [], insertPending: [], racing: false, overlaps: 0, r3: 0, r3Delete: 0, r4: 0,
    racedLevels: [], refusedStored: [], refusedStoredCount: 0, refusedChecked: 0, forgottenChecked: 0, duplicateKeys: [], reconcileBad: [],
    reconcileBadCount: 0, reconcileMatched: 0,
  };
}

export type Server = {
  gen(): number;
  tick(): number;
  ledger(since: number): LedgerEntry[];
  levelKey(path: string): string;
  rows(levelKey: string): StoredRow[] | null;
};
type RuntimeLike = {
  registeredLevels(): ReadonlyArray<{ path: string }>;
  on(event: "saved" | "failed", listener: (payload: WriteEventLike) => void): () => void;
};
/** The runtime's `saved` and `failed` payloads, as far as this reader reads them. */
type WriteEventLike = {
  path: string;
  op: { kind: string; rowKey?: unknown; colId?: unknown; value?: unknown };
  mark?: string;
};
type Host = { runtime(): RuntimeLike | null };

type Mem = {
  view: unknown;
  since: number;
  /** Followed grid entries by arrival. */
  entries: Record<number, LedgerEntry>;
  fetchDone: Record<number, true>;
  overlaps: number;
  r3: number;
  r3Delete: number;
  r4: number;
  raced: string[];
  /** Per "levelKey\nrowKey", the arrivals of its grid inserts in order, and each insert's outcome by arrival (never dropped). */
  insertArrivals: Record<string, number[]>;
  insertOutcome: Record<number, string>;
  /** Every level key the grid called on this server. */
  levels: Record<string, true>;
  /** Insert-log seq → its ordinal among the records of its key; judged seqs. */
  logOrdinal: Record<number, number>;
  logCount: Record<string, number>;
  judged: Record<number, true>;
  refusedStored: string[];
  refusedStoredCount: number;
  refusedChecked: number;
  forgottenChecked: number;
};

type Reconcile = { runtime: unknown; bad: string[]; badCount: number; matched: number };

/** One open moment: a grid call of `kind` the server has not answered, on the registered level at `path`. */
export type OpenCall = { kind: string; path: string; rowKey: string; colId: string; value: unknown; arrival: number };

function push(list: string[], item: string): void {
  if (list.length < MAX) list.push(item);
}

/** Notes a race shape on a level: first in `raced`, which keeps the last MAX distinct. */
function raced(mem: Mem, levelKey: string): void {
  const at = mem.raced.indexOf(levelKey);
  if (at >= 0) mem.raced.splice(at, 1);
  mem.raced.unshift(levelKey);
  if (mem.raced.length > MAX) mem.raced.pop();
}

function cellOf(e: { levelKey: string; rowKey: unknown; colId: unknown }): string {
  return e.levelKey + "\n" + String(e.rowKey) + "\n" + String(e.colId);
}

/**
 * The open moments, live, latest arrival first: each a grid call on a
 * registered level the server has not answered, of one of these kinds:
 * - a fetch or a write that is lone: no other grid call to its level (a
 *   delete included) was in flight when it arrived, and none has arrived
 *   since;
 * - an insert to whose level no other grid call has arrived since it did
 *   (one that arrived while a fetch was in flight counts, so a row created
 *   on a fetch moment is offered its refetch: race R4).
 * A grid call to the level, a disruptor's included, closes the moment, and
 * a call that arrived while another was in flight never opens a fetch or
 * write moment, so the longest chain is a fetch, a create on it, a refetch
 * on that insert. Without that, creates and refetches fed each other for
 * the whole run and the grid never applied a fetch (batch 7). An
 * out-of-band change is not a grid call and closes nothing, so
 * `async:outside-write-pending` can land on one write moment more than
 * once. The one definition the cell and the action handlers share.
 */
export function openMoments(server: Server, runtime: { registeredLevels(): ReadonlyArray<{ path: string }> }): OpenCall[] {
  const pathOf: Record<string, string> = {};
  for (const level of runtime.registeredLevels()) pathOf[server.levelKey(level.path)] = level.path;
  const grid: LedgerEntry[] = [];
  for (const e of server.ledger(0)) if (e.origin === "grid") grid.push(e);
  const out: OpenCall[] = [];
  for (const e of grid) {
    if (e.answer !== null || e.kind === "delete") continue;
    const path = pathOf[e.levelKey];
    if (path === undefined) continue;
    let open = true;
    for (const o of grid) {
      if (o === e || o.levelKey !== e.levelKey) continue;
      if (o.arrival > e.arrival) open = false;
      else if (e.kind !== "insert" && (o.answer === null || o.answer > e.arrival)) open = false;
    }
    if (!open) continue;
    out.push({ kind: e.kind, path, rowKey: String(e.rowKey), colId: String(e.colId), value: e.value, arrival: e.arrival });
  }
  out.sort((a, b) => b.arrival - a.arrival);
  return out;
}

/**
 * A race in flight: two grid calls to one level the server has not both
 * answered. Any level, registered or not, as the quiet gate counts every
 * call in flight: it exists so that a race settles into a quiet state.
 */
function racingNow(server: Server): boolean {
  const pending: Record<string, true> = {};
  for (const e of server.ledger(0)) {
    if (e.origin !== "grid" || e.answer !== null) continue;
    if (pending[e.levelKey]) return true;
    pending[e.levelKey] = true;
  }
  return false;
}

export const asyncTruth = extract((state: State): JSON => {
  try {
    return compute(state.window) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor asyncTruth: " + String(e));
    } catch {
      // nothing left to do
    }
    return emptyAsyncTruth() as unknown as JSON;
  }
});

function newMem(server: Server): Mem {
  return {
    view: server, since: 0, entries: {}, fetchDone: {},
    overlaps: 0, r3: 0, r3Delete: 0, r4: 0, raced: [], insertArrivals: {}, insertOutcome: {}, levels: {},
    logOrdinal: {}, logCount: {}, judged: {}, refusedStored: [], refusedStoredCount: 0, refusedChecked: 0, forgottenChecked: 0,
  };
}

function compute(window: Window): AsyncTruth {
  const w = window as unknown as Record<string, unknown>;
  const server = w.__nuagridFixtureServer as Server | undefined;
  const host = w.__nuagridHost as Host | undefined;
  const inserts = window.__nuagridFixtureInserts;
  if (!server || typeof server.ledger !== "function" || !host) return emptyAsyncTruth();
  // Without a readable runtime (none, disposed or faulted): no moments and
  // no listener.
  const runtime = readableRuntime<RuntimeLike>(window).runtime;
  if (runtime) tapReconcile(window, runtime);
  const current = currentRuntimeId(window);

  const retired = (w[RETIRED_KEY] ??= []) as Mem[];
  let m = w[KEY] as Mem | undefined;
  if (!m || m.view !== server) {
    if (m) {
      retired.push(m);
      if (retired.length > RETIRED) retired.shift();
    }
    m = newMem(server);
    w[KEY] = m;
  }
  const mem = m;
  follow(mem, server);

  // Moments open now.
  const out: AsyncTruth = { ...emptyAsyncTruth(), rest: true, gen: server.gen(), racing: racingNow(server) };
  for (const c of runtime ? openMoments(server, runtime) : []) {
    if (c.kind === "write" && out.writePending.length < MAX) out.writePending.push({ path: c.path, rowKey: c.rowKey, colId: c.colId, value: c.value });
    if (c.kind === "fetch" && out.fetchPending.indexOf(c.path) < 0) out.fetchPending.push(c.path);
    if (c.kind === "insert" && out.insertPending.indexOf(c.path) < 0) out.insertPending.push(c.path);
  }
  out.overlaps = mem.overlaps;
  out.r3 = mem.r3;
  out.r3Delete = mem.r3Delete;
  out.r4 = mem.r4;
  out.racedLevels = mem.raced.slice();

  // Inserts and keys on the current server, then on each retired one.
  const records = inserts ? inserts.all() : [];
  judgeInserts(mem, server, records, current);
  duplicateKeys(mem, server, "", out.duplicateKeys);
  const tally = (x: Mem) => {
    for (const item of x.refusedStored) push(out.refusedStored, item);
    out.refusedStoredCount += x.refusedStoredCount;
    out.refusedChecked += x.refusedChecked;
    out.forgottenChecked += x.forgottenChecked;
  };
  tally(mem);
  for (let i = 0; i < retired.length; i++) {
    const old = retired[i]!;
    const view = old.view as Server;
    follow(old, view);
    judgeInserts(old, view, records, current);
    duplicateKeys(old, view, " (server #" + view.gen() + ")", out.duplicateKeys);
    tally(old);
    if (settled(old, view, records)) {
      retired.splice(i, 1);
      i--;
    }
  }

  const rec = reconcileMemory(window);
  out.reconcileBad = rec.bad.slice();
  out.reconcileBadCount = rec.badCount;
  out.reconcileMatched = rec.matched;
  return out;
}

/** Follows a server's ledger: merges what arrived or was answered since the last read, and counts the race shapes. */
function follow(mem: Mem, server: Server): void {
  const tick = server.tick();
  const fresh = server.ledger(mem.since).filter((e) => e.origin === "grid");
  fresh.sort((a, b) => a.arrival - b.arrival);
  for (const e of fresh) {
    const first = !(e.arrival in mem.entries);
    mem.entries[e.arrival] = e;
    mem.levels[e.levelKey] = true;
    if (e.kind === "insert") mem.insertOutcome[e.arrival] = e.outcome;
    if (!first) continue;
    if (e.kind === "write") {
      const cell = cellOf(e);
      for (const k of Object.keys(mem.entries)) {
        const o = mem.entries[Number(k)]!;
        if (o.kind !== "write" || o.arrival >= e.arrival || cellOf(o) !== cell) continue;
        if (o.answer === null || o.answer > e.arrival) {
          mem.overlaps++;
          raced(mem, e.levelKey);
          break;
        }
      }
    } else if (e.kind === "insert") {
      const key = e.levelKey + "\n" + String(e.rowKey);
      (mem.insertArrivals[key] ??= []).push(e.arrival);
    }
  }
  mem.since = tick;

  // Fetches answered with rows: the R3 and R4 shapes against the inserts and deletes kept.
  for (const k of Object.keys(mem.entries)) {
    const f = mem.entries[Number(k)]!;
    if (f.kind !== "fetch" || f.answer === null || mem.fetchDone[f.arrival]) continue;
    mem.fetchDone[f.arrival] = true;
    if (f.outcome !== "stored" || f.applied === null) continue;
    const keys = f.keys ?? [];
    let r3 = false;
    let r3Delete = false;
    let r4 = false;
    for (const j of Object.keys(mem.entries)) {
      const i = mem.entries[Number(j)]!;
      if (i.levelKey !== f.levelKey || i.applied === null) continue;
      const answeredFirst = i.answer !== null && i.answer < f.answer && i.outcome === "stored";
      if (i.kind === "insert" && f.applied < i.applied && answeredFirst) r3 = true;
      if (i.kind === "delete" && f.applied < i.applied && answeredFirst && keys.indexOf(String(i.rowKey)) >= 0) r3Delete = true;
      if (i.kind === "insert" && i.applied < f.applied && (i.answer === null || i.answer > f.answer) && keys.indexOf(String(i.rowKey)) >= 0) r4 = true;
    }
    if (r3) mem.r3++;
    if (r3Delete) mem.r3Delete++;
    if (r4) mem.r4++;
    if (r3 || r3Delete || r4) raced(mem, f.levelKey);
  }

  // Keep every pending entry and the last KEEP answered ones.
  const answered = Object.keys(mem.entries).map(Number).filter((a) => mem.entries[a]!.answer !== null).sort((a, b) => a - b);
  for (let i = 0; i < answered.length - KEEP; i++) {
    delete mem.entries[answered[i]!];
    delete mem.fetchDone[answered[i]!];
  }
}

/** The insert log's verdict against the server's, for the records of the inserts sent to this server (`serverGen`). */
function judgeInserts(mem: Mem, server: Server, records: InsertRecord[], current: number): void {
  const gen = server.gen();
  for (const r of records) {
    if (r.serverGen !== gen) continue;
    const key = server.levelKey(r.path) + "\n" + r.rowKey;
    if (!(r.seq in mem.logOrdinal)) {
      mem.logOrdinal[r.seq] = mem.logCount[key] ?? 0;
      mem.logCount[key] = mem.logOrdinal[r.seq]! + 1;
    }
    if (r.status !== "refused" || mem.judged[r.seq]) continue;
    const arrival = (mem.insertArrivals[key] ?? [])[mem.logOrdinal[r.seq]!];
    const outcome = arrival === undefined ? undefined : mem.insertOutcome[arrival];
    // Not in the ledger kept, or not answered yet: nothing to judge.
    if (outcome === undefined || outcome === "pending") continue;
    mem.judged[r.seq] = true;
    mem.refusedChecked++;
    if (r.runtime !== current) mem.forgottenChecked++;
    if (outcome !== "stored") continue;
    mem.refusedStoredCount++;
    push(mem.refusedStored, r.path + " " + r.rowKey + ": the grid's source reported the insert refused; the server stored it (arrived #" + arrival + ")");
  }
}

/** Keys: no level the grid called on this server stores a key twice. */
function duplicateKeys(mem: Mem, server: Server, suffix: string, out: string[]): void {
  for (const levelKey of Object.keys(mem.levels)) {
    const rows = server.rows(levelKey);
    if (!rows) continue;
    const seen: Record<string, true> = {};
    for (const r of rows) {
      if (seen[r.rowKey]) push(out, levelKey + " " + r.rowKey + suffix);
      seen[r.rowKey] = true;
    }
  }
}

/** A retired server with nothing left to judge: no grid insert it took is unanswered, and no record of an insert sent to it is pending. */
function settled(mem: Mem, server: Server, records: InsertRecord[]): boolean {
  for (const k of Object.keys(mem.entries)) {
    const e = mem.entries[Number(k)]!;
    if (e.kind === "insert" && e.answer === null) return false;
  }
  const gen = server.gen();
  for (const r of records) if (r.serverGen === gen && r.status === "pending") return false;
  return true;
}

function reconcileMemory(window: Window): Reconcile {
  const w = window as unknown as Record<string, Reconcile | undefined>;
  return (w[RECONCILE_KEY] ??= { runtime: null, bad: [], badCount: 0, matched: 0 });
}

/** Installs the `saved` and `failed` listeners on a runtime, once. */
function tapReconcile(window: Window, runtime: RuntimeLike): void {
  const rec = reconcileMemory(window);
  if (rec.runtime === runtime) return;
  rec.runtime = runtime;
  for (const kind of ["saved", "failed"] as const) {
    runtime.on(kind, (payload) => {
      try {
        judgeReconcile(window, rec, kind, payload);
      } catch (e) {
        pageActionLog(window).errors.push("asyncTruth " + kind + " listener: " + String(e));
      }
    });
  }
}

/** Matches one host event on a set to its write in the ledger, at the tick it is emitted (see the header). */
function judgeReconcile(window: Window, rec: Reconcile, kind: "saved" | "failed", event: WriteEventLike): void {
  const server = (window as unknown as { __nuagridFixtureServer?: Server }).__nuagridFixtureServer;
  if (!server || typeof server.ledger !== "function") return;
  const op = event.op;
  if (!op || op.kind !== "set") return;
  const tick = server.tick();
  const path = event.path;
  const levelKey = server.levelKey(path);
  const submitted = op.value;
  let write: LedgerEntry | null = null;
  for (const e of server.ledger(0)) {
    if (e.origin !== "grid" || e.kind !== "write" || e.answer === null || e.answer > tick) continue;
    if (e.levelKey !== levelKey || e.rowKey !== String(op.rowKey) || e.colId !== String(op.colId)) continue;
    if (!sameValue(e.value, submitted)) continue;
    if (!write || e.answer > write.answer!) write = e;
  }
  const label = kind === "failed" ? "failed:" + String(event.mark) : kind;
  const what = label + " " + path + " " + String(op.rowKey) + " " + String(op.colId) + " " + JSON.stringify(submitted ?? null);
  if (!write) {
    rec.badCount++;
    push(rec.bad, what + ": no grid write answered by tick #" + tick);
    return;
  }
  rec.matched++;
  // `saved`: the server did not refuse it; `failed` as `rejected`: it did.
  // Another mark (`unconfirmed`, a lost answer) the fixture's server never
  // gives: matched only.
  if (kind === "failed" && event.mark !== "rejected") return;
  if ((kind === "failed") === (write.outcome === "refused")) return;
  rec.badCount++;
  push(rec.bad, what + ": its write (arrived #" + write.arrival + ", answered #" + write.answer + ") ended " + write.outcome);
}
