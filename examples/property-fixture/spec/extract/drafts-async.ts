// Reader for the drafts-under-async rules (properties/drafts-async.ts): one
// cell, `draftsAsync`, which follows each draft save from the data source's
// side (the insert log, `window.__nuagridFixtureInserts`, src/insert-log.ts)
// and the grid's draft events, on `source=memory` and `source=rest` alike.
// It holds the evidence for three rules, the moments the drafts-async
// actions (lib/drafts-async-actions.ts) wait for, and the shapes the reach
// rules count.
//
// Moments (open now):
// - `saving`: the drafts whose insert the data source holds (an insert-log
//   record of the current runtime, by its `runtime` stamp, status `pending`) on a
//   registered level, with that level's parent level (the debug bridge's
//   `parent`; null at the root). A draft commit is refused while its level
//   is not ready (runtime/drafts.ts), so the races are the disruptions
//   issued while it saves.
// - `failed`: the drafts the grid holds as failed (`drafts.get()` through
//   `window.__nuagridHost`) on a registered level, for the retry action.
//   The grid's own draft state is read here only to aim an action, never
//   as a rule's evidence.
//
// Rule evidence:
// - Host events on inserts (`draftEventsMatchInsert`, `draftKeyUnique`).
//   Listeners on the runtime's public `on("saved")` and `on("failed")`,
//   installed once per runtime by this reader, pair each event on an insert
//   (`op.kind` "insert", keyed by its `draftKey`) with the save attempt it
//   ends, at the moment it is emitted (not through the debug bridge's
//   clockless `events()`). Why the pairing is exact: the insert log sets an
//   attempt's record final when the adapter answers, before the grid reads
//   the answer, and the grid tells the host in the task it handles that
//   answer; an attempt pushes its record when its commit goes out. Per
//   `path` and draft key one attempt is out at a time (one commit at a time
//   per data source, and a second save of a saving draft waits on the
//   first). So at emission the attempt's record is the latest record of
//   that path and key; it was not yet final at this reader's previous read,
//   and no earlier event took it. A `saved` may follow a `failed` for the
//   same attempt (EV5: a fetch showed the key of an insert the source
//   refused, or whose answer was lost): the record the `failed` took is its
//   witness. Only records of the runtime's own inserts count (the record's
//   `runtime` stamp equal to the runtime's lifecycle id, `currentRuntimeId`
//   when the listener is installed).
//   `eventBad` lists events that do not match: a `failed` marked `rejected`
//   whose attempt the insert log does not mark refused (R7: the grid failed
//   a draft after the insert succeeded), a `saved` whose attempt is not
//   marked saved or did not reach the source, or any event whose attempt's
//   record is still pending. `beforeSource` lists `failed` events of
//   attempts that never reached the source, and, as `draftKeyUnique`'s
//   ledger witness, drafts the grid shows refused (`drafts.get()`, state
//   `failed`) with no refused record of their key: the grid's own refusals
//   fire no event, so the events alone cannot show one.
// - Saved rows (`savedInsertHeld`, quiet only, `source=memory` only: on
//   REST the server view is the truth and `settledShowsServerRows` judges
//   it). In a quiet state, every insert the insert log marks saved (mounted
//   runtime) is held, as a data row with the saved key, by its level, when
//   that level is registered, `ready`, unfiltered and not grouped (the
//   in-memory source never pages: shared/scenario.ts `readPageSize`).
//   Exempt for good: a record in the log when the host removed its row or
//   a row above its level: a `removeRow` call (`host:remove-row`) that did
//   not throw, read from the host log's history since the previous read
//   (`hostCallsSince`, lib/host-log.ts), whose path and key are the
//   record's own (its saved key), or whose row a child level on the
//   record's path hangs under. A saved draft in a tree level is a top row
//   (drafts carry no parent key), so no tree removal takes it with a
//   parent. `server:delete` exempts nothing: it needs the fake server, so
//   it never lands on the in-memory source this rule judges. The rows are the
//   debug bridge's displayed rows (`levels()`), their keys read with the
//   host handle's `rowKeyOfRowId`. Held twice is `draftNoDuplicateRows`'s
//   (properties/drafts.ts) case, not this one's. Failures are timed in quiet
//   time (`failureAge`, extract/quiet.ts).
//
// Reach shapes, per insert-log record seen pending, counted once each,
// only while the record is still pending at the read that sees them (so the
// disruption landed while the draft saved):
// - `savingRefreshed`: its level is `refreshing` (a refetch, sort or filter
//   of its own level started after the commit);
// - `savingFiltered`: a `filter` action was dispatched since it was first seen;
// - `savingPageTurned`: the paging probe's page changed since then (a root
//   draft on a paged page);
// - `savingLeftByRemoval`: its level is no longer registered and a
//   `host:remove-row` or `server:delete` was dispatched since then.
// `retries` counts host events on inserts whose previous event for the same
// path and key was a `failed` (a retry after a failure).
//
// Without a readable runtime (`readableRuntime`, extract/debug.ts: none,
// disposed or faulted) the cell is empty.
//
// Never throws (errors go to the action log); lists hold at most 5 items.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import type { PagingProbe } from "../../shared/paging-probe.ts";
import { readSource } from "../../shared/scenario.ts";
import { pageActionLog } from "../lib/custom.ts";
import { hostCallsSince } from "../lib/host-log.ts";
import { readableRuntime } from "./debug.ts";
import { currentRuntimeId } from "./lifecycle.ts";
import type { InsertRecord } from "../../src/insert-log-view.ts";
import { failureAge, newFailureClock, quietNow, type FailureClock } from "./quiet.ts";

