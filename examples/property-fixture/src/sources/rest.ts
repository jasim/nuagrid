// `source=rest`: the grid's REST adapter (`restGridAdapter`) with one
// endpoint factory per level, backed by an in-process fake backend over the
// same seeded dataset. The page wraps the adapter (src/source-faults.ts,
// src/insert-log.ts, src/host.ts) and reads it through the grid's kernel
// (`syncGridDataSource`). The adapter's `refreshDelay` is the scenario's
// (`refreshDelay=MS`, src/params.ts; 50 ms by default): a level fetches
// again that long after its writes go quiet. No HTTP is involved, so Bombadil's `noHttpErrorCodes`
// never sees a fake failure.
//
// The backend shapes rows the way the in-memory source does, with the grid's
// own exported helpers (filter, tree filter, sort with each column's
// `compare`, slice), so backend and client order agree.
//
// This module owns the transport: when a call is taken into the store, how
// long its answer waits, and which injected faults fire. The store
// (server-store.ts) owns what is stored and the ledger. `serve` is the one
// place a grid call is taken in, waited on and answered.
//
// Ledger ticks and the grid. `serve` records a call's arrival synchronously
// inside the grid's endpoint call, before any wait, so a ledger `arrival` is
// the moment the grid sent the call. `close` stamps the answer before the
// awaiting endpoint resumes, so a ledger `answer` comes before the grid sees
// it. The settled rules' "nothing on top" gate (spec/lib/nothing-on-top.ts)
// orders a fetch's send after a write's answer by these two stamps; a wait
// before `arrive` would open it early without any error.
//
// When a call is taken in. By default the server takes each call into its
// store (reads a fetch's rows, applies a write, insert or delete) when it
// answers, after the latency, so the store changes in answer order and the
// entry's `applied` is `answer - 1`. With `apply=arrival` it takes each call
// in when it arrives (`applied` equals `arrival`) and only the answer waits,
// so the store changes in arrival order while answers can come back in
// another (with `reorder`, or with latency jitter). A refused call is never
// taken in, except under the scratch fault `store-then-refuse` (below).
//
// Faults. Every draw is keyed by seed, a tag, the endpoint or level and a
// call counter per endpoint and level, never by time, and is made in the
// task the call arrives in. Each fault is noted in the call's ledger entry
// (`faults`) when it takes effect, under the names below.
// - `failRate`: applies to `patchCell`, `insertNode` and
//   refetches: every fetch of a level key after its first on this server.
//   A level key's first fetch never fails through it.
// - `rootLoadFail`, `childLoadFail`: the first fetch of a root or child
//   level key (the grid's first load of that level) fails at that rate.
//   The grid builds one adapter level per level path and keeps it for the
//   data source's lifetime, across collapse and expand and a level built
//   again; only a remount (a new server) draws again.
// - `removeFail`: `removeNode` fails at that rate (it never fails otherwise).
//   A refusal is noted when the call is answered with the error.
// - `hang`: a call hangs at that rate: it is answered after `hangMs`
//   instead of its latency, or never at `hangMs=0`. Noted when the wait
//   starts, so a call never answered still shows it. A hung call is never
//   reordered.
// - `reorder`: at that rate a call's answer, once its latency has passed,
//   is given only after a call to the same level that arrived after it has
//   been answered: at once if one already was, else held until one is
//   (`reorder`), or for `REORDER_HOLD_MS` when none is (`reorder-timeout`).
//   Noted when the answer is released.
// Scratch faults (`setFault`, scratch specs only). They break the server's
// own contract, so the server-truth rules must catch them:
// - `drop-writes`: writes are answered as saved and not stored (noted by the
//   store when it takes the write in, if the row is stored).
// - `drop-inserts`: inserts are answered as saved (with the row) and not
//   stored, so the grid shows a row the server does not hold (noted by the
//   store when it takes the insert in, if the parent row is stored).
// - `store-then-refuse`: every insert that `failRate` does not refuse is
//   taken in (stored, or `no-row`), then answered with an error, so the
//   server holds a row the grid was told was not saved. Noted when answered,
//   like any refusal.
// Server modes (README "Server modes"). They make the server a different
// kind of server, not a faulty answer to one call:
// - `replica=sticky` (`readLag=TICKS`): fetches read a replica that trails
//   the primary by `readLag` ledger ticks but always has the grid's own
//   writes and inserts: read-your-writes and monotonic reads hold per cell.
//   Out-of-band changes show up `readLag` ticks late.
// - `lagRead`: at that rate a fetch reads a replica that has none of the
//   last `readLag` ticks' changes, the grid's own included: reads go back.
//   Noted as `lagRead`.
// - `missingValues`: at that rate a set's answer carries no `values`, so
//   the grid keeps the value it sent until a fetch says otherwise (the
//   adapter contract allows it). Noted as `missingValues`.
// - `normalize=1`: the server stores strings trimmed with blanks collapsed
//   and numbers rounded, and says so in the answers (unless `missingValues`
//   drops them).
// - `failAfter`: at that rate a write, insert or remove is taken in and then
//   answered with an error (`failRate` refuses before). Noted when answered.
// - `recreate`: at that rate a set to a row the server no longer stores
//   stores the row again, as an upserting server would. Noted as `recreate`
//   when it did.
// - `lateApply`: at that rate a write is answered with an error (the client
//   gives up on it) and applied `lateMs` later, after any write made since.
//   Noted as `lateApply`; the entry's `applied` is then after its `answer`.
// - `derived=1` (`shape=nested`): every parent's `qty` is the sum of its
//   children's, computed by the server; every set's and remove's answer
//   restates the level's footer total (`footerRows`) and the parent row's
//   `qty` (`parentValues`), and every fetch answers the footer. An insert's
//   answer is the saved row alone (the REST adapter's `insertNode`).
// - `clients=2`: a second client that writes to the same server: the view's
//   `peerInsert` (draft keys `d2-N`, apart from the grid's `d1-N`).
// Fetch answers out of order is `reorder` with `apply=arrival`.
// The root level's first fetch never hangs and is never held, so the grid
// always gets a first answer; only `rootLoadFail` can fail it.
//
// A failure is a rejected promise (or a rejected settled result) that the
// grid consumes; the fixture never logs and never drops a rejection.
//
// Duplicated answers. Every endpoint answers one call with one promise,
// and the REST adapter has no other channel to the grid, so a second
// answer to the same call cannot reach it: there is no duplicate fault.
//
// Lost answers. The fixture's endpoints never report a write as `unknown`:
// a refusal is a throw from a `commitEach` function, which the grid takes
// as refused.

