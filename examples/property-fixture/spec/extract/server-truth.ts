// Reader for the server-truth rules (properties/server-truth.ts): one cell,
// `serverTruth`, comparing the settled grid with the fake REST server's
// store (`window.__nuagridFixtureServer`, src/sources/rest.ts and
// src/sources/server-store.ts). Without the server view (`source=memory`)
// it reports `rest: false` and the rules hold at once.
//
// When the grid is told. The grid learns of a change made out of band only
// through a later fetch of that level. A level is **told** when the latest
// fetch of it to reach the server arrived after the level's latest
// out-of-band change and was answered with rows (the grid applies only its
// latest request, so its rows come from that answer). Changes the grid made
// itself (writes, inserts, deletes) reach the grid's rows at once and the
// server when it takes them in (rest.ts decides when), so they need no
// fetch to be told; but an answered one stays on top of the fetched rows
// until a fetch sent after its answer lands (nothing on top, below).
//
// The comparison runs only when the grid is quiet (`quietNow`,
// extract/quiet.ts, read in the same call), and per level only when the
// level is `ready` (a failed refetch keeps the last good rows), told, and
// all its ancestor rows are stored; `twice` is judged there. `values` and
// `missing` are judged only when, besides, the level has nothing on top
// (`nothingOnTop`, lib/nothing-on-top.ts: its last fetch was sent after the
// answer of every grid write, insert and remove that reaches it; before
// then the grid may rightly show an answered write the fetch did not read).
// A level that fails a gate is listed in `skipped`. For each level:
// - `values`: a displayed data row the server does not store (a deleted row
//   that came back, a row never saved), or a cell whose value differs from
//   the stored one (the store holds each cell's last write it took in, by
//   the ledger's `applied`; the message names that write from the ledger
//   when it is still kept);
// - `twice`: a data row displayed twice in the level;
// - `missing`: a stored data row the level must show and does not: on a
//   level whose latest fetch was answered with every stored row (`whole`:
//   no filter, not cut to a page), every stored row except tree rows under a
//   parent that is not displayed and expanded (a lost insert lands here).
//
// Every state, quiet or not, it also lists `untold` (registered levels with
// an out-of-band change no answered fetch has carried) and `fetching`
// (registered levels whose latest fetch to reach the server is not answered
// yet), for the refetch actions in lib/server-actions.ts, and watches
// recent out-of-band changes:
// one seen missing from the grid's level snapshot and later present while
// its level is told (`landed`) shows the change reached the grid through a
// refetch, not through a user's edit that happened to match it. From the
// server action log (`SERVER_ACTION_LOG`, written by lib/server-actions.ts)
// it counts, among the last ones logged, the role-aimed changes the server
// applied per role and the deletes of a row whose children were open, for
// the reach rules. From the ledger, as calls are answered, it counts the
// faults named on answered grid calls, by name (`gridFaults`, as rest.ts
// names them), and stored grid writes to one cell answered in another order
// than the server took them in (`reversedWrites`: a write answered after one
// the server took in later), so a scratch run shows its break or race
// happened.
//
// Quiet time. Each compared failure is keyed by what it is about (the
// level, row and column), every failure is found before the lists are cut
// to 5, and `failureAge` (extract/quiet.ts) times each category in quiet
// time: `valuesAge`, `twiceAge`, `missingAge` are the quiet ms the oldest
// current failure of each has lasted, 0 in a read that does not compare.
//
// Server modes (src/sources/rest.ts `serverModes`, README "Server modes").
// The server reports `wellBehaved`: none of its modes changes what a fetch
// answers or a write stores beyond the default linearizable server. A
// level of a server that is not well behaved (a sticky replica, lagging
// reads, answers missing values, normalised values, commits failing after
// they applied, a recreated row, a request applied late) still has its
// `twice` judged, but its `values` and `missing` are not compared: the
// grid and the server need not agree there. With `derived=1` each compared
// level also has `derived`: a displayed footer row whose `qty` is not the
// server's footer total for the level (the sum of its stored data rows'
// `qty`), and a displayed data row whose `qty` is not the stored one (the
// server computes a parent's from its children), judged after the refresh,
// when the level is quiet, so no `updating` mark is left (the quiet gate,
// extract/quiet.ts); `footersCompared` counts the footers judged, for the
// reach rule.
//
// Never throws (errors go to the action log); lists hold at most 5 items,
// except `comparedLevels`, which names every level compared in the read (for
// the reach rule that asks whether a raced level was compared), and
// `untold` and `fetching`, which name every registered level they match.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import type { LedgerEntry, LevelSummary, StoredRow } from "../../src/sources/server-store.ts";
import { pageActionLog } from "../lib/custom.ts";
import { COLUMN_KIND, sameValue } from "../lib/values.ts";
import { readableRuntime } from "./debug.ts";
import { nothingOnTop } from "../lib/nothing-on-top.ts";
import { failureAge, newFailureClock, quietNow, type FailureClock } from "./quiet.ts";

