// Expansion state for the parent rows of a level's displayed-rows tree
// (`DisplayedRowsState.tree`): the rows with children of a tree level
// (`LevelSchema.tree`) and the group rows of a grouped level
// (`LevelSnapshot.grouping`). A level is never both, so each path holds one
// view.
//
// It is displayed-rows view state, not coordinator state. The coordinator's
// `expansion` map decides which rows' child levels are mounted; it stores the
// same kind of view, but expanding there registers sources. A level starts
// from its default (`defaultExpanded` below) and records the rows the user
// flipped:
//
//   expanded(row) = row has children && (defaultExpanded XOR toggled.has(row))
//
// Rows and groups that appear later therefore follow the default, and
// `expandAll` / `collapseAll` also apply to them. This runtime is the only
// place that reads the default: derivation reads the view it is given.
// Changing the view replaces the path's view state object and invalidates its
// displayed rows as a "reset"; the new object is how the displayed-rows store
// tells a view change apart.
//
// Every write is reported once, to the level's listeners and to the host
// (`announce`): writes record their change in `pending`, and
// `announcePending` reports them. The displayed-rows runtime calls it after
// each invalidation of the path has finished, so a report always follows the
// derivation that shows the change, the cursor fix-ups that run with it, and
// the store's subscribers, whether a command, a snapshot or a draft caused it.
//
// Two source-driven rules hold for tree levels only:
//   - A new filter reveals its matches. The first ready snapshot after the
//     source's filter changed expands every context row, so each match shows
//     even if the user had collapsed one of its ancestors. Filters that match
//     "federal" and then "state" can share the same ancestors, so the rule
//     reads the filter, not the context rows. Any other snapshot, such as an
//     edit that turns a match into a context row, a new sort or a refetch,
//     leaves expansion to the user. A source without a filter capability
//     reveals its first ready result only: the grid cannot see its filter.
//   - Toggles for rows that left the snapshot are pruned.
// A group row's id is its chain of group keys, so the same group keeps its
// id across refreshes, sorts, filters and edits, and its state with it. Group
// toggles are never pruned: a group that disappears and comes back keeps its
// last state.
import type { LevelSourceState } from "../data-sources/types";
import type { DisplayedRowsViewState } from "../displayed-rows";
import {
  makeRowId,
  rowKeyOfRowId,
  type GridPath,
  type RowId,
  type RowKey,
} from "../types/identity";
import type { LevelSchema } from "../types/schema";
import { groupsDefaultExpanded, levelDefaultExpanded } from "../types/schema";
import { treeAncestors, type TreeStructure } from "../types/tree";
import {
  initialExpansion,
  isRowExpanded,
  pruneExpansionView,
  withAllRowsExpanded,
  withRowExpanded,
  type ExpansionView,
} from "../types/expansion";
import {
  createObserverList,
  type ObserverList,
} from "../observer-notification";

/** One row whose expansion changed, or every row when `rowId` is `null`. */
export type ExpansionChange = {
  readonly rowId: RowId | null;
  readonly expanded: boolean;
};

export type DisplayedTreeExpansionRuntime = ReturnType<
  typeof createDisplayedTreeExpansionRuntime
>;

