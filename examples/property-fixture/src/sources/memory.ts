// `source=memory`: the grid's in-memory data source over the seeded dataset.
// Client sort on
// every level, client filter on the root level only, no pagination (the
// `pageSize` parameter is ignored here).
//
// In-memory latency (the `memoryLatency` gate, shared/scenario.ts). The grid's
// in-memory adapter answers everything at once. With the parameter on, this
// module wraps the adapter's calls so that each answer waits, like a
// server's, and the grid sees its writes and loads pending. Every wait is
// `latency` ms with the seeded jitter of `jitteredLatency` (src/random.ts),
// keyed by the kind of call, the level path and a call counter per kind and
// path, never by time. The adapter is the store, and a call is taken into it
// when its wait ends (on answer):
// - `fetch` (kind "load": a first load, a query change, a refresh, a
//   refetch): its request is the level's query when the grid calls it; its
//   rows are read from the store when the wait ends. A fetch the grid aborts
//   (a newer fetch of the level replaced it) is answered at once and never
//   read;
// - `commit` (kind "commit": the sets, inserts and removes of one commit):
//   applied to the store when the wait ends, then answered with the
//   adapter's results (a refusal of the in-memory adapter, such as a
//   duplicate key or a missing row, is a rejected result then).
// The grid shows a write at once and marks it pending until its answer
// lands (the in-memory adapter's own refresh delay, 0, then sends a fetch,
// which waits too). The query setters, `canHaveChildRows` and the bulk
// replacements are not calls to a server and pass straight through. A
// commit whose data source was disposed while it waited is still applied
// when its wait ends, as a server would; the grid ignores its answer.
//
// Test-only view: `window.__nuagridFixtureMemory` (`FixtureMemoryView`), set
// by each wrapped source (a remount replaces it), so the quiet reader
// (spec/extract/quiet.ts) sees every call still waiting. Not set when the
// parameter is off: the in-memory source is then used as it is.
//
// Replacements (`window.__nuagridFixtureReplace`, `FixtureReplaceView`), set
// with `replace=1` on a `source=memory` page (a remount replaces it; not set
// without the parameter, so the page is then as before): the host's own bulk
// replacement, the in-memory adapter's `replaceNodes(path, nodes)`, called
// for the level whose rows change, as an application that holds its rows
// elsewhere hands them in again. It is the in-memory counterpart of the fake
// server's out-of-band changes. The store changes at once, and the adapter
// tells the grid its rows changed, so the grid fetches every open level
// whose rows it changed: in the same task without `memoryLatency=1`, after
// that fetch's wait with it. Three kinds, each naming a level by its grid
// path and a row by its key:
// - `dropSubtree(path, rowKey)`: the level's rows without that row (and, in
//   a tree level, without its descendants); a nested row's child levels go
//   with it, as they live in its `children`;
// - `replaceChildren(path, rowKey)`: the row's children are replaced (the
//   rows of its first child level, or in a tree level its tree children):
//   the first child goes, with its descendants, the second is renamed, and a
//   new child is added after the last row;
// - `replaceLevel(path, dropRowKey)`: every row of the level is replaced:
//   `dropRowKey` goes (with its descendants) when not null, the first
//   remaining top row is renamed, and a new top row is added at the end.
// A new row is `rp-<n>`, its columns copied from a sibling (else from the
// parent row) with `id`, `name` (`replaced <n>`) and a tree row's
// `parent_id` set; a renamed row's `name` becomes `replaced <n>` too. Only
// data rows are dropped, renamed or copied (a ledger's opening, subtotal and
// closing rows stay). Each call answers plain JSON and never throws.
//
// The rows a call starts from are the level's rows as stored, in stored
// order, not as the grid shows them sorted, filtered or grouped: they are
// read from an adapter level built for the call, which applies no sort,
// filter or grouping.

