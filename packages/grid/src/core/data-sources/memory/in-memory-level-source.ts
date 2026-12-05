// The in-memory adapter: rows the host holds in memory, with client-side
// sort, filter, group, page window and aggregates. It is the single home of
// that shaping. There is no server: the adapter's rows stand in its place.
//
// A level here is an adapter level (`AdapterLevel`), and the grid reads it
// through the same kernel as a REST level (`../../sync`). Its fetch is the
// shaping pipeline over the rows, and its commit is the change to the rows.
// Both answer at once, and its refresh delay is 0, so a write is queued,
// sent, answered, fetched again and released within one task, and the level
// publishes once, with the new rows. An open editor holds the refresh, as
// anywhere, so a commit restates the footer rows in its answer and a total
// doesn't wait for the editor to close.
//
// A fetch reuses the nodes of the answer before it where they didn't
// change, and a write that only replaced cell values, keeping each written
// row where it was under the sort and filter, is shaped in time
// proportional to the rows written (`patchRecompute`). The level source
// publishes it as a "cells" change across the landing.
//
// Query semantics:
//   - `sortMode: 'client'` and `filterMode: 'client'` expose matching query
//     capabilities and apply them before the rows are answered.
//   - `paginationMode: 'client'` slices rows inside this source. Pagination is
//     not exposed as a generic grid command.
//   - `sortMode: 'none'` / `filterMode: 'none'` means the source does not
//     expose that query capability.
//   - A sort naming a column the level lacks, or one with nothing to compare,
//     throws from construction (`initialSort`) and rejects from `sort.set`,
//     leaving the current sort in place.
//   - With `tree`, a client filter keeps each match's ancestors (and, by
//     default, its descendants) and answers the ancestors that do not match
//     as `treeContextRowKeys`. Sorting orders siblings at every depth.
//   - `groupMode: 'client'` exposes a group capability and, while the level
//     is grouped, groups the filtered and sorted rows (`groupSourceNodes`)
//     and answers them as `grouping`. It cannot be combined with
//     `paginationMode: 'client'`, whose groups would cover one page, or
//     with `tree`, and a `"min"` or `"max"` aggregate needs the column's
//     `compare`: construction throws.
//
// Aggregation: when an `aggregator` is supplied, it runs after
// sort/filter/window and its rollup payloads are merged into `node.rollup`
// (without mutating the original input nodes) and `footerRows` is answered.
// Aggregates reflect the *visible* (post-filter, post-window) set.
//
// Input rows are structurally snapshotted on ingress so external mutation of
// nodes, columns, children, or footers cannot alter the answered rows.

import {
  rowKeyListsEqual,
  type ColId,
  type RowKey,
} from "../../types/identity";
import type { ColumnSchema } from "../../types/schema";
import type { FooterRow, TreeNode } from "../../types/level-row";
import type { RowPredicate, SortDescriptor } from "../../pipeline/types";
import { assertIntegerAtLeast } from "../integer-at-least";
import {
  assertTreeNodeCanBeInserted,
  assertUniqueTreeNodeRowKeys,
} from "../../row-identity";
import type {
  AdapterLevel,
  CommitOp,
  CommitResult,
  FetchAnswer,
  LevelDataSource,
  WriteAnswer,
} from "../types";
import { syncGridDataSource } from "../../sync/level";
import { rootPath, type GridPath } from "../../types/identity";
import {
  filterSourceNodes,
  filterTreeSourceNodes,
  makeSourceOrder,
  sliceSourceNodes,
  sortSourceNodes,
  type TreeMatchContext,
} from "../query-shaping";
import { makeRowComparator } from "../../pipeline/stages/sort-impl";
import {
  cellsChangeFrom,
  patchNodes,
  RESET,
  type NodesChange,
} from "../nodes-change";
import {
  assertGroupBy,
  assertGroupColumns,
  groupSourceNodes,
} from "../grouping";
import type { SnapshotGrouping } from "../../types/group";
import {
  createStructuralSnapshotCache,
  snapshotFooterRows,
  snapshotTreeNode,
  snapshotTreeNodes,
} from "../immutable-snapshot";

type ClientMode = "client" | "none";

