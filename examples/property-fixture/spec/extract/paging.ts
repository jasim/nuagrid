// Reader for the paging rules (properties/paging.ts): what the root level of
// a paged `source=rest` page shows on screen, compared with what the fake
// server answered and holds.
//
// Two independent sides are compared, and the reader holds no model of the
// grid's own logic:
// - the screen (the DOM the grid renders): the root's data rows in order, its
//   status (`data-grid-status`, the status band), the cursor cell
//   (`data-cell-status="focus"`/`"editing"`), range cells
//   (`"in-selection"`), selected rows (`aria-selected`), write marks, and
//   the text of the cells whose text is their stored value (`id`, `name`,
//   `due`: no formatting);
// - the server side, through the fixture's paging probe
//   (`window.__nuagridFixturePaging`, `src/paging-probe.ts`): the page asked
//   for, the root fetches the fake server answered (row keys in order, total,
//   start number), failed fetches, boundary-load calls, and the stored rows.
//
// The debug bridge is used only where the screen has no plain equivalent:
// the level's sort and filter (to group pages into walks) and the raw values
// of the formatted columns (`qty`, `price`, `color`, `done`), compared with
// the server's stored values. The write count (to tell when stored rows may
// have moved) is `writeCount` (extract/debug.ts): the writes the grid made
// (the counting data source) and the ops that reached the data source's
// adapter (`__nuagridHost.sourceWriteSeq()`, src/host.ts). The insert log (`window.__nuagridFixtureInserts`,
// src/insert-log.ts) says when a row insert is still unanswered or was
// answered since the previous state: an insert is a write until its answer
// lands, as the grid adds the saved row then. The fake server's ledger
// (`window.__nuagridFixtureServer`) gates the row comparison (below).
//
// The rows a filtered walk must show are the stored rows the spec-local filter
// contract accepts (`matcherFor`, extract/sort-filter.ts), not the fake server's
// own filter.
//
// It returns `null` when the probe is absent (no paging) or the root is not
// on screen; every rule then passes. Each check comes back as a short
// message, or `null` when it holds.
//
// "Settled": the root is on screen, not refreshing, shows no status band and
// no pending write, the latest root fetch started has been answered, and no
// boundary load of this generation is still pending (with `boundaryDelay`
// the root stays `ready` while the page waits to turn; without it a pending
// load always comes with a refreshing root). The grid keeps only its latest
// request while the fake server answers every request, so a superseded fetch
// can answer late; the probe numbers fetches by start, and only the latest
// started one counts. The rows on screen are compared with that fetch's
// answer only when, besides, the root has nothing on top (`nothingOnTop`,
// lib/nothing-on-top.ts): its last fetch was sent after the answer of every
// grid write, insert and remove that reaches it, and none is in flight.
//
// A boundary turn is judged only when its call is the one the grid waits on
// (shared/paging-probe.ts `currentBoundaryCall`): with `boundaryDelay`, a
// newer call can supersede it before its turn starts.
//
// Memory on `window` (gone on reload, reset when the probe's generation
// changes on a remount): the previous state's rows, cursor and selection, the
// rows each page showed per walk, and when each row was last shown selected.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import columnsJson from "../../shared/columns.json";
import { SEL, colIdOf, levelRoots, ownedBy, pathOf, rowIdOf, rowsOfLevel } from "../lib/dom.ts";
import { levelOrder } from "./core.ts";
import { writeCount } from "./debug.ts";
import { matcherFor } from "./sort-filter.ts";
import { currentRuntimeId } from "./lifecycle.ts";
import { nothingOnTop } from "../lib/nothing-on-top.ts";
import type { LedgerEntry, LevelSummary } from "../../src/sources/server-store.ts";
import { currentBoundaryCall, type PagingBoundary, type PagingFetch, type PagingProbe } from "../../shared/paging-probe.ts";

const KEY = "__nuagridSpecPaging";
const MAX = 5;
/** Columns whose cell text is the stored value as it is. */
const TEXT_COLUMNS = ["id", "name", "due"];

type BridgeLevel = {
  path: string;
  sort: Array<{ colId: string; direction: string }> | null;
  filter: unknown;
  rows: Array<{ id: string; kind: string; raw: Record<string, unknown> }>;
};
type Bridge = {
  runtime(): string;
  levels(): BridgeLevel[];
  interaction(): { perLevel: Record<string, { selectedRowIds?: string[] } | undefined> };
  windowing?(): { rows: boolean; columns: boolean };
};

