// Reader for the sorting and filtering rules (spec/properties/sort-filter.ts).
// Runs in the page. It does not copy the grid's comparators: order is judged
// on finite numbers only, plus the asc/desc reversal (see "Order without the
// grid's comparators").
//
// It reads `window.__nuagridDebug.levels()` (full rows with `raw`, the tree
// `context` flag, and with `source=rest` the `appliedQuery` the fake backend
// answered) and the DOM (header `aria-sort`, `level-empty`), and returns a
// small digest per level: hashes of the data-row ids and short offender
// lists for the checks that look at every row. Some checks need memory
// across states (sort cycle, subset, round trip, collapse kept); that memory
// lives on `window`, so it resets with the document (Reload) and is the same
// on replay. The properties in `properties/sort-filter.ts` only assert that
// the offender lists are empty, plus the transition checks that need the
// previous state.
//
// Returns `null` without the bridge, so every property passes trivially.
// Never throws: a throw would end the run with exit 1.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import columnsJson from "../../shared/columns.json";
import extendedJson from "../../shared/extended-columns.json";
import { WIDE_COLUMNS } from "../lib/values.ts";
import { SEL, levelRoots, ownedBy, pathOf } from "../lib/dom.ts";
import { readPageSize } from "../../shared/scenario.ts";
import { levelFull } from "./core.ts";
import { writeCount } from "./debug.ts";

const MAX_OFFENDERS = 3;
const MEMORY_KEY = "__nuagridSpec08";

type Row = {
  id: string; kind: string; parentId: string | null; expanded: boolean | null; raw: Record<string, unknown>;
  context?: boolean;
};
type Applied = { sort: Array<{ colId: string; direction: string }>; filter: string | null; clean: boolean };
type Level = {
  path: string; status: string; sort: Array<{ colId: string; direction: "asc" | "desc" }>; filter: unknown; rows: Row[];
  shown?: boolean; appliedQuery?: Applied | null;
};
type Bridge = { levels(): Level[]; runtime(): string };

// ---------------------------------------------------------------------------
// Order without the grid's comparators
//
// The spec does not copy the preset's comparators: a copy would only check
// that the copy agrees with the original. It judges order only where an ordering is obvious on its own: finite
// numbers in a number, currency or percentage column, ascending or
// descending. Equal raw values never decide an order, whatever the column
// kind. Text, date, boolean and select order is checked metamorphically
// (`reversal`: asc then desc reverses) and pinned exactly in the grid's
// Vitest suite (column-preset/compare.test.ts).
const NUMERIC_KINDS = ["number", "currency", "percentage"];

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function valueKey(v: unknown): string {
  return JSON.stringify(v === undefined ? null : v);
}

/**
 * A numeric column holding a string: the preset orders such values by text,
 * which is not a total order mixed with numbers (bug 10, "A number editor
 * stores text it cannot parse", fixed; `numberColumnsHoldNumbers` now fails
 * first). Order checks skip that column.
 */
function holdsText(rows: Row[], colId: string): boolean {
  return rows.some((r) => typeof r.raw[colId] === "string");
}

/** Column kinds for a level path, from `shared/columns.json`. */
function kindsFor(path: string): Record<string, string> {
  const name = path.split(".").pop() ?? path;
  const levels = columnsJson.levels as Record<string, { columns: Array<{ id: string; kind: string }> }>;
  const out: Record<string, string> = {};
  for (const c of (levels[name] ?? levels[columnsJson.rootLevel]).columns) out[c.id] = c.kind;
  for (const c of extendedJson.columns) out[c.id] = c.kind;
  for (const [id, kind] of WIDE_COLUMNS) out[id] = kind;
  return out;
}

// ---------------------------------------------------------------------------
// The filter rule, spec-local
//
// The test page's filter contract (stated in shared/filter.ts's header): a
// filter is a plain string, and a row matches when its text column `name`
// contains the trimmed string, ignoring case; a blank string is no filter. Written out here rather than
// imported from the predicate the page hands the grid, so a fault in that
// predicate is not copied into the check. The filter actions only ever set
// fixed terms (lib/filter-terms.json, shared/words.json), so plain substring
// matching is all that is needed.
export const FILTER_COLUMN = "name";