export type InMemoryAggregator = (
  nodes: readonly TreeNode[],
  columns: readonly ColumnSchema[],
) => {
  perRowRollup: Map<RowKey, Record<ColId, unknown>>;
  footerRows: FooterRow[];
};

export type InMemoryLevelSourceOpts<F = unknown> = {
  initialNodes: readonly TreeNode[];
  columns: readonly ColumnSchema[];
  sortMode: ClientMode;
  filterMode: ClientMode;
  paginationMode: ClientMode;
  // Default `'none'`: the level exposes no group capability.
  groupMode?: ClientMode;
  // Honored only when the corresponding mode is `'client'`. With mode
  // `'none'` the verb is ignored and the snapshot omits the field.
  initialSort?: readonly SortDescriptor[];
  initialFilter?: F;
  initialGroupBy?: readonly ColId[];
  // Names this level in error messages. Default "inMemoryLevelSource".
  label?: string;
  initialPage?: number;
  initialPageSize?: number;
  footerRows?: readonly FooterRow[];
  aggregator?: InMemoryAggregator;
  onObserverError?: (error: unknown) => void;
  // The host's grammar-to-predicate compiler — the trust boundary for
  // filtering. The host owns `F`, the host owns the compiler, the grid
  // calls the resulting `RowPredicate` without inspection. Required when
  // `filterMode === 'client'` (the source must actually filter); ignored
  // when `'none'`. Construction throws when this combination is wired
  // wrong, surfacing the contract at the boundary.
  compileFilter?: (filter: F | undefined) => RowPredicate | undefined;
  // The rows form a tree through this parent-key field (see
  // `LevelSchema.tree`). A client filter then keeps matches in context.
  tree?: {
    readonly parentKeyField: string;
    // Default "ancestors-and-descendants".
    readonly matchContext?: TreeMatchContext;
  };
};

// An in-memory adapter level, and the bulk replacement of its rows, for a
// host that hands the level server-fetched rows. A replacement is the rows
// changing outside the grid: the level fetches them again.
export type InMemoryAdapterLevel = {
  readonly level: AdapterLevel;
  readonly replaceNodes: (nodes: readonly TreeNode[]) => void;
};

// Returned shape for hosts that construct an in-memory level source directly
// and want the `replaceNodes` verb.
export type InMemoryLevelSource = LevelDataSource & {
  replaceNodes: (nodes: readonly TreeNode[]) => void;
};

// The rows of one level, kept here (`localRows`) or elsewhere (the in-memory
// grid source's tree). `set` says how `next` was made from the rows `get`
// returned.
export type InMemoryRows = {
  readonly get: () => readonly TreeNode[];
  readonly set: (next: readonly TreeNode[], change: NodesChange) => void;
};

function localRows(initial: readonly TreeNode[]): InMemoryRows {
  let rows = initial;
  return {
    get: () => rows,
    set(next) {
      rows = next;
    },
  };
}