type Walk = { total: number; pages: Map<number, string[]>; completed: boolean };

type Memory = {
  generation: number;
  prev: {
    keys: string[];
    query: string;
    writes: number;
    /** Row inserts the data source had answered (the insert log). */
    insertsAnswered: number;
    cursorRow: string | null;
    cursorCol: string | null;
    settled: boolean;
  } | null;
  /** Fetch starts in the last state with a write pending or new: later fetches read every write. */
  dirtyStart: number;
  /** The newest boundary call `seq` seen by the end of the previous state. */
  boundarySeen: number;
  /** The newest boundary call seen landed by the end of the previous state. */
  landedSeen: number;
  walks: Map<string, Walk>;
  /** Per row key: whether it was selected the last time it was on screen. */
  wasSelected: Map<string, boolean>;
  stats: { walksCompleted: number; filteredWalksCompleted: number; buttonTurns: number; boundaryTurns: number; turnsChecked: number; valueChecks: number };
};

function memoryOf(window: Window, generation: number): Memory {
  const w = window as unknown as Record<string, Memory | undefined>;
  let m = w[KEY];
  if (!m || m.generation !== generation) {
    m = {
      generation,
      prev: null,
      dirtyStart: 0,
      boundarySeen: 0,
      landedSeen: 0,
      walks: new Map(),
      wasSelected: new Map(),
      stats: { walksCompleted: 0, filteredWalksCompleted: 0, buttonTurns: 0, boundaryTurns: 0, turnsChecked: 0, valueChecks: 0 },
    };
    w[KEY] = m;
  }
  return m;
}

function keyOf(rowId: string): string {
  const i = rowId.lastIndexOf("#");
  return i < 0 ? rowId : rowId.slice(i + 1);
}

function short(list: string[]): string {
  return list.slice(0, MAX).join("; ") + (list.length > MAX ? " (+" + (list.length - MAX) + ")" : "");
}

function json(v: unknown): string {
  try {
    return JSON.stringify(v === undefined ? null : v);
  } catch {
    return "?";
  }
}

export type PagingDigest = {
  page: number;
  pageSize: number;
  lastPage: number;
  settled: boolean;
  refreshing: boolean;
  band: string | null;
  boundaryMode: boolean;
  /** Data rows on screen. */
  n: number;
  /** Index of the cursor's row among the data rows on screen, or -1. */
  cursorIndex: number;
  fetchStarts: number;
  fetchFailures: number;
  /**
   * The latest boundary call: its direction, pages, and how the load the
   * page handed the grid settled (`settled`: the probe's value, see
   * `BoundarySettled` in src/paging-probe.ts).
   */
  lastBoundary: { seq: number; direction: string; fromPage: number; toPage: number | null; settled: string | null } | null;
  // Checks: `null` holds, else a message.
  rows: string | null;
  walk: string | null;
  turnCursor: string | null;
  turnRange: string | null;
  turnSelection: string | null;
  values: string | null;
  failureUnshown: boolean;
  stats: Record<string, number>;
  errors: string[];
};

export const paging = extract((state: State): JSON => {
  try {
    return read(state) as unknown as JSON;
  } catch (e) {
    return { errors: ["paging: " + String(e)] } as unknown as JSON;
  }
});

type PagingServer = { ledger(since: number): LedgerEntry[]; level(levelKey: string): LevelSummary; levelKey(path: string): string };