const KEY = "__nuagridSpecServerTruth";
const MAX = 5;
const WATCH = 10;

/** The page global lib/server-actions.ts logs each out-of-band action in (the last 20). */
export const SERVER_ACTION_LOG = "__nuagridServerActions";
export type ServerRole = "editor" | "cursor" | "open-parent" | "saving-draft-parent";
/**
 * One logged out-of-band action: its name, its target (fixed JSON, or a
 * role), the server's answer, and for a delete whether the row had open
 * children when it was deleted (a shown child level, or expanded in a tree).
 */
export type ServerActionRecord = {
  seq: number;
  name: string;
  target: { tier: number; index: number } | { role: ServerRole };
  result: { ok: boolean; reason?: string; [k: string]: unknown };
  openChildren?: boolean;
};

export type ServerTruth = {
  /** The server view is present (`source=rest`). */
  rest: boolean;
  /** The server instance and its ledger clock. */
  gen: number;
  tick: number;
  /** Quiet in this read (`quietNow`). */
  quiet: boolean;
  /** The comparison ran: REST, quiet and the debug bridge present. */
  checked: boolean;
  /** Levels compared, and those of them that had an out-of-band change. */
  compared: number;
  /** The server level keys of the levels compared in this read, every one (not cut to 5). */
  comparedLevels: string[];
  comparedAfterOutside: number;
  skipped: string[];
  values: string[];
  twice: string[];
  missing: string[];
  /** Grid paths of registered levels the grid has not been told about yet. */
  untold: string[];
  /** Grid paths of registered levels whose latest fetch to reach the server is still unanswered. */
  fetching: string[];
  /** Out-of-band changes this reader saw stored on the current server. */
  outside: number;
  /** Out-of-band changes seen missing from the grid and later present. */
  landed: number;
  /** Role-aimed out-of-band changes the server applied, per role, among the last 20 logged (`SERVER_ACTION_LOG`). */
  roleEditor: number;
  roleCursor: number;
  roleOpenParent: number;
  /** Deletes of a row with open children the server applied, among the last 20 logged. */
  openChildDeleted: number;
  /** Per fault name (rest.ts), the grid calls answered with it noted on the current server. */
  gridFaults: Record<string, number>;
  /** Stored grid writes answered after a stored write to the same cell that the server took in later, on the current server. */
  reversedWrites: number;
  /** Quiet time (ms) the oldest current failure in `values`, `twice` and `missing` has lasted (`failureAge`). */
  valuesAge: number;
  twiceAge: number;
  missingAge: number;
  /** The server's modes: none of them changes its answers (`ServerModes.wellBehaved`); `derived=1`; `clients=2`. */
  wellBehaved: boolean;
  derivedMode: boolean;
  peer: boolean;
  /** `derived`: footer and derived-column mismatches of the levels compared in this read, and the footers judged. */
  derived: string[];
  derivedAge: number;
  footersCompared: number;
};

/** An empty cell with lists and records of its own, so no read shares one with another. */
function emptyServerTruth(): ServerTruth {
  return {
    rest: false, gen: 0, tick: 0, quiet: false, checked: false, compared: 0, comparedLevels: [], comparedAfterOutside: 0,
    skipped: [], values: [], twice: [], missing: [], untold: [], fetching: [], outside: 0, landed: 0,
    roleEditor: 0, roleCursor: 0, roleOpenParent: 0, openChildDeleted: 0, gridFaults: {}, reversedWrites: 0,
    valuesAge: 0, twiceAge: 0, missingAge: 0,
    wellBehaved: true, derivedMode: false, peer: false, derived: [], derivedAge: 0, footersCompared: 0,
  };
}