export function matcherFor(filter: unknown): ((raw: Record<string, unknown>) => boolean) | null {
  if (typeof filter !== "string" || filter.trim() === "") return null;
  const needle = filter.trim().toLowerCase();
  return (raw) => {
    const v = raw[FILTER_COLUMN];
    return typeof v === "string" && v.toLowerCase().indexOf(needle) >= 0;
  };
}

function sameSort(a: Applied["sort"], b: Level["sort"]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].colId !== b[i].colId || a[i].direction !== b[i].direction) return false;
  return true;
}

// ---------------------------------------------------------------------------

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function sortKey(sort: Level["sort"]): string {
  return sort.map((s) => s.colId + ":" + s.direction).join(",");
}

/** The ids common to both lists keep their relative order. */
function relativeOrderKept(before: string[], after: string[]): string | null {
  const inAfter = new Set(after);
  const inBefore = new Set(before);
  const a = before.filter((id) => inAfter.has(id));
  const b = after.filter((id) => inBefore.has(id));
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return "at " + i + ": was " + a[i] + ", now " + b[i];
  }
  return null;
}

type LevelMemory = {
  /** Last unsorted, unfiltered, settled data-row sequence (sort cycle). */
  baseline: string[] | null;
  /** The level's grouping (`groupBy`, JSON) when `baseline` was taken: grouping reorders rows under their groups. */
  baselineGroupBy: string;
  /** Root level: data ids seen with no filter (subset). */
  seen: Set<string>;
  seenReady: boolean;
  /** Last state's filter, sort and data ids. */
  prevFilter: string | null;
  lastUnfiltered: { ids: string[]; sort: string; writes: number; collapsed: Set<string>; groups: string } | null;
  /** Taken when a filter is set: the unfiltered state before it. */
  beforeFilter: { ids: string[]; sort: string; writes: number; collapsed: Set<string>; groups: string } | null;
  /** A round trip to check at the next settled state with no filter. */
  pendingClear: { ids: string[]; sort: string; writes: number; collapsed: Set<string>; groups: string } | null;
  /** Last settled state sorted by exactly one column (direction reversal). */
  lastSingle: SingleSort | null;
  /**
   * The sort of the rows on screen: the bridge's sort at the last read where
   * the level was `ready` (no load out, so its rows came from its current
   * request). Null before one.
   */
  shownSort?: Array<{ colId: string; direction: string }> | null;
};

type SingleSort = {
  colId: string;
  direction: "asc" | "desc";
  setHash: string;
  writes: number;
  filter: string | null;
  /** Per parent group, the data-row ids in displayed order. */
  groups: Map<string, string[]>;
  /** The sort column's raw value per row id (`valueKey`). */
  values: Map<string, string>;
};

type Memory = {
  levels: Map<string, LevelMemory>;
  /**
   * `writeCount` (extract/debug.ts): it grows with every write the grid
   * makes (the counting data source, when it is made) and every op that
   * reaches the data source's adapter (the test page's recorder,
   * src/host.ts), whatever the grid reports.
   */
  writes: number;
  checks: Record<string, number>;
};

function memoryOf(window: Window): Memory {
  const w = window as unknown as Record<string, Memory | undefined>;
  let m = w[MEMORY_KEY];
  if (!m) {
    m = { levels: new Map(), writes: 0, checks: {} };
    w[MEMORY_KEY] = m;
  }
  return m;
}

function levelMemory(m: Memory, path: string): LevelMemory {
  let l = m.levels.get(path);
  if (!l) {
    l = { baseline: null, baselineGroupBy: "null", seen: new Set(), seenReady: false, prevFilter: null, lastUnfiltered: null, beforeFilter: null, pendingClear: null, lastSingle: null };
    m.levels.set(path, l);
  }
  return l;
}

function count(m: Memory, name: string): void {
  m.checks[name] = (m.checks[name] ?? 0) + 1;
}

/**
 * Rows of each parent group, ranked by the first position of their value in
 * the earlier order, must appear in non-increasing rank now. Groups whose
 * earlier order did not keep equal values together are skipped.
 */