import {
  commitEach,
  filterSourceNodes,
  filterTreeSourceNodes,
  restGridAdapter,
  sliceSourceNodes,
  sortSourceNodes,
  sourceOwnedRowQuery,
  type FetchPageResponse,
  type FooterRow,
  type GridAdapter,
  type GridSchema,
  type RestEndpointFactory,
  type RowQueryState,
  type TreeNode,
  type WriteAnswer,
  trailingEdge,
  type GridPath,
} from "@nuagrid/grid";
import { compileFixtureFilter } from "../../shared/filter";
import type { Dataset } from "../dataset";
import { jitteredLatency, keyedDraw, maxJitteredLatency } from "../random";
import { ROOT_LEVEL } from "../dataset";
import {
  createServerStore,
  levelKeyOf,
  type LedgerEntry,
  type LevelLink,
  type LevelSummary,
  type OutsideResult,
  type OutsideTarget,
  type ReadLag,
  type StoredNode,
  type StoredRow,
  type Verdict,
} from "./server-store";
import type { Scenario } from "../params";

/** What a grid call carries when it arrives (`arrive`, server-store.ts). */
type Arrival = Parameters<ReturnType<typeof createServerStore>["arrive"]>[0];

/** Child levels and unpaged roots ask for one page larger than any level. */
export const UNPAGED_PAGE_SIZE = 1_000_000;

/** How long a held answer (`reorder`) waits for a later call to its level to be answered. */
const REORDER_HOLD_MS = 3000;

export type RootPager = {
  rowQuery: RowQueryState<unknown>;
  /** The last `totalCount` the backend returned for the root level. */
  totalCount: number | null;
};

export type RestHooks = {
  /** Called once per runtime with the root level's query store. */
  onRootQuery(rowQuery: RowQueryState<unknown>): void;
  /** Called after each successful root fetch with its total row count. */
  onRootTotal(totalCount: number): void;
  onObserverError(error: unknown): void;
  /**
   * Test-only (paging probe): a root fetch started (returns a ticket the
   * fixture passes back), was answered, or failed.
   */
  onRootFetchStart?(): unknown;
  onRootFetchFailed?(ticket: unknown): void;
  onRootFetch?(ticket: unknown, entry: {
    page: number;
    pageSize: number;
    sort: Array<{ colId: string; direction: string }>;
    filter: string | null;
    totalCount: number;
    keys: string[];
  }): void;
  /** Test-only (paging probe): receives readers of the root rows' stored values and keys. */
  onRootStore?(
    read: (rowKey: string) => Record<string, unknown> | null,
    keys: () => string[],
  ): void;
};

function toStored(node: TreeNode): StoredNode {
  const children: Record<string, StoredNode[]> = {};
  for (const [name, value] of Object.entries(node.children ?? {})) {
    children[name] = (Array.isArray(value) ? value : [value]).map(toStored);
  }
  return {
    rowKey: node.rowKey,
    levelName: node.levelName,
    ...(node.kind ? { kind: node.kind } : {}),
    columns: { ...node.columns },
    children,
  };
}