import {
  decomposePath,
  inMemoryGridAdapter,
  inMemoryGridDataSourceOver,
  rootPath,
  trailingEdge,
  childPath,
  type AdapterLevel,
  type CommitResult,
  type FetchAnswer,
  type GridDataSource,
  type GridPath,
  type GridSchema,
  type InMemoryGridAdapter,
  type InMemoryLevelOpts,
  type TreeNode,
} from "@nuagrid/grid";
import { compileFixtureFilter } from "../../shared/filter";
import type { Dataset } from "../dataset";
import type { Scenario } from "../params";
import { jitteredLatency } from "../random";
import { wrapLevels } from "../adapter-wrap";

/**
 * Test-only view of the in-memory source's waits (`memoryLatency=1`), on
 * `window.__nuagridFixtureMemory`. Every function returns a number and never
 * throws.
 */
export type FixtureMemoryView = {
  /** This wrapped source, from 1 on the page (a remount builds the next). */
  gen(): number;
  /** Calls started so far, across every level. */
  calls(): number;
  /** Calls started and not yet answered (a superseded load is answered). */
  inFlight(): number;
};

/** What a replacement answers (`FixtureReplaceView`). */
export type ReplaceResult =
  | {
      ok: true;
      /** The level whose rows were replaced. */
      path: string;
      /** Keys of the rows that went, a tree row's descendants included. */
      removed: string[];
      /** Keys of the rows added. */
      added: string[];
      /** Keys of the rows renamed. */
      renamed: string[];
    }
  | { ok: false; reason: string };

/**
 * Test-only bulk replacements through the in-memory source's `replaceNodes`,
 * on `window.__nuagridFixtureReplace` (`source=memory`). See the header.
 */
export type FixtureReplaceView = {
  dropSubtree(path: string, rowKey: string): ReplaceResult;
  replaceChildren(path: string, rowKey: string): ReplaceResult;
  replaceLevel(path: string, dropRowKey: string | null): ReplaceResult;
};

declare global {
  interface Window {
    __nuagridFixtureMemory?: FixtureMemoryView;
    __nuagridFixtureReplace?: FixtureReplaceView;
  }
}

/**
 * The page's in-memory adapter over the seeded dataset: the grid's own, its
 * calls delayed with `memoryLatency=1` (see the header). Sets
 * `window.__nuagridFixtureReplace` with `replace=1`.
 */
export function memoryAdapter(
  schema: GridSchema,
  dataset: Dataset,
  scenario: Scenario,
  onObserverError: (error: unknown) => void,
  // The root level's grouping (`shape=grouped`), or none.
  groupBy: readonly string[] | undefined,
): InMemoryGridAdapter {
  const levels: Record<string, InMemoryLevelOpts<unknown>> = {};
  for (const levelName of Object.keys(schema.levels)) {
    const isRoot = levelName === schema.rootLevel;
    levels[levelName] = isRoot
      ? {
          sortMode: "client",
          filterMode: "client",
          paginationMode: "none",
          compileFilter: compileFixtureFilter,
          onObserverError,
          ...(groupBy ? { groupMode: "client", initialGroupBy: groupBy } : {}),
          ...(dataset.footerRows ? { footerRows: dataset.footerRows } : {}),
        }
      : {
          sortMode: "client",
          filterMode: "none",
          paginationMode: "none",
          onObserverError,
        };
  }
  const adapter = inMemoryGridAdapter<unknown>({ schema, tree: dataset.nodes, levels });
  if (scenario.replace) window.__nuagridFixtureReplace = replaceView(adapter, schema);
  return scenario.memoryLatency ? latentAdapter(adapter, scenario.seed, scenario.latency) : adapter;
}

/** The kernel over `memoryAdapter`, for callers that wrap nothing. */
export function memorySource(
  schema: GridSchema,
  dataset: Dataset,
  scenario: Scenario,
  onObserverError: (error: unknown) => void,
  groupBy: readonly string[] | undefined,
): GridDataSource {
  return inMemoryGridDataSourceOver(memoryAdapter(schema, dataset, scenario, onObserverError, groupBy), schema, {
    onObserverError,
  });
}