const KEY = "__nuagridSpecDraftsAsync";
const MAX = 5;

export type DraftAt = { path: string; key: string };

export type DraftsAsync = {
  saving: Array<{ path: string; key: string; parent: string | null }>;
  failed: DraftAt[];
  /** Draft events that do not match their attempt's insert-log record (page lifetime). */
  eventBad: string[];
  eventBadCount: number;
  /** `failed` events of attempts that never reached the data source, and drafts shown refused with no refused record (page lifetime). */
  beforeSource: string[];
  beforeSourceCount: number;
  /** Events paired with a final record: `saved` with a saved one, `failed` with a refused (or lost) one. */
  committedMatched: number;
  failedMatched: number;
  retries: number;
  /** Saved inserts not held by their level in this quiet state, and the quiet age of the oldest. */
  heldMissing: string[];
  heldAge: number;
  /** Saved inserts judged in a quiet state (cumulative). */
  heldChecked: number;
  savingRefreshed: number;
  savingFiltered: number;
  savingPageTurned: number;
  savingLeftByRemoval: number;
};

/** An empty cell with lists and records of its own, so no read shares one with another. */
function emptyDraftsAsync(): DraftsAsync {
  return {
    saving: [], failed: [], eventBad: [], eventBadCount: 0, beforeSource: [], beforeSourceCount: 0,
    committedMatched: 0, failedMatched: 0, retries: 0, heldMissing: [], heldAge: 0, heldChecked: 0,
    savingRefreshed: 0, savingFiltered: 0, savingPageTurned: 0, savingLeftByRemoval: 0,
  };
}

/** The runtime's `saved` and `failed` payloads, as far as this reader reads them. */
type WriteEventLike = {
  path: string;
  op: { kind: string; node?: { rowKey: unknown } };
  draftKey?: unknown;
  mark?: string;
  reason?: string;
};
type Level = {
  path: string;
  data: { state(): { status: string } };
  drafts: { get(): ReadonlyArray<{ rowKey: unknown; state: { kind: string } }> };
};
type Runtime = {
  registeredLevels(): readonly Level[];
  on(event: "saved" | "failed", listener: (payload: WriteEventLike) => void): () => void;
};
type Edge = { parentPath: string; parentRowKey: unknown } | null;
type Host = { runtime(): Runtime | null; rowKeyOfRowId(rowId: string): unknown; trailingEdge(path: string): Edge };
type BridgeLevel = { path: string; status: string; filter: unknown; parent?: { path: string } | null; rows: Array<{ id: string; kind: string }> };
type Bridge = { levels(): BridgeLevel[] };

/** Per insert-log record seen pending: the counts and page when first seen, and the shapes already counted. */
type Watch = { path: string; removals: number; filters: number; page: number | null; seen: Record<string, true> };