function reversed(prev: SingleSort, groupsNow: Map<string, string[]>, values: Map<string, string>): string | null {
  for (const [gk, now] of groupsNow) {
    const before = prev.groups.get(gk);
    if (!before) continue;
    const rank = new Map<string, number>();
    let ok = true;
    let lastRank = -1;
    for (const id of before) {
      const v = prev.values.get(id) ?? "";
      if (!rank.has(v)) rank.set(v, rank.size);
      const r = rank.get(v) as number;
      if (r < lastRank) ok = false;
      lastRank = r;
    }
    if (!ok) continue;
    let prevRank = Infinity;
    let prevId = "";
    for (const id of now) {
      const r = rank.get(values.get(id) ?? "");
      if (r === undefined) continue;
      if (r > prevRank) return prevId + " before " + id + " in both directions";
      prevRank = r;
      prevId = id;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------

export type SortFilterLevel = {
  status: string;
  shown: boolean;
  sort: string;
  filter: string | null;
  /** Data rows, a hash of their ids in order, and of their ids as a set. */
  n: number;
  seqHash: string;
  setHash: string;
  /** Order and soundness are checkable in this state (see `settled` below). */
  settled: boolean;
  unsorted: string[];
  /** Asc then desc on one column did not reverse rows with different values (or null). */
  reversal: string | null;
  unsound: string[];
  header: string | null;
  empty: string | null;
  cycle: string | null;
  unknownIds: string[];
  roundTrip: string | null;
  collapseLost: string[];
};

export type SortFilterDigest = {
  source: string;
  paged: boolean;
  writes: number;
  levels: Record<string, SortFilterLevel>;
  checks: Record<string, number>;
  errors: string[];
};

export const sortFilter = extract((state: State): JSON => {
  try {
    const { document, window } = state;
    const bridge = (window as unknown as { __nuagridDebug?: Bridge }).__nuagridDebug;
    if (!bridge) return null;
    const params = new URLSearchParams(window.location.search);
    const source = params.get("source") === "rest" ? "rest" : "memory";
    const shape = params.get("shape") ?? "flat";
    const shapes = columnsJson.shapes as Record<string, { treeColumn?: string }>;
    const treeShape = !!(shapes[shape] && shapes[shape].treeColumn);
    const paged = readPageSize(params) !== null;
    const m = memoryOf(window);
    const errors: string[] = [];
    let levels: Level[] = [];
    try {
      m.writes = writeCount(window);
      levels = bridge.runtime() === "live" ? bridge.levels() : [];
    } catch (e) {
      errors.push("bridge: " + String(e));
    }

    // DOM facts per level path: headers, empty state.
    const rootsByPath = new Map<string, Element>();
    for (const root of levelRoots(document)) rootsByPath.set(pathOf(root), root);
    const emptyPaths = new Set<string>();
    for (const e of Array.from(document.querySelectorAll(SEL.levelEmpty))) emptyPaths.add(e.getAttribute("data-grid-path") ?? "");

    const pendingPaths = new Set<string>();
    for (const c of Array.from(document.querySelectorAll('[data-cell-write="pending"]'))) {
      const root = c.closest(SEL.root);
      if (root) pendingPaths.add(pathOf(root));
    }

    const out: Record<string, SortFilterLevel> = {};
    for (const level of levels) {
      const path = level.path;
      const mem = levelMemory(m, path);
      const kinds = kindsFor(path);
      const data = level.rows.filter((r) => r.kind === "data");
      const ids = data.map((r) => r.id);
      const sort = level.sort ?? [];
      const sk = sortKey(sort);
      const filter = typeof level.filter === "string" ? level.filter : level.filter == null ? null : JSON.stringify(level.filter);
      // With `source=rest`, rows follow the sort and filter only when the
      // fake backend's latest answer for the level (`appliedQuery`, wired by
      // the test page) was shaped by the level's current sort and filter, no
      // write to the level overlapped or followed that fetch (a written row
      // stays where it is until the next refetch), and no write is pending
      // on screen.
      const aq = level.appliedQuery;
      const levelFilter = typeof level.filter === "string" ? level.filter : null;
      const settled = level.status === "ready" && (source === "memory" || (!pendingPaths.has(path) && !!aq && aq.clean && sameSort(aq.sort, level.sort ?? []) && aq.filter === levelFilter));
      if (level.status === "ready") count(m, settled ? "settledStates" : "unsettledStates");
      const isTree = treeShape && path === columnsJson.rootLevel;
      const byId = new Map<string, Row>();
      for (const r of data) byId.set(r.id, r);

      // Sorted within siblings, judged only on finite numbers: within a
      // parent group, the finite values of the first sort column run in the
      // sort direction; within a run of rows equal on the earlier sort
      // columns, so do the finite values of the next one.
      const unsorted: string[] = [];
      if (settled && sort.length) {
        count(m, "sorted");
        const checkable = sort.map((s) => NUMERIC_KINDS.indexOf(kinds[s.colId] ?? "text") >= 0 && !holdsText(data, s.colId));
        const groups = new Map<string, { prev: Row; last: Array<number | null> }>();
        for (const r of data) {
          const gk = r.parentId ?? "";
          const g = groups.get(gk);
          if (g) {
            // Columns after the first one that differs start a new run.
            let d = 0;
            while (d < sort.length && valueKey(g.prev.raw[sort[d].colId]) === valueKey(r.raw[sort[d].colId])) d++;
            for (let t = d + 1; t < sort.length; t++) g.last[t] = null;
          }
          const last = g ? g.last : sort.map(() => null);
          for (let t = 0; t < sort.length; t++) {
            const v = r.raw[sort[t].colId];
            if (!checkable[t] || !finite(v)) continue;
            const was = last[t];
            const dir = sort[t].direction === "desc" ? -1 : 1;
            if (was !== null && (v - was) * dir < 0 && unsorted.length < MAX_OFFENDERS) {
              unsorted.push(r.id + " (" + sort[t].colId + " " + v + ") after " + was + " by " + sk);
            }
            last[t] = v;
          }
          groups.set(gk, { prev: r, last });
        }
      }

      // Reversal: a settled state sorted by one column, then (no write,
      // same rows) by the same column the other way. Within each parent
      // group, rows with different values of that column appear in the
      // opposite order; rows with equal values may keep theirs.
      let reversal: string | null = null;
      const setKey = hash(ids.slice().sort().join("\n"));
      if (settled && sort.length === 1 && !paged) {
        const s0 = sort[0];
        const groupsNow = new Map<string, string[]>();
        const values = new Map<string, string>();
        for (const r of data) {
          const gk = r.parentId ?? "";
          let l = groupsNow.get(gk);
          if (!l) groupsNow.set(gk, (l = []));
          l.push(r.id);
          values.set(r.id, valueKey(r.raw[s0.colId]));
        }
        const prev = mem.lastSingle;
        if (prev && prev.colId === s0.colId && prev.direction !== s0.direction && prev.setHash === setKey &&
          prev.writes === m.writes && prev.filter === filter && !holdsText(data, s0.colId)) {
          count(m, "reversal");
          reversal = reversed(prev, groupsNow, values);
        }
        mem.lastSingle = { colId: s0.colId, direction: s0.direction, setHash: setKey, writes: m.writes, filter, groups: groupsNow, values };
      }

      // Soundness, with a filter set (spec-local rule, `matcherFor`). Flat:
      // every data row matches. Tree, with the bridge's `context` flag: no
      // context row matches; every other row matches or sits under a row
      // that matches (a match is shown with its subtree); and a context row
      // that is expanded, with every displayed context row under it expanded
      // too, has a displayed non-context row under it that matches, since
      // nothing under it is then hidden. Applies to any level whose filter
      // is set; only the root has one.
      const unsound: string[] = [];
      const matches = matcherFor(level.filter);
      if (settled && matches) {
        count(m, "sound");
        const ancestorMatches = (r: Row): boolean => {
          for (let p = r.parentId ? byId.get(r.parentId) : undefined; p; p = p.parentId ? byId.get(p.parentId) : undefined) {
            if (matches(p.raw)) return true;
          }
          return false;
        };
        const children = new Map<string, Row[]>();
        for (const r of data) {
          if (!r.parentId) continue;
          const list = children.get(r.parentId);
          if (list) list.push(r);
          else children.set(r.parentId, [r]);
        }
        /** Every displayed context row under `r` is expanded, and some displayed non-context row under it matches. */
        const leadsToMatch = (r: Row): { open: boolean; match: boolean } => {
          let open = true;
          let match = false;
          for (const c of children.get(r.id) ?? []) {
            if (c.context === true) {
              if (c.expanded !== true) open = false;
              const sub = leadsToMatch(c);
              open = open && sub.open;
              match = match || sub.match;
            } else if (matches(c.raw)) {
              match = true;
            }
          }
          return { open, match };
        };
        for (const r of data) {
          if (unsound.length >= MAX_OFFENDERS) break;
          const ctx = isTree && r.context === true;
          if (ctx && matches(r.raw)) unsound.push("context row matches: " + r.id);
          else if (!ctx && !matches(r.raw) && !(isTree && ancestorMatches(r))) unsound.push("no match: " + r.id);
          else if (ctx && r.expanded === true) {
            const sub = leadsToMatch(r);
            if (sub.open && !sub.match) unsound.push("context row leads to no match: " + r.id);
          }
        }
      }

      // Header agrees with the sort of the rows on screen (tabular
      // presentation only): under the snapshot causal design everything that
      // describes the rows follows the request that produced them (S3,
      // ruling G). That is the bridge's sort while the level is `ready`, and
      // while a load is out (or failed) the sort at the last ready read.
      if (level.status === "ready") mem.shownSort = sort.map((s) => ({ colId: s.colId, direction: s.direction }));
      const shown = level.status === "ready" ? sort : mem.shownSort ?? sort;
      const shownKey = sortKey(shown as typeof sort);
      let header: string | null = null;
      const root = rootsByPath.get(path);
      if (root) {
        const cells = ownedBy(root, SEL.headerCell);
        for (const h of cells) {
          const colId = h.getAttribute("data-col-id") ?? "";
          const at = shown.findIndex((s) => s.colId === colId);
          const want = at < 0 ? null : shown[at]!.direction === "asc" ? "ascending" : "descending";
          const got = h.getAttribute("aria-sort");
          const sortable = h.getAttribute("data-sortable");
          if (got !== want) header = colId + ": aria-sort " + got + ", rows' sort says " + want;
          else if (sortable !== "true" && sortable !== "false") header = colId + ": data-sortable " + sortable;
          if (header) break;
        }
        // With two or more sort columns, each sorted header shows a rank
        // number, and the numbers rise in the order of the grid's sort.
        // Their exact values are the header's business.
        if (!header && shown.length >= 2) {
          let prev = -Infinity;
          for (const s of shown) {
            const h = cells.find((c) => c.getAttribute("data-col-id") === s.colId);
            if (!h) continue;
            const text = h.querySelector(SEL.sortIndicator)?.textContent?.trim() ?? "";
            const rank = /^\d+$/.test(text) ? Number(text) : NaN;
            if (!(rank > prev)) {
              header = s.colId + ": rank text '" + text + "' after " + prev + " for sort " + shownKey;
              break;
            }
            prev = rank;
          }
        }
        // Under a declared column window a sorted column's header may not be
        // mounted; it must then still be one of the level's columns
        // (README, "Windowed rules").
        const full = levelFull(window, path);
        const unmountedOk = (colId: string) => !!full && full.colsWindowed && !!full.cols && full.cols.indexOf(colId) >= 0;
        for (const s of shown) {
          if (header) break;
          if (cells.length && !cells.some((h) => h.getAttribute("data-col-id") === s.colId) && !unmountedOk(s.colId)) {
            header = s.colId + ": sorted but no header";
          }
        }
      }

      // Empty result: with a filter set and the level ready, `level-empty`
      // shows exactly when the level has no rows of any kind.
      let empty: string | null = null;
      if (filter !== null && level.status === "ready") {
        const shownEmpty = emptyPaths.has(path);
        const noRows = level.rows.length === 0;
        if (noRows !== shownEmpty) empty = (shownEmpty ? "level-empty with " : "no level-empty with ") + level.rows.length + " rows";
        else if (data.length === 0) count(m, "emptyResult");
      }

      // Sort cycle: with no sort and no filter, the data rows keep the
      // relative order of the last such state (created and removed rows
      // aside). Equivalent to the seeded base order without importing it.
      let cycle: string | null = null;
      if (settled && sort.length === 0 && filter === null) {
        // Row grouping orders the rows under their groups: only a baseline
        // taken under the same grouping applies.
        const by = (level as { groupBy?: string[] | null }).groupBy;
        const groupBy = JSON.stringify(by && by.length > 0 ? by : null);
        // A write to a grouped column moves the row to another group, so
        // a grouped level makes no base-order claim at all.
        if (groupBy !== mem.baselineGroupBy || groupBy !== "null") mem.baseline = null;
        mem.baselineGroupBy = groupBy;
        if (mem.baseline) {
          count(m, "cycle");
          cycle = relativeOrderKept(mem.baseline, ids);
        }
        mem.baseline = ids;
      }

      // Subset: a filtered level's data rows were all seen unfiltered,
      // or were created during the run (draft keys `d-<n>`, and `h-<n>` for
      // drafts the host adds, lib/host.ts).
      const unknownIds: string[] = [];
      if (filter === null) {
        if (level.status === "ready" && ids.length) mem.seenReady = true;
        for (const id of ids) mem.seen.add(id);
      } else if (settled && mem.seenReady && !paged) {
        count(m, "subset");
        for (const id of ids) {
          if (mem.seen.has(id) || /#[dh]-\d+$/.test(id)) continue;
          if (unknownIds.length < MAX_OFFENDERS) unknownIds.push(id);
        }
      }

      // Round trip: clearing a filter brings back the rows shown before it
      // was set. In a tree, rows collapsed before the filter and throughout it
      // are still collapsed after it is cleared.
      let roundTrip: string | null = null;
      const collapseLost: string[] = [];
      const collapsed = new Set(data.filter((r) => r.expanded === false).map((r) => r.id));
      const groupBy = (level as { groupBy?: string[] | null }).groupBy;
      const groupsKey = JSON.stringify(groupBy && groupBy.length > 0 ? groupBy : null) + "\t" +
        (level.rows as Array<{ id: string; kind: string; expanded?: boolean | null }>)
          .filter((r) => r.kind === "group" && r.expanded === false).map((r) => r.id).join(",");
      if (filter === null) {
        if (mem.prevFilter !== null && mem.beforeFilter) mem.pendingClear = mem.beforeFilter;
        if (mem.pendingClear && settled) {
          const before = mem.pendingClear;
          mem.pendingClear = null;
          // Row grouping: a regroup or a group collapsed or expanded while
          // the filter was on reshapes the rows the clear brings back.
          if (before.sort === sk && before.writes === m.writes && !paged && before.groups === groupsKey) {
            if (!isTree) {
              count(m, "roundTrip");
              const was = before.ids.join("\n");
              if (was !== ids.join("\n")) roundTrip = "was " + before.ids.length + " rows (" + hash(was) + "), now " + ids.length + " (" + hash(ids.join("\n")) + ")";
            } else {
              count(m, "collapseKept");
              const shownNow = new Set(ids);
              for (const id of Array.from(before.collapsed)) {
                if (collapseLost.length >= MAX_OFFENDERS) break;
                if (shownNow.has(id) && !collapsed.has(id)) collapseLost.push(id);
              }
            }
          }
        }
        mem.beforeFilter = null;
        // Only a settled state is a baseline: a loading level has no rows yet.
        mem.lastUnfiltered = settled ? { ids, sort: sk, writes: m.writes, collapsed, groups: groupsKey } : null;
      } else {
        if (mem.prevFilter === null) mem.beforeFilter = mem.lastUnfiltered;
        mem.pendingClear = null;
        // A row counts as "collapsed throughout" only while it stays displayed
        // and collapsed in every filtered state.
        if (mem.beforeFilter) {
          for (const id of Array.from(mem.beforeFilter.collapsed)) {
            if (!collapsed.has(id)) mem.beforeFilter.collapsed.delete(id);
          }
        }
      }
      mem.prevFilter = filter;

      const setIds = ids.slice().sort();
      out[path] = {
        status: level.status,
        shown: level.shown !== false,
        sort: sk,
        filter,
        n: ids.length,
        seqHash: hash(ids.join("\n")),
        setHash: hash(setIds.join("\n")),
        settled,
        unsorted,
        reversal,
        unsound,
        header,
        empty,
        cycle,
        unknownIds,
        roundTrip,
        collapseLost,
      };
    }
    // Paths gone from the runtime (unmount, released child level) start over.
    for (const path of Array.from(m.levels.keys())) {
      if (!out[path]) m.levels.delete(path);
    }
    return { source, paged, writes: m.writes, levels: out, checks: { ...m.checks }, errors } as unknown as JSON;
  } catch (e) {
    return { source: "?", paged: false, writes: 0, levels: {}, checks: {}, errors: ["sortFilter: " + String(e)] };
  }
});