type Watched = { levelKey: string; kind: string; rowKey: string; colId: string | null; value: unknown; seenMissing: boolean };
type Page = {
  view: unknown;
  since: number;
  watch: Watched[];
  outside: number;
  landed: number;
  gridFaults: Record<string, number>;
  reversedWrites: number;
  /** Per grid-written cell ("levelKey\nrowKey\ncolId"), the latest `applied` among its answered stored writes. */
  answeredWrite: Record<string, number>;
  clocks: { values: FailureClock; twice: FailureClock; missing: FailureClock; derived: FailureClock };
};

type Server = {
  gen(): number;
  tick(): number;
  ledger(since: number): LedgerEntry[];
  level(levelKey: string): LevelSummary;
  levelKey(path: string): string;
  rows(levelKey: string): StoredRow[] | null;
  modes?(): { wellBehaved: boolean; derived: boolean; clients: number };
  footer?(levelKey: string): { rowKey: string; columns: Record<string, unknown> } | null;
};
type Node = { rowKey: unknown; columns: Record<string, unknown> };
type LevelLike = { path: string; data: { state(): { snapshot: { nodes: readonly Node[] } } } };
type Host = { runtime(): { registeredLevels(): readonly LevelLike[] } | null; makeRowId(path: string, rowKey: string): string };
type BRow = { id: string; kind: string; raw: Record<string, unknown>; expanded: boolean | null };
type BLevel = { path: string; status: string; rows: BRow[] };
type Bridge = { levels(): BLevel[] };

function push(list: string[], item: string): void {
  if (list.length < MAX) list.push(item);
}

/** Told: the latest fetch arrived after the latest out-of-band change and was answered with rows. */
function told(s: LevelSummary): boolean {
  return s.lastFetch !== null && s.lastFetch.outcome === "stored" && s.lastFetch.arrival > s.lastOutside;
}

export const serverTruth = extract((state: State): JSON => {
  try {
    return compute(state.window) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor serverTruth: " + String(e));
    } catch {
      // nothing left to do
    }
    return emptyServerTruth() as unknown as JSON;
  }
});