type Mem = {
  /** The lifecycle id of the runtime the event listener is on (the insert log's `runtime` stamp). */
  runtimeId: number;
  /** Per "path\nkey", the seq of the record the last event took. */
  taken: Record<string, number>;
  /** Seqs of records already final at a previous read. */
  closed: Record<number, true>;
  /** Per "path\nkey", the kind of its last event ("saved", or "failed:" and its mark). */
  lastEvent: Record<string, string>;
  /** Per "path\nkey", a draft the grid showed failed whose witness was judged (this runtime). */
  failedSeen: Record<string, true>;
  eventBad: string[];
  eventBadCount: number;
  beforeSource: string[];
  beforeSourceCount: number;
  committedMatched: number;
  failedMatched: number;
  retries: number;
  /** Saved-insert seqs exempt from `savedInsertHeld`, and the host log's last seq read. */
  exempt: Record<number, true>;
  hostSeq: number;
  heldClock: FailureClock;
  heldChecked: number;
  watch: Record<number, Watch>;
  savingRefreshed: number;
  savingFiltered: number;
  savingPageTurned: number;
  savingLeftByRemoval: number;
};

function push(list: string[], item: string): void {
  if (list.length < MAX) list.push(item);
}

function memory(window: Window): Mem {
  const w = window as unknown as Record<string, Mem | undefined>;
  return (w[KEY] ??= {
    runtimeId: -1, taken: {}, closed: {}, lastEvent: {}, failedSeen: {}, eventBad: [], eventBadCount: 0, beforeSource: [],
    beforeSourceCount: 0, committedMatched: 0, failedMatched: 0, retries: 0, exempt: {}, hostSeq: 0,
    heldClock: newFailureClock(), heldChecked: 0, watch: {}, savingRefreshed: 0, savingFiltered: 0, savingPageTurned: 0,
    savingLeftByRemoval: 0,
  });
}

export const draftsAsync = extract((state: State): JSON => {
  try {
    return compute(state.window) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor draftsAsync: " + String(e));
    } catch {
      // nothing left to do
    }
    return emptyDraftsAsync() as unknown as JSON;
  }
});