export function inMemoryLevelAdapter<F = unknown>(
  rows: InMemoryRows,
  opts: Omit<InMemoryLevelSourceOpts<F>, "initialNodes">,
  readonly = false,
): InMemoryAdapterLevel {
  if (opts.filterMode === "client" && !opts.compileFilter) {
    throw new Error(
      "inMemoryLevelSource: compileFilter is required when filterMode is 'client' — the source must compile the host's grammar to a RowPredicate",
    );
  }

  if (opts.groupMode === "client" && opts.paginationMode === "client") {
    throw new Error(
      "inMemoryLevelSource: groupMode 'client' cannot be combined with paginationMode 'client' — groups would cover one page only",
    );
  }
  if (opts.groupMode === "client" && opts.tree) {
    throw new Error(
      "inMemoryLevelSource: groupMode 'client' cannot be combined with tree — a level is either a tree or grouped",
    );
  }

  assertUniqueTreeNodeRowKeys(rows.get(), "inMemoryLevelSource initialNodes");
  const initialPage = opts.initialPage ?? 0;
  const initialPageSize = opts.initialPageSize ?? Number.POSITIVE_INFINITY;
  if (opts.paginationMode === "client") {
    assertPageWindow(initialPage, initialPageSize);
  }
  const label = opts.label ?? "inMemoryLevelSource";
  // Throws on a sort this level cannot apply, before the source exists.
  if (opts.sortMode === "client" && opts.initialSort) {
    makeRowComparator(opts.initialSort, opts.columns, label);
  }
  if (opts.groupMode === "client") {
    assertGroupColumns(opts.columns, label);
    if (opts.initialGroupBy) {
      assertGroupBy(opts.initialGroupBy, opts.columns, label);
    }
  }

  // Rows written by a command are snapshotted on ingress so caller-owned
  // nodes and column records cannot mutate a published source state without a
  // source command and notification. `rows` holds snapshots only.
  let structuralSnapshots = createStructuralSnapshotCache();
  const configuredFooterRows = opts.footerRows
    ? snapshotFooterRows(opts.footerRows, structuralSnapshots)
    : undefined;
  let sort: readonly SortDescriptor[] | undefined =
    opts.sortMode === "client" ? opts.initialSort : undefined;
  let filter: F | undefined =
    opts.filterMode === "client" ? opts.initialFilter : undefined;
  let groupBy: readonly ColId[] | undefined =
    opts.groupMode === "client" ? normalizeGroupBy(opts.initialGroupBy) : undefined;
  const page = opts.paginationMode === "client" ? initialPage : 0;
  const pageSize =
    opts.paginationMode === "client"
      ? initialPageSize
      : Number.POSITIVE_INFINITY;
  // Where the page window starts in the shaped rows.
  const pageStart =
    opts.paginationMode === "client" && Number.isFinite(pageSize)
      ? page * pageSize
      : 0;

  // The last answer, made from `lastBase`. Shaped again when the rows or
  // the query change.
  let cachedAnswer: FetchAnswer | null = null;
  let cachedShapeTotalCount = rows.get().length;
  // Last-published `nodes` and `footerRows` references — held so the next
  // recompute can reuse them when content didn't actually change.
  let lastNodes: readonly TreeNode[] | null = null;
  let lastFooterRows: readonly FooterRow[] | undefined = undefined;
  let lastContextRowKeys: readonly RowKey[] | undefined = undefined;

  // What the last full recompute shaped, kept so a cell write can patch it
  // instead of shaping every row again (`patchRecompute`).
  let lastBase: readonly TreeNode[] | null = null;
  // The rows after filter and sort, before the page window.
  let lastShaped: readonly TreeNode[] = [];
  // Base position -> position in `lastShaped`, or -1 when filtered out; and
  // the reverse.
  let shapedPosOfBase: Int32Array = new Int32Array(0);
  let basePosOfShaped: Int32Array = new Int32Array(0);
  let lastPredicate: RowPredicate | undefined;
  // Set when the sort or filter changes, so the next recompute shapes anew.
  let shapeChanged = true;
  // How the rows changed last: from the rows before to `rows.get()`.
  let rowsChange: NodesChange = RESET;
  // Base positions by key, built once per array of rows: when the rows are
  // shaped in full, so a write finds its row in time proportional to it.
  let indexed: readonly TreeNode[] | null = null;
  let indexByKey = new Map<RowKey, number>();

  function recompute(): void {
    const baseNodes = rows.get();
    if (!patchRecompute(baseNodes)) fullRecompute(baseNodes);
  }

  function fullRecompute(baseNodes: readonly TreeNode[]): void {
    let pipelineNodes: readonly TreeNode[] = baseNodes;

    let predicate: RowPredicate | undefined;
    let contextRowKeys: readonly RowKey[] | undefined;
    if (opts.filterMode === "client" && filter !== undefined) {
      predicate = opts.compileFilter!(filter);
      if (opts.tree && predicate) {
        const filtered = filterTreeSourceNodes(
          pipelineNodes,
          predicate,
          opts.tree,
        );
        pipelineNodes = filtered.nodes;
        contextRowKeys = filtered.contextRowKeys;
      } else {
        pipelineNodes = filterSourceNodes(pipelineNodes, predicate);
      }
    }

    if (opts.sortMode === "client") {
      pipelineNodes = sortSourceNodes(pipelineNodes, sort, opts.columns);
    }
    let grouping: SnapshotGrouping | undefined;
    if (groupBy) {
      const grouped = groupSourceNodes(
        pipelineNodes,
        groupBy,
        opts.columns,
        sort,
      );
      pipelineNodes = grouped.nodes;
      grouping = grouped.grouping;
    }
    const shapedNodes = pipelineNodes;

    cachedShapeTotalCount = pipelineNodes.length;
    if (opts.paginationMode === "client") {
      pipelineNodes = sliceSourceNodes(pipelineNodes, {
        offset: pageStart,
        limit: pageSize,
      });
    }

    // Base positions of the shaped rows: sort and filter shuffle the array,
    // but the node objects are still `===` to base entries.
    const baseIdxOf = new Map<TreeNode, number>();
    for (let i = 0; i < baseNodes.length; i++) baseIdxOf.set(baseNodes[i], i);
    indexRows(baseNodes);
    shapedPosOfBase = new Int32Array(baseNodes.length).fill(-1);
    basePosOfShaped = new Int32Array(shapedNodes.length);
    for (let i = 0; i < shapedNodes.length; i++) {
      const baseIdx = baseIdxOf.get(shapedNodes[i])!;
      shapedPosOfBase[baseIdx] = i;
      basePosOfShaped[i] = baseIdx;
    }

    let publishedNodes: readonly TreeNode[] = pipelineNodes;
    let footerRows: readonly FooterRow[] | undefined = configuredFooterRows;
    if (opts.aggregator) {
      const result = opts.aggregator(pipelineNodes, opts.columns);
      if (result.perRowRollup.size > 0) {
        publishedNodes = pipelineNodes.map((n) => {
          const rollup = result.perRowRollup.get(n.rowKey);
          if (!rollup) return n;
          return { ...n, rollup: { ...(n.rollup ?? {}), ...rollup } };
        });
      }
      if (result.footerRows.length > 0) {
        footerRows = [...(footerRows ?? []), ...result.footerRows];
      }
    }

    // Reuse prior `nodes` / `footerRows` references when the content is
    // structurally identical, letting displayed-row derivation reuse rows
    // across writes that didn't actually change the published view.
    const immutableNodes = snapshotTreeNodes(
      publishedNodes,
      structuralSnapshots,
    );
    const immutableFooterRows = footerRows
      ? snapshotFooterRows(footerRows, structuralSnapshots)
      : undefined;
    const finalNodes = nodesEqual(lastNodes, immutableNodes)
      ? lastNodes!
      : immutableNodes;
    const finalFooters = footerRowsEqual(lastFooterRows, immutableFooterRows)
      ? lastFooterRows
      : immutableFooterRows;
    const finalContextRowKeys =
      contextRowKeys && contextRowKeys.length > 0
        ? rowKeyListsEqual(lastContextRowKeys, contextRowKeys)
          ? lastContextRowKeys
          : Object.freeze([...contextRowKeys])
        : undefined;

    publish(finalNodes, finalFooters, finalContextRowKeys, grouping, RESET);
    lastBase = baseNodes;
    lastShaped = shapedNodes;
    lastPredicate = predicate;
    shapeChanged = false;
  }

  // A write that replaced rows in place, keeping every row key where it was
  // (a "cells" change, see `nodes-change.ts`), changes the published rows
  // only where a written row is shown. When each written row still passes
  // the filter it passed before, and still sits between its neighbours in
  // the sort, the shape stands: the written rows replace the old ones where
  // they were, and the published nodes are patched, in time proportional to
  // the rows written, and published as a "cells" change.
  // Otherwise, or with an aggregator (whose rollups read every row), a tree
  // filter (whose context rows read the whole tree), or groups (whose counts
  // and aggregates read every row of a group), returns false and the caller
  // recomputes in full.
  function patchRecompute(baseNodes: readonly TreeNode[]): boolean {
    if (lastBase === null || lastNodes === null || shapeChanged) return false;
    if (opts.aggregator || (opts.tree && lastPredicate) || groupBy) {
      return false;
    }
    const change = cellsChangeFrom(rowsChange, lastBase);
    if (!change) return false;
    const at = change.at;

    // Where each written row sits in the shaped rows, or -1 when filtered out.
    const shapedAt: number[] = [];
    for (const baseIdx of at) {
      const shapedPos = shapedPosOfBase[baseIdx];
      const passes = lastPredicate
        ? lastPredicate(baseNodes[baseIdx].columns)
        : true;
      if (passes !== shapedPos >= 0) return false;
      if (shapedPos >= 0) shapedAt.push(shapedPos);
    }

    const shaped =
      lastShaped === lastBase
        ? baseNodes
        : patchNodes(
            lastShaped,
            shapedAt,
            (pos) => baseNodes[basePosOfShaped[pos]],
            change.colIds,
          ).nodes;
    if (sort && sort.length > 0 && !stillSorted(shaped, shapedAt)) {
      return false;
    }

    const publishedAt: number[] = [];
    for (const shapedPos of shapedAt) {
      const index = shapedPos - pageStart;
      if (index >= 0 && index < lastNodes.length) publishedAt.push(index);
    }
    const published = patchNodes(
      lastNodes,
      publishedAt,
      (index) =>
        snapshotTreeNode(shaped[index + pageStart], structuralSnapshots),
      change.colIds,
    );

    publish(
      published.nodes,
      lastFooterRows,
      lastContextRowKeys,
      undefined,
      published.change,
    );
    lastBase = baseNodes;
    lastShaped = shaped;
    return true;
  }

  // Whether each written row (at `shapedAt`) still orders between its
  // neighbours under the sort's order (`makeSourceOrder`). Base positions
  // rank the shaped rows as their filtered positions do, because filtering
  // keeps input order.
  function stillSorted(
    shaped: readonly TreeNode[],
    shapedAt: readonly number[],
  ): boolean {
    const order = makeSourceOrder(sort!, opts.columns, label);
    const inOrder = (left: number, right: number) =>
      order(
        shaped[left],
        basePosOfShaped[left],
        shaped[right],
        basePosOfShaped[right],
      ) < 0;
    for (const pos of shapedAt) {
      if (pos > 0 && !inOrder(pos - 1, pos)) return false;
      if (pos < shaped.length - 1 && !inOrder(pos, pos + 1)) return false;
    }
    return true;
  }

  function publish(
    nodes: readonly TreeNode[],
    footerRows: readonly FooterRow[] | undefined,
    contextRowKeys: readonly RowKey[] | undefined,
    // Always undefined on the patch path, which a grouped level never takes.
    grouping: SnapshotGrouping | undefined,
    change: NodesChange,
  ): void {
    cachedAnswer = Object.freeze({
      nodes,
      ...(change.kind === "cells" ? { change } : {}),
      ...(footerRows ? { footerRows } : {}),
      ...(contextRowKeys ? { treeContextRowKeys: contextRowKeys } : {}),
      ...(grouping ? { grouping } : {}),
      totalCount: cachedShapeTotalCount,
    });
    lastNodes = nodes;
    lastFooterRows = footerRows;
    lastContextRowKeys = contextRowKeys;
  }

  function ensureFresh(): FetchAnswer {
    if (cachedAnswer === null || lastBase !== rows.get()) recompute();
    return cachedAnswer!;
  }

  function invalidate(): void {
    cachedAnswer = null;
  }

  function setSortQuery(nextSort: readonly SortDescriptor[] | undefined): "changed" | "unchanged" {
    if (sort === nextSort) return "unchanged";
    if (nextSort) makeRowComparator(nextSort, opts.columns, label);
    sort = nextSort ? Object.freeze([...nextSort]) : undefined;
    shapeChanged = true;
    invalidate();
    return "changed";
  }

  function setFilterQuery(nextFilter: F | undefined): "changed" | "unchanged" {
    if (filter === nextFilter) return "unchanged";
    filter = nextFilter;
    shapeChanged = true;
    invalidate();
    return "changed";
  }

  function setGroupQuery(next: readonly ColId[] | undefined): "changed" | "unchanged" {
    // Checked before anything changes, so a bad grouping leaves the current
    // one in place, and the set rejects, as `sort.set` does.
    if (next) assertGroupBy(next, opts.columns, label);
    const normalized = normalizeGroupBy(next);
    if (colIdListsEqual(groupBy, normalized)) return "unchanged";
    groupBy = normalized;
    shapeChanged = true;
    invalidate();
    return "changed";
  }

  const query: NonNullable<AdapterLevel["query"]> = {
    ...(opts.sortMode === "client" ? { sort: { current: () => sort, set: setSortQuery } } : {}),
    ...(opts.filterMode === "client"
      ? { filter: { current: () => filter, set: (next: unknown) => setFilterQuery(next as F | undefined) } }
      : {}),
    ...(opts.groupMode === "client" ? { group: { current: () => groupBy, set: setGroupQuery } } : {}),
  };

  function indexRows(base: readonly TreeNode[]): void {
    if (indexed === base) return;
    indexByKey = new Map(base.map((n, i) => [n.rowKey, i]));
    indexed = base;
  }

  function baseIndex(rowKey: RowKey): number | undefined {
    indexRows(rows.get());
    return indexByKey.get(rowKey);
  }

  // Applies one commit to the rows and answers each op. Sets go in as one
  // change, so a later fetch can shape them as a "cells" change. The ops of
  // one commit never conflict (the grid's row rule), so their order inside
  // the commit doesn't matter.
  function commit(ops: readonly CommitOp[]): readonly CommitResult[] {
    const results: (CommitResult | null)[] = ops.map(() => null);
    const sets: { i: number; baseIdx: number; colId: ColId; value: unknown }[] = [];
    ops.forEach((op, i) => {
      if (op.kind !== "set") return;
      const baseIdx = baseIndex(op.rowKey);
      if (baseIdx === undefined) {
        results[i] = { status: "rejected", reason: new Error(`${label}: no row with rowKey '${op.rowKey}'`) };
        return;
      }
      sets.push({ i, baseIdx, colId: op.colId, value: op.value });
    });
    if (sets.length > 0) {
      const writes = new Map<number, Record<ColId, unknown>>();
      for (const w of sets) writes.set(w.baseIdx, { ...writes.get(w.baseIdx), [w.colId]: w.value });
      const base = rows.get();
      const { nodes, change } = patchNodes(
        base,
        [...writes.keys()],
        (baseIdx) =>
          Object.freeze({
            ...base[baseIdx],
            columns: Object.freeze({ ...base[baseIdx].columns, ...writes.get(baseIdx) }),
          }),
        [...new Set(sets.map((w) => w.colId))],
      );
      setRows(nodes, change);
      for (const w of sets) results[w.i] = { status: "fulfilled", value: {} };
    }
    const inserted = new Map<number, TreeNode>();
    ops.forEach((op, i) => {
      if (op.kind === "set") return;
      try {
        if (op.kind === "insert") {
          const created = snapshotTreeNode(op.node, structuralSnapshots);
          const base = rows.get();
          assertTreeNodeCanBeInserted(base, created, `${label}: insert`);
          const idx = op.atIndex === undefined ? base.length : Math.max(0, Math.min(op.atIndex, base.length));
          const next = base.slice();
          next.splice(idx, 0, created);
          setRows(Object.freeze(next), RESET);
          inserted.set(i, created);
          results[i] = { status: "fulfilled", value: created };
        } else {
          const baseIdx = baseIndex(op.rowKey);
          if (baseIdx === undefined) throw new Error(`${label}: no row with rowKey '${op.rowKey}'`);
          const next = rows.get().slice();
          next.splice(baseIdx, 1);
          setRows(Object.freeze(next), RESET);
          results[i] = { status: "fulfilled", value: {} };
        }
      } catch (error) {
        results[i] = { status: "rejected", reason: error };
      }
    });
    // The answer restates the footer, so a total doesn't wait for the
    // refresh an open editor holds.
    const footerRows = opts.aggregator || configuredFooterRows ? ensureFresh().footerRows : undefined;
    return results.map((r, i) => {
      if (!r || r.status !== "fulfilled" || !footerRows) return r!;
      const node = inserted.get(i);
      const answer: WriteAnswer = { ...(r.value as WriteAnswer), footerRows };
      return { status: "fulfilled", value: node ? { ...answer, node } : answer };
    });
  }

  function setRows(next: readonly TreeNode[], change: NodesChange): void {
    // A cells change keeps every key at its position: the index stands.
    if (change.kind === "cells" && indexed === change.from) indexed = next;
    rowsChange = change;
    rows.set(next, change);
    invalidate();
  }

  const replaceNodes = (nodes: readonly TreeNode[]): void => {
    assertUniqueTreeNodeRowKeys(nodes, `${label}.replaceNodes`);
    structuralSnapshots = createStructuralSnapshotCache();
    rowsChange = RESET;
    rows.set(snapshotTreeNodes(nodes, structuralSnapshots), RESET);
    invalidate();
  };

  function canAppendRow(ctx: { readonly visibleCount: number }): boolean {
    if (opts.paginationMode === "none") return true;
    const totalCount = ensureFresh().totalCount ?? 0;
    if (ctx.visibleCount === 0) return page === 0 && totalCount === 0;
    return pageStart + ctx.visibleCount >= totalCount;
  }

  const level: AdapterLevel = {
    fetch: () => ({
      request: { sort, filter, groupBy, page, pageSize },
      ...(sort ? { sort } : {}),
      answer: ensureFresh(),
    }),
    ...(readonly ? {} : { commit }),
    ...(query.sort || query.filter || query.group ? { query } : {}),
    canAppendRow,
    ...(opts.tree ? { parentKeyField: opts.tree.parentKeyField } : {}),
  };
  return { level, replaceNodes };
}