function compute(window: Window): ServerTruth {
  const w = window as unknown as Record<string, unknown>;
  const server = w.__nuagridFixtureServer as Server | undefined;
  const host = w.__nuagridHost as Host | undefined;
  if (!server || typeof server.ledger !== "function" || !host) return emptyServerTruth();
  const out: ServerTruth = { ...emptyServerTruth(), rest: true, gen: server.gen(), tick: server.tick() };
  const modes = typeof server.modes === "function" ? server.modes() : { wellBehaved: true, derived: false, clients: 1 };
  out.wellBehaved = modes.wellBehaved;
  out.derivedMode = modes.derived;
  out.peer = modes.clients === 2;

  // Page memory, started again for each server instance.
  let p = w[KEY] as Page | undefined;
  if (!p || p.view !== server) {
    p = {
      view: server, since: 0, watch: [], outside: 0, landed: 0, gridFaults: {}, reversedWrites: 0, answeredWrite: {},
      clocks: { values: newFailureClock(), twice: newFailureClock(), missing: newFailureClock(), derived: newFailureClock() },
    };
    w[KEY] = p;
  }

  // Registered levels by server key; none without a readable runtime
  // (none, disposed or faulted).
  const runtime = readableRuntime<{ registeredLevels(): readonly LevelLike[] }>(window).runtime;
  const levels = runtime ? runtime.registeredLevels() : [];
  const byKey: Record<string, LevelLike> = {};
  for (const level of levels) {
    const key = server.levelKey(level.path);
    byKey[key] = level;
    const summary = server.level(key);
    if (summary.lastOutside > 0 && !told(summary)) out.untold.push(level.path);
    if (summary.lastFetch !== null && summary.lastFetch.outcome === "pending") out.fetching.push(level.path);
  }

  // Calls answered since the last read, in answer order. Out-of-band
  // changes: watch each until it shows in the grid's rows.
  const answered = server.ledger(p.since).filter((e) => e.answer !== null && e.answer > p!.since);
  answered.sort((a, b) => (a.answer ?? 0) - (b.answer ?? 0));
  for (const e of answered) {
    if (e.origin === "grid") {
      for (const f of e.faults) p.gridFaults[f] = (p.gridFaults[f] ?? 0) + 1;
      if (e.kind === "write" && e.outcome === "stored" && e.applied !== null) {
        const cell = e.levelKey + "\n" + String(e.rowKey) + "\n" + String(e.colId);
        const latest = p.answeredWrite[cell] ?? 0;
        if (e.applied < latest) p.reversedWrites++;
        else p.answeredWrite[cell] = e.applied;
      }
      continue;
    }
    if (e.outcome !== "stored") continue;
    p.outside++;
    p.watch.push({ levelKey: e.levelKey, kind: e.kind, rowKey: String(e.rowKey), colId: e.colId, value: e.value, seenMissing: false });
    if (p.watch.length > WATCH) p.watch.shift();
  }
  p.since = out.tick;
  p.watch = p.watch.filter((c) => {
    const level = byKey[c.levelKey];
    if (!level) return true;
    let nodes: readonly Node[];
    try {
      nodes = level.data.state().snapshot.nodes;
    } catch {
      return true;
    }
    const node = nodes.find((n) => String(n.rowKey) === c.rowKey);
    const visible = c.kind === "delete" ? !node : c.kind === "insert" ? !!node : !!node && sameValue(node.columns[c.colId ?? ""], c.value);
    if (!visible) {
      c.seenMissing = true;
      return true;
    }
    // Present but not told: the grid's own edit matched it; keep watching.
    if (!told(server.level(c.levelKey))) return true;
    if (c.seenMissing) p!.landed++;
    return false;
  });
  out.outside = p.outside;
  out.landed = p.landed;
  out.gridFaults = { ...p.gridFaults };
  out.reversedWrites = p.reversedWrites;
  const actionLog = w[SERVER_ACTION_LOG] as ServerActionRecord[] | undefined;
  if (Array.isArray(actionLog)) {
    for (const a of actionLog) {
      if (!a.result || a.result.ok !== true) continue;
      const role = "role" in a.target ? a.target.role : null;
      if (role === "editor") out.roleEditor++;
      if (role === "cursor") out.roleCursor++;
      if (role === "open-parent") out.roleOpenParent++;
      if (a.openChildren === true) out.openChildDeleted++;
    }
  }

  // The comparison, when quiet.
  const q = quietNow(window);
  out.quiet = q.quiet;
  const bridge = w.__nuagridDebug as Bridge | undefined;
  const failing = { values: [] as string[], twice: [] as string[], missing: [] as string[], derived: [] as string[] };
  if (out.quiet && bridge) {
    out.checked = true;
    compare(out, failing, server, host, bridge);
  }
  const now = window.performance.now();
  out.valuesAge = failureAge(p.clocks.values, out.checked, q.stamp, now, failing.values);
  out.twiceAge = failureAge(p.clocks.twice, out.checked, q.stamp, now, failing.twice);
  out.missingAge = failureAge(p.clocks.missing, out.checked, q.stamp, now, failing.missing);
  out.derivedAge = failureAge(p.clocks.derived, out.checked, q.stamp, now, failing.derived);
  return out;
}

/**
 * The comparison of a quiet read: fills `out`'s lists (at most 5 each) and
 * `failing` with the key of every failure, found before the lists are cut.
 */