function compute(window: Window): DraftsAsync {
  const w = window as unknown as {
    __nuagridHost?: Host; __nuagridDebug?: Bridge; __nuagridFixturePaging?: PagingProbe;
  };
  const inserts = window.__nuagridFixtureInserts;
  const host = w.__nuagridHost;
  const runtime = readableRuntime<Runtime>(window).runtime;
  if (!inserts || !host || !runtime) return emptyDraftsAsync();
  const mem = memory(window);
  const runtimeId = currentRuntimeId(window);
  if (mem.runtimeId !== runtimeId) listen(window, mem, runtime, runtimeId);
  const records: InsertRecord[] = [];
  for (const r of inserts.all()) if (r.runtime === runtimeId) records.push(r);

  const registered: Record<string, Level> = {};
  for (const level of runtime.registeredLevels()) registered[level.path] = level;
  const bridge = w.__nuagridDebug;
  const bridgeLevels: Record<string, BridgeLevel> = {};
  if (bridge) for (const level of bridge.levels()) bridgeLevels[level.path] = level;

  const out: DraftsAsync = emptyDraftsAsync();

  // Moments.
  for (const r of records) {
    if (r.status !== "pending" || !registered[r.path]) continue;
    const parent = bridgeLevels[r.path] && bridgeLevels[r.path].parent ? bridgeLevels[r.path].parent!.path : null;
    if (out.saving.length < MAX) out.saving.push({ path: r.path, key: r.rowKey, parent });
  }
  for (const path of Object.keys(registered)) {
    let drafts: ReturnType<Level["drafts"]["get"]>;
    try {
      drafts = registered[path].drafts.get();
    } catch {
      // A level leaving as it is read: nothing to aim at there.
      continue;
    }
    for (const d of drafts) {
      if (d.state.kind !== "failed") continue;
      if (out.failed.length < MAX) out.failed.push({ path, key: String(d.rowKey) });
      // The ledger witness of `draftKeyUnique`: a draft the grid shows as
      // refused was refused by the source, so the insert log holds a
      // refused record of its key. The grid's own refusals fire no event,
      // so the events alone cannot show one.
      const id = path + "\n" + String(d.rowKey);
      if (mem.failedSeen[id]) continue;
      mem.failedSeen[id] = true;
      if (records.some((r) => r.path === path && r.rowKey === String(d.rowKey) && r.status === "refused")) continue;
      mem.beforeSourceCount++;
      push(mem.beforeSource, "failed draft " + path + " " + String(d.rowKey) + ": no insert of it was refused by the data source");
    }
  }

  // Reach shapes, per record seen pending.
  const hits = pageActionLog(window).hits;
  const removals = (hits["host:remove-row"] ?? 0) + (hits["server:delete"] ?? 0);
  const filters = hits["filter"] ?? 0;
  const pager = w.__nuagridFixturePaging ? w.__nuagridFixturePaging.pager() : null;
  const page = pager ? pager.page : null;
  const bySeq: Record<number, InsertRecord> = {};
  for (const r of records) {
    bySeq[r.seq] = r;
    if (r.status === "pending" && !mem.watch[r.seq]) mem.watch[r.seq] = { path: r.path, removals, filters, page, seen: {} };
  }
  for (const k of Object.keys(mem.watch)) {
    const seq = Number(k);
    const watch = mem.watch[seq]!;
    const r = bySeq[seq];
    if (!r || r.status !== "pending") {
      delete mem.watch[seq];
      continue;
    }
    const level = registered[watch.path];
    let status = "";
    try {
      status = level ? level.data.state().status : "";
    } catch {
      // A level leaving as it is read.
    }
    const shape = (name: string, now: boolean): boolean => {
      if (!now || watch.seen[name]) return false;
      watch.seen[name] = true;
      return true;
    };
    if (shape("refreshed", status === "refreshing")) mem.savingRefreshed++;
    if (shape("filtered", filters > watch.filters)) mem.savingFiltered++;
    if (shape("page", page !== null && watch.page !== null && page !== watch.page)) mem.savingPageTurned++;
    if (shape("left", !level && removals > watch.removals)) mem.savingLeftByRemoval++;
  }

  // Saved rows: a host removal since the last read exempts the records of its row and the levels under it.
  for (const call of hostCallsSince(window, mem.hostSeq)) {
    mem.hostSeq = call.seq;
    if (call.call !== "removeRow" || call.outcome !== "ok" || call.path === null || call.rowId === null || !host) continue;
    const key = String(host.rowKeyOfRowId(call.rowId));
    for (const r of records) {
      if ((r.path === call.path && (r.savedKey ?? r.rowKey) === key) || under(host, r.path, call.path, key)) mem.exempt[r.seq] = true;
    }
  }
  const q = quietNow(window);
  const missing: string[] = [];
  const judged = q.quiet && !!bridge && !!host && readSource(new URLSearchParams(window.location.search)) === "memory";
  if (judged) {
    for (const r of records) {
      if (r.status !== "saved" || mem.exempt[r.seq]) continue;
      const level = bridgeLevels[r.path];
      if (!level || !registered[r.path] || level.status !== "ready") continue;
      if (level.filter !== null && level.filter !== undefined) continue;
      let grouped = false;
      let held = false;
      const savedKey = r.savedKey ?? r.rowKey;
      for (const row of level.rows) {
        if (row.kind === "group") grouped = true;
        if (row.kind === "data" && String(host!.rowKeyOfRowId(row.id)) === savedKey) held = true;
      }
      if (grouped) continue;
      mem.heldChecked++;
      if (!held) missing.push(r.path + " " + savedKey + " (insert #" + r.seq + ")");
    }
  }
  out.heldAge = failureAge(mem.heldClock, judged, q.stamp, Date.now(), missing);
  for (const m of missing) push(out.heldMissing, m);

  // Records final now cannot belong to an event emitted after this read.
  for (const r of records) if (r.status !== "pending") mem.closed[r.seq] = true;

  out.eventBad = mem.eventBad.slice();
  out.eventBadCount = mem.eventBadCount;
  out.beforeSource = mem.beforeSource.slice();
  out.beforeSourceCount = mem.beforeSourceCount;
  out.committedMatched = mem.committedMatched;
  out.failedMatched = mem.failedMatched;
  out.retries = mem.retries;
  out.heldChecked = mem.heldChecked;
  out.savingRefreshed = mem.savingRefreshed;
  out.savingFiltered = mem.savingFiltered;
  out.savingPageTurned = mem.savingPageTurned;
  out.savingLeftByRemoval = mem.savingLeftByRemoval;
  return out;
}