function isData(node: TreeNode): boolean {
  return node.kind === undefined;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function replaceView(adapter: InMemoryGridAdapter, schema: GridSchema): FixtureReplaceView {
  const root = rootPath(schema.rootLevel);

  // Numbers the new rows and the new names.
  let made = 0;

  /**
   * The rows of the level at `path` as stored, in stored order, or why there
   * are none: an adapter level built for the call, with no sort, filter or
   * grouping, answers them. Building it also lets `replaceNodes` find the
   * level.
   */
  function storedRows(path: string): readonly TreeNode[] | string {
    if (path !== root && !trailingEdge(path as GridPath)) return "not a level path: " + path;
    let level: AdapterLevel;
    try {
      level = adapter.level(path as GridPath);
    } catch (error) {
      return "no level " + path + ": " + message(error);
    }
    if (level.query?.group?.current()) level.query.group.set(undefined);
    const answer = level.fetch(new AbortController().signal).answer as FetchAnswer;
    return answer.nodes;
  }

  function levelNameOf(path: string): string {
    const { rootLevelName, edges } = decomposePath(path as GridPath);
    return edges.length > 0 ? edges[edges.length - 1]!.levelName : rootLevelName;
  }

  /** `rowKey` and, in a tree level (`field` set), its descendants. */
  function subtree(rows: readonly TreeNode[], rowKey: string, field: string | undefined): Set<string> {
    const keys = new Set([rowKey]);
    if (!field) return keys;
    let grew = true;
    while (grew) {
      grew = false;
      for (const node of rows) {
        const parent = node.columns[field];
        if (keys.has(String(node.rowKey)) || parent === null || parent === undefined) continue;
        if (!keys.has(String(parent))) continue;
        keys.add(String(node.rowKey));
        grew = true;
      }
    }
    return keys;
  }

  function renamed(node: TreeNode): TreeNode {
    made += 1;
    return { ...node, columns: { ...node.columns, name: "replaced " + made } };
  }

  /** A new data row of `levelName`, its columns copied from `like`. */
  function fresh(levelName: string, like: TreeNode, extra: Record<string, unknown>): TreeNode {
    made += 1;
    const rowKey = "rp-" + made;
    return { rowKey, levelName, columns: { ...like.columns, id: rowKey, name: "replaced " + made, ...extra } };
  }

  function dataRow(rows: readonly TreeNode[], rowKey: string): TreeNode | undefined {
    return rows.find((n) => isData(n) && String(n.rowKey) === rowKey);
  }

  /** Hands `next` to the level; the answer lists the changes. */
  function replace(path: string, next: readonly TreeNode[], removed: Set<string>, added: TreeNode, renamedKey: string | null): ReplaceResult {
    adapter.replaceNodes(path as GridPath, next);
    return { ok: true, path, removed: Array.from(removed), added: [String(added.rowKey)], renamed: renamedKey === null ? [] : [renamedKey] };
  }

  function guarded(run: () => ReplaceResult): ReplaceResult {
    try {
      return run();
    } catch (error) {
      return { ok: false, reason: "threw: " + message(error) };
    }
  }

  return Object.freeze({
    dropSubtree: (path: string, rowKey: string) =>
      guarded(() => {
        const rows = storedRows(path);
        if (typeof rows === "string") return { ok: false, reason: rows };
        if (!dataRow(rows, rowKey)) return { ok: false, reason: "no data row " + rowKey + " in " + path };
        const removed = subtree(rows, rowKey, schema.levels[levelNameOf(path)]?.tree?.parentKeyField);
        adapter.replaceNodes(path as GridPath, rows.filter((n) => !removed.has(String(n.rowKey))));
        return { ok: true, path, removed: Array.from(removed), added: [], renamed: [] };
      }),

    replaceChildren: (path: string, rowKey: string) =>
      guarded(() => {
        const levelName = levelNameOf(path);
        const level = schema.levels[levelName];
        const field = level?.tree?.parentKeyField;
        const parentRows = storedRows(path);
        if (typeof parentRows === "string") return { ok: false, reason: parentRows };
        const parent = dataRow(parentRows, rowKey);
        if (!parent) return { ok: false, reason: "no data row " + rowKey + " in " + path };
        // A tree row's children are rows of its own level; a nested row's,
        // the rows of its first child level.
        let rows = parentRows;
        let replaced = path;
        let childLevel = levelName;
        if (!field) {
          const name = level?.childLevels[0];
          if (name === undefined) return { ok: false, reason: "level " + levelName + " has no child levels" };
          replaced = childPath(path as GridPath, rowKey, name);
          const child = storedRows(replaced);
          if (typeof child === "string") return { ok: false, reason: child };
          rows = child;
          childLevel = name;
        }
        const children = rows.filter((n) => isData(n) && (!field || String(n.columns[field]) === rowKey));
        const removed = children[0] ? subtree(rows, String(children[0].rowKey), field) : new Set<string>();
        const second = children[1] ?? null;
        const secondRenamed = second ? renamed(second) : null;
        const like = children.find((n) => !removed.has(String(n.rowKey))) ?? parent;
        const added = fresh(childLevel, like, field ? { [field]: parent.rowKey } : {});
        const next = rows.filter((n) => !removed.has(String(n.rowKey))).map((n) => (n === second ? secondRenamed! : n));
        return replace(replaced, [...next, added], removed, added, second ? String(second.rowKey) : null);
      }),

    replaceLevel: (path: string, dropRowKey: string | null) =>
      guarded(() => {
        const levelName = levelNameOf(path);
        const field = schema.levels[levelName]?.tree?.parentKeyField;
        const rows = storedRows(path);
        if (typeof rows === "string") return { ok: false, reason: rows };
        if (dropRowKey !== null && !dataRow(rows, dropRowKey)) {
          return { ok: false, reason: "no data row " + dropRowKey + " in " + path };
        }
        const like = rows.find(isData);
        if (!like) return { ok: false, reason: "no data row to copy in " + path };
        const removed = dropRowKey === null ? new Set<string>() : subtree(rows, dropRowKey, field);
        const kept = rows.filter((n) => !removed.has(String(n.rowKey)));
        const first = kept.find((n) => isData(n) && (!field || n.columns[field] === null || n.columns[field] === undefined)) ?? null;
        const firstRenamed = first ? renamed(first) : null;
        const added = fresh(levelName, like, field ? { [field]: null } : {});
        const next = kept.map((n) => (n === first ? firstRenamed! : n));
        return replace(path, [...next, added], removed, added, first ? String(first.rowKey) : null);
      }),
  });
}

/** Wrapped adapters built on this page, for `gen()`. */
let memoryGen = 0;

/**
 * The in-memory adapter with its answers delayed (see the header): each
 * fetch and commit is a call that waits, then reads or writes the store.
 */
function latentAdapter(inner: InMemoryGridAdapter, seed: number, latency: number): InMemoryGridAdapter {
  const gen = ++memoryGen;
  let started = 0;
  let inFlight = 0;
  const counts = new Map<string, number>();
  /** Counts a call as started; the returned function answers it (once). */
  function start(): () => void {
    started++;
    inFlight++;
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      inFlight--;
    };
  }
  /** The wait of the next call of `kind` on `path`. */
  function wait(kind: string, path: string): Promise<void> {
    const key = kind + "\u0000" + path;
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    const ms = jitteredLatency(seed, latency, "memory", kind, path, n);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  window.__nuagridFixtureMemory = Object.freeze({
    gen: () => gen,
    calls: () => started,
    inFlight: () => inFlight,
  });

  function latentLevel(level: AdapterLevel, path: string): AdapterLevel {
    const commit = level.commit;
    return {
      ...level,
      fetch(signal) {
        // The request is the level's query now; the rows are read when the
        // wait ends.
        const { request } = level.fetch(signal);
        const answered = start();
        const answer = new Promise<FetchAnswer>((resolve, reject) => {
          signal.addEventListener("abort", answered, { once: true });
          void wait("load", path).then(() => {
            if (signal.aborted) return;
            try {
              resolve(level.fetch(signal).answer);
            } catch (error) {
              reject(error);
            } finally {
              answered();
            }
          });
        });
        return { request, answer };
      },
      ...(commit
        ? {
            commit(ops): Promise<readonly CommitResult[]> {
              const answered = start();
              return wait("commit", path).then(
                () => {
                  try {
                    return commit(ops);
                  } finally {
                    answered();
                  }
                },
              );
            },
          }
        : {}),
    };
  }

  return wrapLevels(inner, latentLevel);
}