export function createDisplayedTreeExpansionRuntime(args: {
  readonly schemaAt: (path: GridPath) => LevelSchema;
  /** The level's displayed-rows tree, `null` while it has none. */
  readonly structure: (path: GridPath) => TreeStructure | null;
  // A row the grid's own remove holds out of view: it keeps its expansion.
  readonly keptOutOfView?: (path: GridPath, rowKey: RowKey) => boolean;
  /** Re-derives the path's displayed rows after the view changed. */
  readonly invalidate: (path: GridPath) => void;
  readonly announce: (
    path: GridPath,
    changes: readonly ExpansionChange[],
  ) => void;
  readonly onObserverError?: (error: unknown) => void;
}) {
  const views = new Map<GridPath, ExpansionView>();
  const viewStates = new Map<GridPath, DisplayedRowsViewState>();
  // Changes written but not yet reported, in write order.
  const pending = new Map<GridPath, ExpansionChange[]>();
  // The filter whose result each tree path last revealed. A path that has
  // shown no ready snapshot yet has no entry.
  // Each tree level's context rows when it last revealed them.
  const revealedContextByPath = new Map<GridPath, ReadonlySet<RowKey>>();
  const listeners = new Map<GridPath, ObserverList<[]>>();

  // Whether a level's parent rows start expanded: a tree level's rows follow
  // `LevelSchema.defaultExpanded`, any other level's group rows
  // `LevelSchema.grouping.defaultExpanded`.
  function defaultExpanded(schema: LevelSchema): boolean {
    return schema.tree
      ? levelDefaultExpanded(schema)
      : groupsDefaultExpanded(schema);
  }

  function view(path: GridPath): ExpansionView {
    const existing = views.get(path);
    if (existing) return existing;
    const initial = initialExpansion(defaultExpanded(args.schemaAt(path)));
    views.set(path, initial);
    return initial;
  }

  function setView(path: GridPath, next: ExpansionView): void {
    views.set(path, next);
    viewStates.delete(path);
  }

  function viewState(path: GridPath): DisplayedRowsViewState {
    const existing = viewStates.get(path);
    if (existing) return existing;
    const next = Object.freeze({ expansion: view(path) });
    viewStates.set(path, next);
    return next;
  }

  function hasChildren(path: GridPath, rowId: RowId): boolean {
    return (args.structure(path)?.childrenById.get(rowId)?.length ?? 0) > 0;
  }

  function isExpanded(path: GridPath, rowId: RowId): boolean {
    return hasChildren(path, rowId) && isRowExpanded(view(path), rowId);
  }

  function record(path: GridPath, change: ExpansionChange): void {
    const existing = pending.get(path);
    if (existing) existing.push(change);
    else pending.set(path, [change]);
  }

  // Writes the toggle that makes `rowId` expanded or collapsed, whether or not
  // it has children yet, and records the change. Returns whether the stored
  // state changed.
  function writeExpanded(
    path: GridPath,
    rowId: RowId,
    expanded: boolean,
  ): boolean {
    const current = view(path);
    const next = withRowExpanded(current, rowId, expanded);
    if (next === current) return false;
    setView(path, next);
    record(path, { rowId, expanded });
    return true;
  }

  function setExpanded(path: GridPath, rowId: RowId, expanded: boolean): void {
    // A row without children has nothing to show or hide.
    if (!hasChildren(path, rowId)) return;
    if (writeExpanded(path, rowId, expanded)) args.invalidate(path);
  }

  function toggle(path: GridPath, rowId: RowId): void {
    setExpanded(path, rowId, !isExpanded(path, rowId));
  }

  function setAll(path: GridPath, expanded: boolean): void {
    const current = view(path);
    const next = withAllRowsExpanded(current, expanded);
    if (next === current) return;
    setView(path, next);
    record(path, { rowId: null, expanded });
    args.invalidate(path);
  }

  // Writes `rowIds` as expanded, in the order given, without re-deriving the
  // displayed rows. Returns whether anything changed. The store's
  // `beforeNotify` calls it directly (`openRows`): it is deriving the rows
  // already.
  function expandRows(path: GridPath, rowIds: readonly RowId[]): boolean {
    let changed = false;
    for (const rowId of rowIds) {
      if (writeExpanded(path, rowId, true)) changed = true;
    }
    return changed;
  }

  // Expands every row above `rowId`, outermost first, so the row is
  // displayed.
  function reveal(path: GridPath, rowId: RowId): void {
    const structure = args.structure(path);
    if (!structure) return;
    if (expandRows(path, treeAncestors(structure, rowId).reverse())) {
      args.invalidate(path);
    }
  }

  // Reports the changes written since the last report. The displayed-rows
  // runtime calls it after each invalidation of the path.
  function announcePending(path: GridPath): void {
    const changes = pending.get(path);
    if (!changes) return;
    pending.delete(path);
    listeners.get(path)?.notify();
    args.announce(path, changes);
  }

  // Called with each new source state, before the displayed rows are derived
  // from it. Its rules are a tree level's only. The early return is also what
  // keeps group toggles: a group row's key is never in `snapshot.nodes`, so
  // pruning would drop every one of them.
  function reconcileSnapshot(path: GridPath, state: LevelSourceState): void {
    if (args.schemaAt(path).tree === undefined) return;
    const snapshot = state.snapshot;
    const current = view(path);
    // A row the grid's own remove holds out of view keeps its expansion, so
    // it comes back as it was if the remove is refused.
    const present = new Set<RowKey>(snapshot.nodes.map((n) => n.rowKey));
    const pruned = pruneExpansionView(current, (rowId) => {
      const key = rowKeyOfRowId(rowId);
      return present.has(key) || (args.keptOutOfView?.(path, key) ?? false);
    });
    if (pruned !== current) setView(path, pruned);

    // The filter reveal is a set difference: a row is expanded when it first
    // becomes a context row, so a sort under an active filter doesn't expand
    // again what the user collapsed.
    const context = snapshot.treeContextRowKeys ?? [];
    const before = revealedContextByPath.get(path);
    if (before && sameKeys(before, context)) return;
    revealedContextByPath.set(path, new Set(context));
    for (const rowKey of context) {
      if (before?.has(rowKey)) continue;
      writeExpanded(path, makeRowId(path, rowKey), true);
    }
  }

  function sameKeys(a: ReadonlySet<RowKey>, b: readonly RowKey[]): boolean {
    return a.size === b.length && b.every((k) => a.has(k));
  }

  function parentOf(path: GridPath, rowId: RowId): RowId | null {
    return args.structure(path)?.parentById.get(rowId) ?? null;
  }

  function childrenOf(path: GridPath, rowId: RowId): readonly RowId[] {
    return args.structure(path)?.childrenById.get(rowId) ?? [];
  }

  function subscribe(path: GridPath, listener: () => void): () => void {
    let observers = listeners.get(path);
    if (!observers) {
      observers = createObserverList(args.onObserverError);
      listeners.set(path, observers);
    }
    return observers.subscribe(listener);
  }

  function unregister(path: GridPath): void {
    views.delete(path);
    viewStates.delete(path);
    pending.delete(path);
    revealedContextByPath.delete(path);
    listeners.get(path)?.clear();
    listeners.delete(path);
  }

  function dispose(): void {
    for (const observers of listeners.values()) observers.clear();
    listeners.clear();
    views.clear();
    viewStates.clear();
    pending.clear();
    revealedContextByPath.clear();
  }

  return {
    viewState,
    hasChildren,
    isExpanded,
    expand: (path: GridPath, rowId: RowId) => setExpanded(path, rowId, true),
    collapse: (path: GridPath, rowId: RowId) => setExpanded(path, rowId, false),
    toggle,
    expandAll: (path: GridPath) => setAll(path, true),
    collapseAll: (path: GridPath) => setAll(path, false),
    reveal,
    openRows: expandRows,
    announcePending,
    reconcileSnapshot,
    parentOf,
    childrenOf,
    subscribe,
    unregister,
    dispose,
  };
}