export function inMemoryLevelSource<F = unknown>(
  opts: InMemoryLevelSourceOpts<F>,
): InMemoryLevelSource {
  return standalone(opts, false) as InMemoryLevelSource;
}

export function inMemoryReadonlyLevelSource<F = unknown>(
  opts: InMemoryLevelSourceOpts<F>,
): LevelDataSource {
  const { replaceNodes: _, ...source } = standalone(opts, true);
  return source;
}

const STANDALONE_PATH: GridPath = rootPath("level");

// A level source on its own: the kernel over one in-memory adapter level.
function standalone<F>(opts: InMemoryLevelSourceOpts<F>, readonly: boolean): InMemoryLevelSource {
  const { initialNodes, ...rest } = opts;
  const rows = localRows(snapshotTreeNodes(initialNodes, createStructuralSnapshotCache()));
  const adapter = inMemoryLevelAdapter<F>(rows, rest, readonly);
  let notify: ((path: GridPath) => void) | null = null;
  const data = syncGridDataSource(
    {
      rootPath: STANDALONE_PATH,
      level: () => adapter.level,
      canHaveChildRows: () => false,
      refreshDelay: 0,
      onRowsChanged: (fn) => {
        notify = fn;
        return () => {
          notify = null;
        };
      },
    },
    { ...(opts.onObserverError ? { onObserverError: opts.onObserverError } : {}) },
  );
  const source = data.rootSource();
  return {
    ...source,
    dispose() {
      data.dispose();
      source.dispose();
    },
    replaceNodes(nodes) {
      adapter.replaceNodes(nodes);
      notify?.(STANDALONE_PATH);
    },
  };
}