/** Whether level `path` hangs under row `rowKey` of level `parent`: its child level, or a level below that. */
function under(host: Host, path: string, parent: string, rowKey: string): boolean {
  for (let edge = host.trailingEdge(path); edge; edge = host.trailingEdge(edge.parentPath)) {
    if (edge.parentPath === parent && String(edge.parentRowKey) === rowKey) return true;
  }
  return false;
}

/** Installs the host-event listeners on a runtime, once; starts the per-runtime pairing afresh. */
function listen(window: Window, mem: Mem, runtime: Runtime, runtimeId: number): void {
  mem.runtimeId = runtimeId;
  mem.taken = {};
  mem.closed = {};
  mem.lastEvent = {};
  mem.watch = {};
  mem.failedSeen = {};
  for (const kind of ["saved", "failed"] as const) {
    runtime.on(kind, (payload: WriteEventLike) => {
      try {
        if (mem.runtimeId !== runtimeId || !payload.op || payload.op.kind !== "insert") return;
        judge(window, mem, kind, payload);
      } catch (e) {
        pageActionLog(window).errors.push("draftsAsync " + kind + " listener: " + String(e));
      }
    });
  }
}

/** Pairs one host event on an insert with its attempt's insert-log record, at the moment it is emitted (see the header). */
function judge(window: Window, mem: Mem, kind: "saved" | "failed", event: WriteEventLike): void {
  const inserts = window.__nuagridFixtureInserts;
  if (!inserts) return;
  const key = String(event.draftKey ?? event.op.node?.rowKey);
  const id = event.path + "\n" + key;
  let latest: InsertRecord | null = null;
  for (const r of inserts.all()) {
    if (r.runtime !== mem.runtimeId || r.path !== event.path || r.rowKey !== key) continue;
    if (!latest || r.seq > latest.seq) latest = r;
  }
  const own = latest !== null && latest.seq > (mem.taken[id] ?? 0) && !mem.closed[latest.seq] ? latest : null;
  if (own) mem.taken[id] = own.seq;
  const label = kind === "failed" ? "failed:" + String(event.mark) : "saved";
  const previous = mem.lastEvent[id];
  if (previous !== undefined && previous.indexOf("failed") === 0) mem.retries++;
  mem.lastEvent[id] = label;
  const what = label + " " + event.path + " " + key;
  if (!own) {
    // A `saved` that follows a `failed` for the same attempt: a fetch showed
    // the key of an insert the source refused or whose answer was lost
    // (EV5): the record the `failed` took is its witness.
    if (kind === "saved" && previous !== undefined && previous.indexOf("failed") === 0 && latest !== null && latest.seq === mem.taken[id]) {
      mem.committedMatched++;
      return;
    }
    if (kind === "failed") {
      mem.beforeSourceCount++;
      push(mem.beforeSource, what + ": the grid failed the save before the data source (" + String(event.reason ?? "").slice(0, 120) + ")");
    } else {
      mem.eventBadCount++;
      push(mem.eventBad, what + ": no insert reached the data source");
    }
    return;
  }
  // `saved`: the source saved it. `failed` as `rejected`: it refused it. As
  // `mayHaveBeenSaved`: its answer was lost (the record is `unknown`, or
  // `saved` with an answer the grid could not read).
  const ok =
    kind === "saved" ? own.status === "saved"
    : event.mark === "rejected" ? own.status === "refused"
    : own.status === "unknown" || own.status === "saved";
  if (ok) {
    if (kind === "failed") mem.failedMatched++;
    else mem.committedMatched++;
    return;
  }
  mem.eventBadCount++;
  push(mem.eventBad, what + ": its insert (#" + own.seq + ") is " + own.status + (kind === "failed" ? " (" + String(event.reason ?? "").slice(0, 120) + ")" : ""));
}