function compare(out: ServerTruth, failing: { values: string[]; twice: string[]; missing: string[]; derived: string[] }, server: Server, host: Host, bridge: Bridge): void {
  const bridgeLevels = bridge.levels() || [];
  const ledger = server.ledger(0);
  for (const level of bridgeLevels) {
    const levelKey = server.levelKey(level.path);
    const summary = server.level(levelKey);
    if (level.status !== "ready") {
      push(out.skipped, level.path + " " + level.status);
      continue;
    }
    if (!told(summary)) {
      push(out.skipped, level.path + " untold");
      continue;
    }
    const stored = server.rows(levelKey);
    if (!stored) {
      push(out.skipped, level.path + " parent row not stored");
      continue;
    }
    // A row shown twice is wrong whatever the grid has on top of the fetched
    // rows (the design's view is keyed by row), so it is judged before the
    // nothing-on-top gate.
    const seen: Record<string, number> = {};
    for (const r of level.rows) {
      if (r.kind !== "data") continue;
      seen[r.id] = (seen[r.id] ?? 0) + 1;
      if (seen[r.id] === 2) {
        failing.twice.push(level.path + "\n" + r.id);
        push(out.twice, r.id);
      }
    }
    if (!nothingOnTop(ledger, levelKey, summary)) {
      push(out.skipped, level.path + " grid writes on top");
      continue;
    }
    const byId: Record<string, StoredRow> = {};
    for (const s of stored) byId[host.makeRowId(level.path, s.rowKey)] = s;
    if (out.derivedMode && out.wellBehaved) compareDerived(out, failing, server, level, levelKey, byId);
    // A server that is not well behaved (see the header): values and rows are not compared.
    if (!out.wellBehaved) {
      push(out.skipped, level.path + " server not well behaved");
      continue;
    }
    out.compared++;
    out.comparedLevels.push(levelKey);
    if (summary.lastOutside > 0) out.comparedAfterOutside++;
    const valued: Record<string, true> = {};
    for (const r of level.rows) {
      if (r.kind !== "data" || valued[r.id]) continue;
      valued[r.id] = true;
      const s = byId[r.id];
      if (!s) {
        failing.values.push(level.path + "\n" + r.id);
        push(out.values, "not on server: " + r.id);
        continue;
      }
      for (const colId of Object.keys(r.raw)) {
        if (COLUMN_KIND[colId] === "row-selection") continue;
        if (sameValue(r.raw[colId], s.columns[colId])) continue;
        failing.values.push(level.path + "\n" + r.id + "\n" + colId);
        if (out.values.length >= MAX) continue;
        push(out.values, r.id + " " + colId + " grid " + JSON.stringify(r.raw[colId] ?? null) + " server " + JSON.stringify(s.columns[colId] ?? null) + lastWrite(server, levelKey, s.rowKey, colId));
      }
    }
    // Rows the level must show: all of them when the latest fetch, which
    // the grid's rows come from, was answered with every stored row.
    if (!summary.lastFetch || !summary.lastFetch.whole) continue;
    const shownExpanded: Record<string, boolean> = {};
    for (const r of level.rows) if (r.kind === "data") shownExpanded[r.id] = r.expanded === true;
    for (const s of stored) {
      if (s.kind !== null) continue;
      const id = host.makeRowId(level.path, s.rowKey);
      if (seen[id]) continue;
      if (s.parentKey !== null && !shownExpanded[host.makeRowId(level.path, s.parentKey)]) continue;
      failing.missing.push(level.path + "\n" + id);
      push(out.missing, "server row not shown: " + id);
    }
  }
}

/**
 * `derived=1`: a level's displayed footer rows and data rows' `qty` against
 * the server's footer total and stored values. The level is ready, told and
 * has nothing on top (the caller's gates).
 */
function compareDerived(
  out: ServerTruth,
  failing: { derived: string[] },
  server: Server,
  level: BLevel,
  levelKey: string,
  byId: Record<string, StoredRow>,
): void {
  const footer = typeof server.footer === "function" ? server.footer(levelKey) : null;
  for (const r of level.rows) {
    if (r.kind === "footer" && footer) {
      out.footersCompared++;
      if (sameValue(r.raw.qty, footer.columns.qty)) continue;
      failing.derived.push(level.path + "\nfooter");
      push(out.derived, level.path + " footer qty grid " + JSON.stringify(r.raw.qty ?? null) + " server " + JSON.stringify(footer.columns.qty ?? null));
    } else if (r.kind === "data") {
      const s = byId[r.id];
      if (!s || sameValue(r.raw.qty, s.columns.qty)) continue;
      failing.derived.push(level.path + "\n" + r.id);
      push(out.derived, r.id + " qty grid " + JSON.stringify(r.raw.qty ?? null) + " server " + JSON.stringify(s.columns.qty ?? null));
    }
  }
}

/** The ledger's last accepted write to a cell, for a mismatch message ("" when not kept). */
function lastWrite(server: Server, levelKey: string, rowKey: string, colId: string): string {
  let last: LedgerEntry | null = null;
  for (const e of server.ledger(0)) {
    if (e.kind !== "write" || e.outcome !== "stored" || e.levelKey !== levelKey || e.rowKey !== rowKey || e.colId !== colId) continue;
    if (!last || (e.applied ?? 0) > (last.applied ?? 0)) last = e;
  }
  return last ? " (last accepted write: " + last.origin + " arrived #" + last.arrival + " applied #" + last.applied + " answered #" + last.answer + " " + JSON.stringify(last.value) + ")" : "";
}