function toWire(node: StoredNode): TreeNode {
  return {
    rowKey: node.rowKey,
    levelName: node.levelName,
    ...(node.kind ? { kind: node.kind as TreeNode["kind"] } : {}),
    columns: { ...node.columns },
  };
}

/** The fake backend's key for a grid level path (`levelKeyOf`, server-store.ts). */
export function restLevelKey(path: string): string {
  const edges: Array<{ parentRowKey: string; childLevelName: string }> = [];
  for (let p = path, edge = trailingEdge(p as GridPath); edge; p = edge.parentPath, edge = trailingEdge(p as GridPath)) {
    edges.unshift({ parentRowKey: String(edge.parentRowKey), childLevelName: edge.childLevelName });
  }
  const ancestors: LevelLink[] = [];
  let name = ROOT_LEVEL;
  for (const edge of edges) {
    ancestors.push({ levelName: name, rowKey: edge.parentRowKey });
    name = edge.childLevelName;
  }
  return levelKeyOf(ancestors, name);
}

function delay(ms: number): Promise<void> {
  // Even at 0 the call is asynchronous, so `source=rest` starts in
  // `initialLoading`, as with a real server.
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Test-only view of the fake backend, set on `window.__nuagridFixtureServer`
 * by each `restSource` (a remount replaces it with the new backend's). Specs
 * read it to compare the grid's rows with what the server holds; the grid
 * never sees it. Every function returns plain JSON and never throws.
 */
export type FixtureServerView = {
  /** Calls started so far, across every endpoint and level. */
  calls(): number;
  /** Calls started and not yet answered. */
  inFlight(): number;
  /**
   * The longest a grid call can wait on this server from its arrival to its
   * answer, in ms: the jittered latency at its longest
   * (`maxJitteredLatency`, src/random.ts), plus `REORDER_HOLD_MS` with
   * `reorder`, or a hung call's `hangMs` with `hang` when that is longer.
   * `null` when a call can hang for ever (`hang` with `hangMs=0`). Fixed for
   * the page: it comes from the scenario alone.
   */
  worstAnswerDelay(): number | null;
  /** The root level's rows as stored, in store order: `[rowKey, columns]`. */
  rootRows(): Array<[string, Record<string, unknown>]>;
  /**
   * Breaks the server on purpose, for the scratch specs that show a rule
   * can fail: `"drop-writes"` answers every write as saved without storing
   * it, `"drop-inserts"` answers every insert as saved without storing it,
   * `"store-then-refuse"` stores every insert and answers it with an error.
   * `null` (the default) is the normal server. Throws on an unknown fault.
   */
  setFault(fault: ScratchFault | null): void;
  /**
   * The query of a level's latest fetch (`levelKey`: the ancestors'
   * `level:rowKey` and the level name, joined with "/"), once it was answered:
   * the grid only applies the answer to its latest request, so these are the
   * sort and filter the rows on screen were shaped by. `clean` is false when
   * a write to that level was in flight at the fetch's start or has started
   * since (the rows then hold values the server did not sort or filter).
   * `null` before the first answer, while the latest fetch is in flight, and
   * after it failed.
   */
  applied?(levelKey: string): AppliedQuery | null;

  // Server truth (src/sources/server-store.ts). Each returns plain JSON and
  // never throws; a bad argument gives an empty or `ok: false` answer.

  /** This server instance, from 1 on the page (a remount builds the next). */
  gen(): number;
  /** The ledger's clock: the last tick given to an arrival or an answer (0: none). */
  tick(): number;
  /**
   * Ledger entries that arrived or were answered after tick `since`, in
   * arrival order (only the last 500 are kept; `ledgerDropped()` counts the
   * rest). Pass the `tick()` you read last to read incrementally.
   */
  ledger(since: number): LedgerEntry[];
  ledgerDropped(): number;
  /** Per-level summary that never drops: fetch count, latest fetch (with `whole`: answered with every stored row), latest answered fetch, latest out-of-band change. */
  level(levelKey: string): LevelSummary;
  /** The server's level key for a grid level path. */
  levelKey(path: string): string;
  /** A level's stored rows in store order, with a tree row's `parentKey`; null when no stored level has that key. */
  rows(levelKey: string): StoredRow[] | null;
  /** Out of band: sets one stored cell (not `id` or a tree's parent key); the grid learns of it only through a later fetch. */
  outsideWrite(target: OutsideTarget, colId: string, value: unknown): OutsideResult;
  /** Out of band: inserts a row (see `outsideInsert` in server-store.ts for where). */
  outsideInsert(target: OutsideTarget): OutsideResult;
  /** Out of band: deletes a row with its child lists and tree descendants. */
  outsideDelete(target: OutsideTarget): OutsideResult;
  /** The server's modes, as the URL set them (see `ServerModes`). */
  modes(): ServerModes;
  /** `clients=2`: the second client saves a draft of its own, a row `d2-N` at the end of the root level; `ok: false` without `clients=2`. */
  peerInsert(): OutsideResult;
  /** `clients=2`: the key `peerInsert` takes next; null without `clients=2`. */
  peerNextKey(): string | null;
  /** `derived=1`: the footer total the server restates for a level, from what it stores (null: not derived, or no such level). */
  footer(levelKey: string): { rowKey: string; columns: Record<string, unknown> } | null;
};

/** The server modes of a page (README "Server modes"), plain JSON. */
export type ServerModes = {
  replica: "none" | "sticky";
  readLag: number;
  lagRead: number;
  missingValues: number;
  failAfter: number;
  recreate: number;
  lateApply: number;
  lateMs: number;
  normalize: boolean;
  derived: boolean;
  clients: 1 | 2;
  /**
   * No mode changes what a fetch answers or a write stores beyond the
   * default linearizable server (`failRate`, `reorder`, `hang`, `apply` and
   * latency never do): once a refresh lands with nothing in flight, the grid
   * equals the server (`settledEqualsServer`).
   */
  wellBehaved: boolean;
};

export function serverModes(scenario: Scenario): ServerModes {
  const { replica, readLag, lagRead, missingValues, failAfter, recreate, lateApply, lateMs, normalize, derived, clients } = scenario;
  const wellBehaved = replica === "none" && lagRead === 0 && missingValues === 0 && failAfter === 0 && recreate === 0 && lateApply === 0 && !normalize;
  return { replica, readLag, lagRead, missingValues, failAfter, recreate, lateApply, lateMs, normalize, derived, clients, wellBehaved };
}

/** The scratch faults `setFault` takes (see the header); it throws on any other. */
const SCRATCH_FAULTS = ["drop-writes", "drop-inserts", "store-then-refuse"] as const;
export type ScratchFault = (typeof SCRATCH_FAULTS)[number];

export type AppliedQuery = {
  sort: Array<{ colId: string; direction: string }>;
  filter: string | null;
  clean: boolean;
};

declare global {
  interface Window {
    __nuagridFixtureServer?: FixtureServerView;
  }
}

/** Server instances built on this page, for `gen()`. */
let serverGen = 0;

/** Never throws: an out-of-band call with a bad argument answers `ok: false`. */
function guarded(kind: OutsideResult["kind"], run: () => OutsideResult): OutsideResult {
  try {
    return run();
  } catch (error) {
    return { ok: false, kind, reason: "threw: " + String(error) };
  }
}

export function restSource(
  schema: GridSchema,
  dataset: Dataset,
  scenario: Scenario,
  hooks: RestHooks,
): { adapter: GridAdapter & { readonly rootPath: GridPath }; serverGen: number } {
  // Returns the adapter and its server's `gen()`, which the insert log
  // stamps on each insert this adapter sends (src/insert-log.ts).
  // Built inside the runtime's `create`, so a remount starts again from the
  // generated dataset and edits are lost, as if the server had been reset.
  const childLevels: Record<string, readonly string[]> = {};
  const parentKeyField: Record<string, string | undefined> = {};
  for (const [levelName, level] of Object.entries(schema.levels)) {
    childLevels[levelName] = (level.childLevels ?? []).map(String);
    parentKeyField[levelName] = level.tree ? String(level.tree.parentKeyField) : undefined;
  }
  const store = createServerStore(
    dataset.nodes.map(toStored),
    { rootLevel: schema.rootLevel, childLevels, parentKeyField },
    ++serverGen,
    { normalize: scenario.normalize, derived: scenario.derived },
  );
  const root = store.root;
  const calls = new Map<string, number>();
  hooks.onRootStore?.(
    (rowKey) => root.find((node) => node.rowKey === rowKey)?.columns ?? null,
    () => root.map((node) => node.rowKey),
  );
  let started = 0;
  let inFlight = 0;
  let fault: ScratchFault | null = null;
  // Per level key: the latest fetch, and a tick per write start and end.
  const latestFetch = new Map<string, {
    query: Omit<AppliedQuery, "clean">;
    writeTick: number;
    writesInFlight: number;
  }>();
  const writeTicks = new Map<string, number>();
  const writesInFlight = new Map<string, number>();
  async function writing<T>(levelKey: string, body: () => Promise<T>): Promise<T> {
    writeTicks.set(levelKey, (writeTicks.get(levelKey) ?? 0) + 1);
    writesInFlight.set(levelKey, (writesInFlight.get(levelKey) ?? 0) + 1);
    try {
      return await tracked(body);
    } finally {
      writeTicks.set(levelKey, (writeTicks.get(levelKey) ?? 0) + 1);
      writesInFlight.set(levelKey, (writesInFlight.get(levelKey) ?? 1) - 1);
    }
  }
  // Counts a call from its start until its answer (or failure) is returned.
  async function tracked<T>(body: () => Promise<T>): Promise<T> {
    started++;
    inFlight++;
    try {
      return await body();
    } finally {
      inFlight--;
    }
  }
  // The bound `respond` keeps to: a latency then a hold, or a hang.
  const answeredBy = maxJitteredLatency(scenario.latency) + (scenario.reorder > 0 ? REORDER_HOLD_MS : 0);
  const worstAnswerDelay =
    scenario.hang === 0 ? answeredBy : scenario.hangMs === 0 ? null : Math.max(answeredBy, scenario.hangMs);
  window.__nuagridFixtureServer = Object.freeze({
    calls: () => started,
    inFlight: () => inFlight,
    worstAnswerDelay: () => worstAnswerDelay,
    setFault: (next) => {
      if (next !== null && SCRATCH_FAULTS.indexOf(next) < 0) throw new Error(`fixture: unknown scratch fault ${JSON.stringify(next)}`);
      fault = next;
    },
    applied: (levelKey) => {
      const latest = latestFetch.get(levelKey);
      if (!latest || store.level(levelKey).lastFetch?.outcome !== "stored") return null;
      return {
        sort: latest.query.sort.map((s) => ({ ...s })),
        filter: latest.query.filter,
        clean: latest.writesInFlight === 0 && latest.writeTick === (writeTicks.get(levelKey) ?? 0),
      };
    },
    rootRows: () => {
      try {
        return root.map((node): [string, Record<string, unknown>] => [
          node.rowKey,
          JSON.parse(JSON.stringify(node.columns)) as Record<string, unknown>,
        ]);
      } catch {
        return [];
      }
    },
    gen: () => store.gen,
    tick: () => store.tick(),
    ledger: (since) => store.ledger(Number(since) || 0),
    ledgerDropped: () => store.ledgerDropped(),
    level: (levelKey) => store.level(String(levelKey)),
    levelKey: (path) => {
      try {
        return restLevelKey(String(path));
      } catch {
        return "";
      }
    },
    rows: (levelKey) => store.rows(String(levelKey)),
    outsideWrite: (target, colId, value) => guarded("write", () => store.outsideWrite(target, colId, value)),
    outsideInsert: (target) => guarded("insert", () => store.outsideInsert(target)),
    outsideDelete: (target) => guarded("delete", () => store.outsideDelete(target)),
    modes: () => serverModes(scenario),
    peerInsert: () => (scenario.clients === 2 ? guarded("insert", () => store.peerInsert()) : { ok: false as const, kind: "insert" as const, reason: "no second client (clients=2)" }),
    peerNextKey: () => (scenario.clients === 2 ? store.peerNextKey() : null),
    footer: (levelKey) => (scenario.derived ? store.footer(String(levelKey)) : null),
  });

  function nextCall(endpoint: string, levelKey: string): number {
    const key = `${endpoint} ${levelKey}`;
    const n = calls.get(key) ?? 0;
    calls.set(key, n + 1);
    return n;
  }

  /** One seeded draw against `rate`; never drawn at 0. */
  function drawn(rate: number, ...parts: readonly (string | number)[]): boolean {
    return rate > 0 && keyedDraw(scenario.seed, ...parts) < rate;
  }

  function fails(endpoint: string, levelKey: string, n: number, part = 0): boolean {
    return drawn(scenario.failRate, "fail", endpoint, levelKey, n, part);
  }

  /**
   * What a write, insert or remove is refused with, if anything: its own
   * refusal (`base`: `failRate`, `removeFail`, `store-then-refuse`), else
   * `failAfter` (taken in, then refused) or `lateApply` (refused now,
   * applied `lateMs` later).
   */
  function writeFault(
    endpoint: string,
    levelKey: string,
    n: number,
    base: string | null,
  ): { refusal: string | null; takenIn: boolean; lateMs?: number } {
    if (base !== null) return { refusal: base, takenIn: base === "store-then-refuse" };
    if (drawn(scenario.failAfter, "failAfter", endpoint, levelKey, n)) return { refusal: "failAfter", takenIn: true };
    if (drawn(scenario.lateApply, "lateApply", endpoint, levelKey, n)) return { refusal: "lateApply", takenIn: false, lateMs: scenario.lateMs };
    return { refusal: null, takenIn: false };
  }

  /** `derived`: what an answer restates (the level's footer total and the parent row's derived value), from the store as it is now. */
  function restated(levelKey: string): Pick<WriteAnswer, "footerRows" | "parentValues"> {
    if (!scenario.derived) return {};
    const footer = store.footer(levelKey);
    const parentValues = store.parentValues(levelKey);
    return { ...(footer ? { footerRows: [footer as FooterRow] } : {}), ...(parentValues ? { parentValues } : {}) };
  }

  const onArrival = scenario.applyOn === "arrival";
  // Answers held for `reorder`, per level key: each waits for a call that
  // arrived after `after` to be answered.
  const held = new Map<string, Array<{ after: number; release: () => void }>>();
  // Per level key, the latest arrival among the calls answered so far.
  const answeredUpTo = new Map<string, number>();

  /**
   * Hands a call's answer back: closes its ledger entry, then releases the
   * answers held for calls to the level that arrived before it. They resume
   * in a later task, so the grid has taken this answer first.
   */
  function close(entry: LedgerEntry, verdict: Verdict): void {
    store.answer(entry, verdict);
    if (entry.arrival > (answeredUpTo.get(entry.levelKey) ?? 0)) answeredUpTo.set(entry.levelKey, entry.arrival);
    for (const waiter of (held.get(entry.levelKey) ?? []).slice()) {
      if (waiter.after < entry.arrival) waiter.release();
    }
  }

  /**
   * Waits until a call's answer may be handed back: its latency, or for a
   * hung call `hangMs` (forever at 0); then, for a reordered call, until a
   * call to its level that arrived after it has been answered. Both draws
   * are made before the first wait, in the call's arrival task. `exempt`:
   * the root level's first fetch, which never hangs and is never held.
   */
  async function respond(
    endpoint: string,
    levelKey: string,
    n: number,
    entries: readonly LedgerEntry[],
    exempt: boolean,
  ): Promise<void> {
    const last = entries[entries.length - 1];
    const hangs = !exempt && drawn(scenario.hang, "hang", endpoint, levelKey, n);
    const reorders = !exempt && !hangs && last !== undefined && drawn(scenario.reorder, "reorder", endpoint, levelKey, n);
    if (hangs) {
      for (const entry of entries) store.noteFault(entry, "hang");
      await (scenario.hangMs === 0 ? new Promise<void>(() => {}) : delay(scenario.hangMs));
      return;
    }
    await delay(latencyFor(endpoint, levelKey, n));
    if (!reorders) return;
    let fault = "reorder";
    // Not held when a later call to the level was answered during the latency.
    if ((answeredUpTo.get(levelKey) ?? 0) <= last.arrival) {
      const waiting = held.get(levelKey) ?? [];
      held.set(levelKey, waiting);
      const byLater = await new Promise<boolean>((resolve) => {
        const leave = () => {
          waiting.splice(waiting.indexOf(waiter), 1);
          clearTimeout(timer);
        };
        const waiter = {
          after: last.arrival,
          release: () => {
            leave();
            setTimeout(() => resolve(true), 0);
          },
        };
        const timer = setTimeout(() => {
          leave();
          resolve(false);
        }, REORDER_HOLD_MS);
        waiting.push(waiter);
      });
      if (!byLater) fault = "reorder-timeout";
    }
    for (const entry of entries) store.noteFault(entry, fault);
  }

  /**
   * One grid call, from arrival to answer, for each of its parts (the one
   * fetch, cell write, insert or remove of each endpoint call). Each part
   * arrives in order, and with `apply=arrival` is taken in before the next
   * arrives; then the call waits (`respond`); then each part is answered in
   * order: a refused part with its fault, never taken in unless it is
   * `takenIn` (then taken in as any other part, and refused all the same),
   * any other part taken in now unless it was at arrival. Returns per part
   * the take-in's result, or the fault that refused it. The one place that
   * decides a call is answered with an error.
   */
  async function serve<T>(
    endpoint: string,
    levelKey: string,
    n: number,
    exempt: boolean,
    parts: ReadonlyArray<{
      call: Arrival;
      refusal: string | null;
      /** A refused part is taken in first (the scratch fault `store-then-refuse`, `failAfter`). */
      takenIn?: boolean;
      /** A refused part is taken in this many ms after its answer (`lateApply`). */
      lateMs?: number;
      takeIn: (entry: LedgerEntry) => { result: T; verdict: Verdict };
    }>,
  ): Promise<Array<{ refused: string } | { refused: null; result: T }>> {
    const arrived = parts.map((part) => {
      const entry = store.arrive(part.call);
      const taken = onArrival && (part.refusal === null || part.takenIn === true) ? part.takeIn(entry) : null;
      return { part, entry, taken };
    });
    await respond(endpoint, levelKey, n, arrived.map(({ entry }) => entry), exempt);
    return arrived.map(({ part, entry, taken }) => {
      if (part.refusal !== null) {
        if (part.takenIn === true && taken === null) part.takeIn(entry);
        store.noteFault(entry, part.refusal);
        close(entry, { outcome: "refused" });
        if (part.lateMs !== undefined) setTimeout(() => part.takeIn(entry), part.lateMs);
        return { refused: part.refusal };
      }
      const done = taken ?? part.takeIn(entry);
      close(entry, done.verdict);
      return { refused: null, result: done.result };
    });
  }

  function latencyFor(endpoint: string, levelKey: string, n: number): number {
    return jitteredLatency(scenario.seed, scenario.latency, "latency", endpoint, levelKey, n);
  }

  const endpoint =
    (levelName: string): RestEndpointFactory<unknown> =>
    ({ ancestors }) => {
      const levelSchema = schema.levels[levelName]!;
      const isRoot = ancestors.length === 0;
      const levelKey = levelKeyOf(
        ancestors.map((a) => ({ levelName: a.levelName, rowKey: String(a.rowKey) })),
        levelName,
      );
      const pageSize = isRoot && scenario.pageSize !== null ? scenario.pageSize : UNPAGED_PAGE_SIZE;
      const rowQuery = sourceOwnedRowQuery<unknown>({ page: 0, pageSize });
      if (isRoot) hooks.onRootQuery(rowQuery);
      // The grid builds a level path's adapter level once for the data
      // source's lifetime (again only for a path renamed to a saved key), so
      // the factory runs once per level key, and its first fetch is the
      // grid's first load of the level.
      let loaded = false;
      const [loadFault, loadFailRate] = isRoot
        ? (["rootLoadFail", scenario.rootLoadFail] as const)
        : (["childLoadFail", scenario.childLoadFail] as const);

      return {
        rowQuery,
        onObserverError: hooks.onObserverError,
        fetchPage: (req): Promise<FetchPageResponse> => tracked(async () => {
          const n = nextCall("fetch", levelKey);
          const first = !loaded;
          loaded = true;
          const ticket = isRoot ? hooks.onRootFetchStart?.() : undefined;
          const record = {
            query: {
              sort: (req.sort ?? []).map((s) => ({ colId: String(s.colId), direction: String(s.direction) })),
              filter: typeof req.filter === "string" ? req.filter : null,
            },
            writeTick: writeTicks.get(levelKey) ?? 0,
            writesInFlight: writesInFlight.get(levelKey) ?? 0,
          };
          latestFetch.set(levelKey, record);
          const refusal =
            n > 0 && fails("fetch", levelKey, n) ? "failRate"
            : first && drawn(loadFailRate, loadFault, levelKey, n) ? loadFault
            : null;
          const [served] = await serve("fetch", levelKey, n, isRoot && first, [{
            call: { origin: "grid", kind: "fetch", levelKey, rowKey: null, colId: null, value: record.query },
            refusal,
            // Reads the level and shapes the answer as the backend would.
            takeIn: (entry) => {
              // A replica read trails the store (`replica`, `lagRead`).
              const lagged = drawn(scenario.lagRead, "lagRead", "fetch", levelKey, n);
              if (lagged) store.noteFault(entry, "lagRead");
              const lag: ReadLag | undefined = lagged
                ? { ticks: scenario.readLag, own: "hidden" }
                : scenario.replica === "sticky"
                  ? { ticks: scenario.readLag, own: "visible" }
                  : undefined;
              let nodes: readonly TreeNode[] = store.readLevel(entry, lag).map(toWire);
              let treeContextRowKeys: readonly string[] | undefined;
              const predicate = compileFixtureFilter(req.filter);
              if (levelSchema.tree) {
                if (predicate) {
                  const filtered = filterTreeSourceNodes(nodes, predicate, {
                    parentKeyField: levelSchema.tree.parentKeyField,
                  });
                  nodes = filtered.nodes;
                  treeContextRowKeys = filtered.contextRowKeys;
                }
              } else {
                nodes = filterSourceNodes(nodes, predicate);
              }
              nodes = sortSourceNodes(nodes, req.sort, levelSchema.columns);
              const totalCount = nodes.length;
              nodes = sliceSourceNodes(nodes, {
                offset: req.page * req.pageSize,
                limit: req.pageSize,
              });
              const response: FetchPageResponse = {
                nodes,
                totalCount,
                ...(isRoot && dataset.footerRows ? { footerRows: dataset.footerRows } : {}),
                ...(scenario.derived ? restated(levelKey) : {}),
                ...(treeContextRowKeys ? { treeContextRowKeys } : {}),
              };
              const keys = nodes.map((node) => node.rowKey);
              return { result: { response, totalCount, keys }, verdict: { outcome: "stored", keys, whole: !predicate && nodes.length === totalCount } };
            },
          }]);
          if (served!.refused !== null) {
            if (isRoot) hooks.onRootFetchFailed?.(ticket);
            throw new Error(`fixture: fetch ${n} of ${levelKey} failed`);
          }
          const { response, totalCount, keys } = served!.result;
          if (isRoot) hooks.onRootTotal(totalCount);
          if (isRoot) {
            hooks.onRootFetch?.(ticket, {
              page: req.page,
              pageSize: req.pageSize,
              sort: (req.sort ?? []).map((s) => ({ colId: String(s.colId), direction: String(s.direction) })),
              filter: typeof req.filter === "string" ? req.filter : null,
              totalCount,
              keys,
            });
          }
          return response;
        }),
        // One call per op: the grid's commits reach this server through
        // `commitEach`, so the calls of one commit run together.
        commit: commitEach({
          patchCell: ({ rowKey, colId, value }) => writing(levelKey, async () => {
            const n = nextCall("patch", levelKey);
            const faulted = writeFault("patch", levelKey, n, fails("patch", levelKey, n) ? "failRate" : null);
            const bare = drawn(scenario.missingValues, "missingValues", "patch", levelKey, n);
            const recreates = drawn(scenario.recreate, "recreate", "patch", levelKey, n);
            const [served] = await serve("patch", levelKey, n, false, [{
              call: { origin: "grid", kind: "write", levelKey, rowKey: String(rowKey), colId: String(colId), value },
              ...faulted,
              takeIn: (entry) => {
                const verdict = store.applyGridWrite(entry, value, fault === "drop-writes" ? fault : null, recreates);
                if (bare) store.noteFault(entry, "missingValues");
                return { result: { stored: verdict.outcome === "stored" ? verdict.value : value, ...restated(levelKey) }, verdict };
              },
            }]);
            if (served!.refused !== null) throw new Error(`fixture: write ${n} refused`);
            const { stored, ...restate } = served!.result;
            if (bare) {
              // The answer leaves its values out (the adapter contract allows it).
              return restate satisfies WriteAnswer;
            }
            return { values: { [colId]: stored }, ...restate } satisfies WriteAnswer;
          }),
          insertNode: ({ node, atIndex }) => writing(levelKey, async () => {
            const n = nextCall("insert", levelKey);
            const base = fails("insert", levelKey, n) ? "failRate" : fault === "store-then-refuse" ? fault : null;
            const [served] = await serve("insert", levelKey, n, false, [{
              call: { origin: "grid", kind: "insert", levelKey, rowKey: String(node.rowKey), colId: null, value: node.columns },
              ...writeFault("insert", levelKey, n, base),
              takeIn: (entry) => {
                const inserted = store.applyGridInsert(entry, levelName, { rowKey: String(node.rowKey), columns: node.columns }, atIndex, fault === "drop-inserts" ? fault : null);
                return { result: { stored: inserted.stored }, verdict: inserted.verdict };
              },
            }]);
            if (served!.refused !== null) throw new Error(`fixture: insert ${n} refused`);
            // The REST adapter's `insertNode` answers the saved row alone, so an insert
            // restates nothing; the refresh after it brings the parent and the footer.
            return toWire(served!.result.stored);
          }),
          removeNode: ({ rowKey }) => writing(levelKey, async () => {
            const n = nextCall("remove", levelKey);
            const [served] = await serve("remove", levelKey, n, false, [{
              call: { origin: "grid", kind: "delete", levelKey, rowKey: String(rowKey), colId: null, value: null },
              ...writeFault("remove", levelKey, n, drawn(scenario.removeFail, "removeFail", levelKey, n) ? "removeFail" : null),
              takeIn: (entry) => {
                const verdict = store.applyGridDelete(entry);
                return { result: restated(levelKey), verdict };
              },
            }]);
            if (served!.refused !== null) throw new Error(`fixture: remove ${n} refused`);
            return scenario.derived ? served!.result : undefined;
          }),
        }),
        ...(scenario.drafts
          ? {
              // A draft row is offered only on the last page.
              canAppendRow: ({ request, visibleCount, totalCount }) =>
                totalCount === undefined ||
                request.page * request.pageSize + visibleCount >= totalCount,
            }
          : {}),
      };
    };

  const endpoints: Record<string, RestEndpointFactory<unknown>> = {};
  for (const levelName of Object.keys(schema.levels)) {
    endpoints[levelName] = endpoint(levelName);
  }
  return {
    adapter: restGridAdapter<unknown>({ schema, endpoints, refreshDelay: scenario.refreshDelay }),
    serverGen: store.gen,
  };
}