function assertPageWindow(page: number, pageSize: number): void {
  assertIntegerAtLeast(page, "page", 0);
  if (pageSize !== Number.POSITIVE_INFINITY) {
    assertIntegerAtLeast(pageSize, "pageSize", 1);
  }
}

// An empty grouping is no grouping.
function normalizeGroupBy(
  groupBy: readonly ColId[] | undefined,
): readonly ColId[] | undefined {
  return groupBy && groupBy.length > 0
    ? Object.freeze([...groupBy])
    : undefined;
}

function colIdListsEqual(
  a: readonly ColId[] | undefined,
  b: readonly ColId[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((colId, index) => colId === b[index]);
}

function nodesEqual(
  prev: readonly TreeNode[] | null,
  next: readonly TreeNode[],
): boolean {
  if (prev === null) return false;
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) if (prev[i] !== next[i]) return false;
  return true;
}

function footerRowsEqual(
  prev: readonly FooterRow[] | undefined,
  next: readonly FooterRow[] | undefined,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a === b) continue;
    if (a.rowKey !== b.rowKey) return false;
    const ak = Object.keys(a.columns);
    const bk = Object.keys(b.columns);
    if (ak.length !== bk.length) return false;
    for (const k of ak) if (a.columns[k] !== b.columns[k]) return false;
  }
  return true;
}