function read(state: State): PagingDigest | null {
  const { document, window } = state;
  const probe = (window as unknown as { __nuagridFixturePaging?: PagingProbe }).__nuagridFixturePaging;
  if (!probe) return null;
  const pager = probe.pager();
  const rootPath = columnsJson.rootLevel;
  const root = levelRoots(document).find((r) => pathOf(r) === rootPath);
  if (!pager || !root) return null;
  const m = memoryOf(window, probe.generation);
  const errors: string[] = [];

  // ---- Bridge: grouping key, formatted columns' values. Write count:
  // writes made (the counting data source) and writes that reached the
  // source (the test page's recorder), `writeCount`.
  const bridge = (window as unknown as { __nuagridDebug?: Bridge }).__nuagridDebug;
  let level: BridgeLevel | undefined;
  if (bridge && bridge.runtime() === "live") level = bridge.levels().find((l) => l.path === rootPath);
  const writes = writeCount(window);
  // Under a declared row window (README, "Windowed rules") the page's rows
  // are the root level's displayed data rows (the bridge's), mounted or not;
  // the screen holds a window of them. Otherwise the page's rows are the
  // rows on screen, as before.
  const windowed = !!bridge && !!bridge.windowing && bridge.windowing().rows === true && !!level;

  // ---- Screen
  const rowEls = rowsOfLevel(root).filter((r) => r.getAttribute("data-row-kind") === "data");
  const domKeys = rowEls.map((r) => keyOf(r.getAttribute("data-row-id") ?? ""));
  const keys = windowed ? level!.rows.filter((r) => r.kind === "data").map((r) => keyOf(r.id)) : domKeys;
  const n = keys.length;
  const joined = keys.join("\n");
  const refreshing = root.getAttribute("data-grid-status") === "refreshing";
  let band: string | null = null;
  for (const b of Array.from(document.querySelectorAll(SEL.levelStatus))) {
    if (b.getAttribute("data-grid-path") === rootPath) band = b.getAttribute("data-grid-status");
  }
  const focusCells = ownedBy(root, SEL.cursorCell);
  const cursorRow = focusCells.length ? keyOf(rowIdOf(focusCells[0]) ?? "") : null;
  const cursorCol = focusCells.length ? colIdOf(focusCells[0]) : null;
  const cursorIndex = cursorRow === null ? -1 : keys.indexOf(cursorRow);
  const rangeCells = ownedBy(root, '[data-grid-part="cell"][data-cell-status="in-selection"]').length;
  const selected = windowed
    ? new Set(((bridge!.interaction().perLevel[rootPath] || {}).selectedRowIds || []).map(keyOf))
    : new Set(rowEls.filter((r) => r.getAttribute("aria-selected") === "true").map((r) => keyOf(r.getAttribute("data-row-id") ?? "")));
  const marked = new Set<string>();
  let pending = false;
  for (const c of ownedBy(root, "[data-cell-write]")) {
    marked.add(keyOf(rowIdOf(c) ?? "") + "|" + (colIdOf(c) ?? ""));
    if (c.getAttribute("data-cell-write") === "pending") pending = true;
  }

  const query = level
    ? (level.sort ?? []).map((s) => s.colId + ":" + s.direction).join(",") + "|" + (typeof level.filter === "string" ? level.filter : "")
    : "?";
  const filtered = !!level && typeof level.filter === "string" && level.filter.trim() !== "";

  // ---- Server side
  const { page, pageSize, totalCount } = pager;
  const lastPage = totalCount === null ? 0 : Math.max(0, Math.ceil(totalCount / pageSize) - 1);
  let latest: PagingFetch | null = null;
  for (let i = probe.fetches.length - 1; i >= 0; i--) {
    const f = probe.fetches[i];
    if (f.generation === probe.generation && f.start === probe.fetchStarts) {
      latest = f;
      break;
    }
  }
  const boundaryPending = probe.boundary.some((b) => b.generation === probe.generation && b.settled === "pending");
  const settled = !refreshing && band === null && !pending && !boundaryPending && latest !== null;
  // A row insert is a write until its answer lands: the bridge counts it at
  // the call, and the grid adds the saved row when the answer comes, so a
  // page fetched while an insert is unanswered is not after that write.
  let insertPending = false;
  let insertsAnswered = 0;
  // Only the inserts of the grid on screen count: records stamped with
  // `currentRuntimeId` (extract/lifecycle.ts, mounted and not disposed).
  // Each remount makes a new runtime with a new fake server and probe
  // generation, so an earlier runtime's inserts go to a server this probe
  // does not read (a StrictMode trial under `strictSource=shared` shares
  // the server, but is disposed before any action can insert). A runtime
  // disposed while still on screen starts no fetch, so leaving out its
  // inserts judges no page differently.
  const insertLog = window.__nuagridFixtureInserts;
  const runtimeId = currentRuntimeId(window);
  // Keys of the root's saved rows: the grid adds a saved row to the page
  // when its insert answers and drops none (rest-level-source.ts), and only
  // a later fetch may hold it. An insert still out needs no exclusion: the
  // grid shows it as a draft row, not a data row, and while it is in flight
  // (or queued behind a commit that is) the root has something on top, so
  // no row is compared.
  const savedKeys = new Set<string>();
  for (const r of insertLog ? insertLog.all() : []) {
    if (r.runtime !== runtimeId) continue;
    if (r.status === "pending") insertPending = true;
    else insertsAnswered += 1;
    if (r.path === rootPath && r.savedKey !== null) savedKeys.add(r.savedKey);
  }
  // Nothing on top (`nothingOnTop`, lib/nothing-on-top.ts): rows are compared
  // only once the root's latest fetch was sent after the answer of every
  // grid write, insert and remove that reaches it. Paging runs only on
  // `source=rest` (`readPageSize`), so the server view is always there.
  const server = (window as unknown as { __nuagridFixtureServer: PagingServer }).__nuagridFixtureServer;
  const rootKey = server.levelKey(rootPath);
  const caughtUp = nothingOnTop(server.ledger(0), rootKey, server.level(rootKey));
  if (pending || insertPending || (m.prev && (m.prev.writes !== writes || m.prev.insertsAnswered !== insertsAnswered))) {
    m.dirtyStart = probe.fetchStarts;
  }
  const fresh = latest !== null && latest.start > m.dirtyStart;

  // ---- Rows on screen are the rows the server returned for the request,
  // saved rows aside: an answered insert shows its saved row at once (it
  // stays on top of the fetched rows until a fetch sent after its answer
  // lands), so the page holds it until a fetch does, and a fetch may
  // already hold it.
  const unsaved = (k: string) => !savedKeys.has(k);
  let rows: string | null = null;
  if (settled && windowed && !levelOrder(window, root).sync) {
    rows = "the mounted rows are not a window of the displayed rows";
  } else if (settled && caughtUp && latest && latest.keys.filter(unsaved).join("\n") !== keys.filter(unsaved).join("\n")) {
    rows = (windowed ? "the grid shows " : "screen shows ") + n + " rows " + (keys[0] ?? "none") + ".." + (keys[n - 1] ?? "") + ", the server returned " +
      latest.keys.length + " rows " + (latest.keys[0] ?? "none") + ".." + (latest.keys[latest.keys.length - 1] ?? "") +
      " for page " + latest.page;
  }

  // ---- Walk: pages seen on screen under one query and write count.
  let walk: string | null = null;
  if (settled && latest && fresh && latest.page === page && level) {
    const wk = query + "|" + writes;
    let w = m.walks.get(wk);
    if (!w || w.total !== latest.totalCount) {
      w = { total: latest.totalCount, pages: new Map(), completed: false };
      m.walks.set(wk, w);
      if (m.walks.size > 20) m.walks.delete(m.walks.keys().next().value as string);
    }
    const before = w.pages.get(page);
    if (before && before.join("\n") !== joined) {
      walk = "page " + page + " showed " + (before[0] ?? "none") + ".." + (before[before.length - 1] ?? "") + " before, now " +
        (keys[0] ?? "none") + ".." + (keys[n - 1] ?? "") + " (" + query + ", no write between)";
    }
    const on = new Set(keys);
    const twice: string[] = [];
    w.pages.forEach((p, i) => {
      if (i !== page) for (const k of p) if (on.has(k)) twice.push(k + " on pages " + i + " and " + page);
    });
    if (!walk && twice.length) walk = "rows on two pages: " + short(twice);
    w.pages.set(page, keys);
    const last = Math.max(0, Math.ceil(w.total / pageSize) - 1);
    let all = true;
    for (let i = 0; i <= last; i++) if (!w.pages.has(i)) all = false;
    if (all && !w.completed) {
      w.completed = true;
      m.stats.walksCompleted += 1;
      const union = new Set<string>();
      let sum = 0;
      for (let i = 0; i <= last; i++) {
        const p = w.pages.get(i)!;
        sum += p.length;
        for (const k of p) union.add(k);
      }
      if (filtered) m.stats.filteredWalksCompleted += 1;
      const stored = probe.storedKeys();
      const storedSet = new Set(stored);
      const unknown: string[] = [];
      union.forEach((k) => { if (!storedSet.has(k)) unknown.push(k); });
      // The rows a walk must show: every stored row, or under a filter the
      // stored rows `matcherFor` accepts, read from the server's stored
      // values. The fake server filters with the grid's
      // `filterTreeSourceNodes` over the fixture's own predicate
      // (shared/filter.ts), so neither the server's total and slices nor that
      // predicate are used here.
      const match = filtered ? matcherFor(level!.filter) : null;
      const expected = match ? stored.filter((k) => { const v = probe.stored(k); return !!v && match(v); }) : stored;
      const expectedSet = new Set(expected);
      const missing = expected.filter((k) => !union.has(k));
      const unmatched: string[] = [];
      if (match) union.forEach((k) => { if (storedSet.has(k) && !expectedSet.has(k)) unmatched.push(k); });
      if (!walk && (sum !== union.size || union.size !== w.total)) {
        walk = "pages 0.." + last + " (" + query + ") showed " + sum + " rows, " + union.size + " distinct, server total " + w.total;
      } else if (!walk && unknown.length) {
        walk = "pages 0.." + last + " showed rows the server does not hold: " + short(unknown);
      } else if (!walk && unmatched.length) {
        walk = "pages 0.." + last + " (" + query + ") showed rows the filter does not match: " + short(unmatched);
      } else if (!walk && missing.length) {
        walk = "pages 0.." + last + " (" + query + ") never showed: " + short(missing);
      }
    }
  }

  // ---- Page turn: the first state whose rows share none with the previous
  // state's, same query, no write between, on the page the latest fetch asked for.
  const prev = m.prev;
  let turnCursor: string | null = null;
  let turnRange: string | null = null;
  let turnSelection: string | null = null;
  const action = state.lastAction;
  if (prev && n > 0 && prev.keys.length > 0 && prev.query === query && prev.writes === writes &&
    !refreshing && latest && latest.page === page && keys.every((k) => prev.keys.indexOf(k) < 0)) {
    // The boundary call whose load brought these rows: the latest fetch's tag,
    // or, when that fetch is untagged (a re-sent fetch, or a later load the
    // landing waited for), the newest call whose load landed since the
    // previous state (an older one is superseded below).
    const tagged = latest.boundarySeq === null ? undefined : probe.boundary.find((b) => b.seq === latest!.boundarySeq);
    let landed: PagingBoundary | null = null;
    for (const b of probe.boundary) {
      if (b.generation === probe.generation && b.settled === "landed" && b.seq > m.landedSeen && (!landed || b.seq > landed.seq)) landed = b;
    }
    const call = tagged ?? landed;
    if (call) m.stats.boundaryTurns += 1;
    else m.stats.buttonTurns += 1;
    // Judged only when this state's action cannot have moved the cursor or
    // made a range itself (the rows can land in the state of a later
    // action): Wait, a page button, Retry, or the key that made the boundary
    // call in this same state.
    const quiet = quietAction(action) || (call !== null && call.seq > m.boundarySeen && isBoundaryKey(action));
    // A turn for a call a newer one superseded lands nothing by contract.
    const currentCall = currentBoundaryCall(probe);
    const superseded = call !== null && (currentCall === null || currentCall.seq !== call.seq);
    if (quiet && prev.cursorRow !== null && !superseded) {
      m.stats.turnsChecked += 1;
      if (call) {
        // `onLoadedRowsBoundary` contract (runtime README, "Loaded
        // boundaries"): after a ready load the cursor lands on the requested
        // edge, in the column the move started from when the call preserves
        // it (a Tab or Shift+Tab wrap asks for the first or last column,
        // which is not judged here).
        const edge = call.direction === "after" ? 0 : n - 1;
        const colWrong = call.colPolicy === "preserve" && cursorCol !== call.originColId;
        if (cursorIndex !== edge || colWrong) {
          turnCursor = "boundary load " + call.direction + " to page " + page + ": cursor on screen at row " + cursorIndex +
            " col " + cursorCol + ", expected row " + edge + (call.colPolicy === "preserve" ? " col " + call.originColId : " (column " + call.colPolicy + ", not judged)");
        }
      } else if (cursorIndex < 0 || cursorCol !== prev.cursorCol) {
        // A turn keeps the cursor in the grid, on a row of the new page, in
        // the same column (where on the page is not judged here).
        turnCursor = "page turn to page " + page + ": cursor was col " + prev.cursorCol + ", now " +
          (cursorRow === null ? "none" : cursorIndex < 0 ? "on " + cursorRow + ", not a row of the page" : "col " + cursorCol);
      }
    }
    if (quiet && !(call && call.extend) && rangeCells > 0) {
      turnRange = rangeCells + " range cells on screen after a turn to page " + page;
    }
    if (quiet) {
      const fromNowhere = keys.filter((k) => selected.has(k) && m.wasSelected.get(k) !== true);
      if (fromNowhere.length) turnSelection = "selected after a turn but not when last shown: " + short(fromNowhere);
    }
  }
  for (const k of keys) m.wasSelected.set(k, selected.has(k));
  for (const b of probe.boundary) if (b.seq > m.boundarySeen) m.boundarySeen = b.seq;
  for (const b of probe.boundary) if (b.settled === "landed" && b.seq > m.landedSeen) m.landedSeen = b.seq;

  // ---- Values: in a settled state that follows a settled state with the
  // same rows, each cell without a write mark agrees with the server's
  // stored value: on screen for the text columns, in the grid for the rest.
  let values: string | null = null;
  if (settled && prev && prev.settled && prev.keys.join("\n") === joined) {
    m.stats.valueChecks += 1;
    const rawByKey = new Map<string, Record<string, unknown>>();
    for (const r of level ? level.rows : []) if (r.kind === "data") rawByKey.set(keyOf(r.id), r.raw);
    const diff: string[] = [];
    rowEls.forEach((rowEl, i) => {
      const k = domKeys[i];
      const s = probe.stored(k);
      if (!s) {
        diff.push(k + " is not stored");
        return;
      }
      const textOf = new Map<string, string>();
      for (const c of Array.from(rowEl.querySelectorAll(SEL.cell))) {
        const col = colIdOf(c);
        if (col) textOf.set(col, c.textContent ?? "");
      }
      for (const col of Object.keys(s)) {
        if (marked.has(k + "|" + col)) continue;
        if (TEXT_COLUMNS.indexOf(col) >= 0) {
          const shown = textOf.get(col);
          const want = s[col] === null || s[col] === undefined ? "" : String(s[col]);
          if (shown !== undefined && shown !== want) diff.push(k + "." + col + " shows " + json(shown) + ", stored " + json(s[col]));
        } else {
          const raw = rawByKey.get(k);
          if (raw && col in raw && json(raw[col]) !== json(s[col])) {
            diff.push(k + "." + col + " holds " + json(raw[col]) + ", stored " + json(s[col]));
          }
        }
      }
    });
    if (diff.length) values = short(diff);
  }

  // ---- A failed fetch shows the band: the latest fetch started failed and
  // the root is neither refreshing nor showing the error band.
  const failureUnshown = probe.lastFailedStart === probe.fetchStarts && probe.fetchStarts > 0 && band !== "error" && !refreshing;

  m.prev = { keys, query, writes, insertsAnswered, cursorRow: cursorIndex >= 0 ? cursorRow : null, cursorCol, settled };

  const lb = probe.boundary.length ? probe.boundary[probe.boundary.length - 1] : null;
  return {
    page, pageSize, lastPage, settled, refreshing, band,
    boundaryMode: new URLSearchParams(window.location.search).get("boundary") === "1",
    n, cursorIndex,
    fetchStarts: probe.fetchStarts,
    fetchFailures: probe.fetchFailures,
    lastBoundary: lb && lb.generation === probe.generation ? { seq: lb.seq, direction: lb.direction, fromPage: lb.fromPage, toPage: lb.toPage, settled: lb.settled } : null,
    rows, walk, turnCursor, turnRange, turnSelection, values, failureUnshown,
    stats: { ...m.stats },
    errors,
  };
}

/** Wait, a page button (clicked or `page:turn`) or Retry: actions that move no cursor. */
function quietAction(raw: unknown): boolean {
  if (raw === "Wait") return true;
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Record<string, any>;
  if (o.Custom) return String(o.Custom.name) === "page:turn";
  const c = o.Click;
  if (!c) return false;
  const id = String((c.fingerprint && (c.fingerprint.test_id ?? c.fingerprint.testId)) ?? "");
  return id === "retry" || id.indexOf("fixture-page-") === 0;
}

/** A key that can make a boundary call: a plain key, or a Shift+Up/Down chord. */
function isBoundaryKey(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Record<string, any>;
  if (o.PressKey) return true;
  return !!o.Custom && /^key:Shift\+Arrow(Up|Down)$/.test(String(o.Custom.name));
}
