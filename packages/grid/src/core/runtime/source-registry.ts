import {
  rowKeyListsEqual,
  trailingEdge,
  type GridPath,
  type RowKey,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import {
  createObserverList,
  reportObserverError,
  type ObserverList,
} from "../observer-notification";
import type {
  LevelDataSource,
  LevelQueryCapabilities,
  LevelSnapshot,
  LevelSourceState,
  LevelStatus,
  RuntimeLevelDataSource,
  SourceLoadResult,
} from "../data-sources/types";
import { hasLoaded } from "../data-sources/types";
import type { CellsChange } from "../data-sources/types";
import {
  createStructuralSnapshotCache,
  snapshotLevelSnapshot,
  snapshotPatchedTreeNodes,
} from "../data-sources/immutable-snapshot";
import {
  assertCellsReplacement,
  cellsChangeFrom,
  RESET,
  type NodesChange,
} from "../data-sources/nodes-change";

declare const levelHandleBrand: unique symbol;

/** Opaque identity for one registration of a grid path. */
export type LevelHandle = {
  readonly path: GridPath;
  readonly [levelHandleBrand]: never;
};

export type SourceRefresh = {
  readonly handle: LevelHandle;
  readonly state: LevelSourceState;
  readonly statusChanged:
    { readonly status: LevelStatus; readonly error?: Error } | undefined;
  // How `state`'s nodes changed from those of the state before. A "cells"
  // change also leaves the rest of the snapshot (footer rows, tree context
  // row keys, cell writes) and the status as they were. The registry hands
  // on a source's "cells" change only once it has checked it
  // (`cacheCellsChange`).
  readonly change: NodesChange;
};

type RowMembership = {
  // A row receives a new generation whenever its key enters after being
  // absent. Operations issued for an older occurrence then become stale.
  readonly generation: number;
  // The row's position in the cached nodes while it is present; undefined
  // once it left. A "cells" change keeps every position.
  readonly index: number | undefined;
};

type SourceEntry = {
  readonly handle: LevelHandle;
  readonly path: GridPath;
  readonly source: LevelDataSource;
  /**
   * The snapshot of the source state last read, as the source published it,
   * whose nodes a source's "cells" change names as its `from`; null before
   * the first read. When `state` is ready, its nodes are the snapshots of
   * these nodes, position for position. `cacheState` is the only writer of
   * both.
   */
  sourceSnapshot: LevelSnapshot | null;
  /** Whether `sourceSnapshot.nodes` was frozen when the registry read it. */
  sourceNodesFrozen: boolean;
  /** Current and historical membership for stale-target detection. */
  readonly membership: Map<RowKey, RowMembership>;
  /** Source, reconcile, level, and view cleanup tied to this registration. */
  readonly registrationCleanup: Set<() => void>;
  /** Subscribers of the readonly `level.data` view. */
  readonly viewListeners: ObserverList<[]>;
  state: LevelSourceState;
  lastNotifiedStatus: LevelStatus;
  hasIdentityError: boolean;
  view: RuntimeLevelDataSource | undefined;
  active: boolean;
  disposed: boolean;
};

export type SourceRegistry = ReturnType<typeof createSourceRegistry>;

export function createSourceRegistry(args: {
  readonly rootPath: GridPath;
  readonly assertRuntimeLive: () => void;
  readonly runOperation: <T>(operation: () => Promise<T>) => Promise<T>;
  readonly onRefresh: (refresh: SourceRefresh) => void;
  // Puts a source's publish on the runtime's queue (`mailbox.ts`): it is
  // handled once the input being handled, if any, is done.
  readonly post: (input: () => void) => void;
  // A host listener's subscription to a level's data (`observe` in the
  // runtime): it hears of a step once the step is done.
  readonly observe: (
    subscribe: (observer: () => void) => () => void,
    listener: () => void,
  ) => () => void;
  // Level-specific rules for one node, such as the row shapes a tree level
  // accepts. A violation is treated like a row-identity failure.
  readonly validateNode?: (path: GridPath, node: TreeNode) => void;
  readonly onObserverError?: (error: unknown) => void;
}) {
  // `entries` contains only current registrations. `entriesByHandle` also
  // finds a deactivated entry during final disposal and rejects stale handles.
  const entries = new Map<GridPath, SourceEntry>();
  const entriesByHandle = new WeakMap<LevelHandle, SourceEntry>();
  const adaptedSourceSnapshots = new WeakMap<LevelSnapshot, LevelSnapshot>();
  const adaptedStructuralSnapshots = createStructuralSnapshotCache();
  const adaptedSnapshotsByNodes = new WeakMap<
    readonly TreeNode[],
    SnapshotRest & { readonly snapshot: LevelSnapshot }
  >();
  let membershipGeneration = 0;
  // Set by `close()`: the registry still caches what sources publish but
  // delivers it to no one.
  let closed = false;
  // The registered paths, identity-stable until a path registers or leaves,
  // so a reader can tell whether the registry changed since its last read.
  let pathSnapshot: readonly GridPath[] | null = null;
  // Per parent path, a count that moves whenever one of its child paths
  // registers or leaves, so a reader of one parent's children can tell
  // whether they changed without scanning every path.
  const childMembershipVersions = new Map<GridPath, number>();

  // Every change to `entries` goes through here.
  function membershipChanged(path: GridPath): void {
    pathSnapshot = null;
    const parentPath = trailingEdge(path)?.parentPath;
    if (parentPath === undefined) return;
    childMembershipVersions.set(
      parentPath,
      (childMembershipVersions.get(parentPath) ?? 0) + 1,
    );
  }

  function childMembershipVersion(parentPath: GridPath): number {
    return childMembershipVersions.get(parentPath) ?? 0;
  }

  function entryForHandle(handle: LevelHandle): SourceEntry | undefined {
    const entry = entriesByHandle.get(handle);
    return entry?.active && entries.get(entry.path) === entry
      ? entry
      : undefined;
  }

  function assertHandleLive(handle: LevelHandle): SourceEntry {
    args.assertRuntimeLive();
    const entry = entryForHandle(handle);
    if (!entry) throw new Error("Grid level is no longer registered.");
    return entry;
  }

  function handleFor(path: GridPath): LevelHandle {
    args.assertRuntimeLive();
    const entry = entries.get(path);
    if (!entry?.active) throw missingSourceError(path);
    return entry.handle;
  }

  function has(path: GridPath): boolean {
    return entries.get(path)?.active === true;
  }

  function paths(): readonly GridPath[] {
    pathSnapshot ??= Object.freeze(Array.from(entries.keys()));
    return pathSnapshot;
  }

  function source(path: GridPath): LevelDataSource | undefined {
    const entry = entries.get(path);
    return entry?.active ? entry.source : undefined;
  }

  function state(path: GridPath): LevelSourceState {
    const entry = entries.get(path);
    if (!entry?.active) throw missingSourceError(path);
    return entry.state;
  }

  function stateForHandle(handle: LevelHandle): LevelSourceState {
    return assertHandleLive(handle).state;
  }

  function adaptSnapshot(
    entry: SourceEntry,
    snapshot: LevelSnapshot,
  ): LevelSnapshot {
    // Sources may allocate a new wrapper around unchanged node/footer arrays.
    // Reuse the adapted snapshot so downstream identity comparisons stay quiet.
    const existing = adaptedSourceSnapshots.get(snapshot);
    if (existing) return existing;
    const byNodes = adaptedSnapshotsByNodes.get(snapshot.nodes);
    if (byNodes && restAdaptsAlike(byNodes, snapshot)) {
      adaptedSourceSnapshots.set(snapshot, byNodes.snapshot);
      return byNodes.snapshot;
    }
    return rememberAdapted(
      snapshot,
      snapshotLevelSnapshot(snapshot, adaptedStructuralSnapshots),
    );
  }

  function rememberAdapted(
    snapshot: LevelSnapshot,
    adapted: LevelSnapshot,
  ): LevelSnapshot {
    adaptedSourceSnapshots.set(snapshot, adapted);
    adaptedSnapshotsByNodes.set(snapshot.nodes, {
      footerRows: snapshot.footerRows,
      treeContextRowKeys: snapshot.treeContextRowKeys,
      grouping: snapshot.grouping,
      cellWrites: snapshot.cellWrites,
      rowWrites: snapshot.rowWrites,
      drafts: snapshot.drafts,
      updating: snapshot.updating,
      sort: snapshot.sort,
      epoch: snapshot.epoch,
      snapshot: adapted,
    });
    return adapted;
  }

  // Caches the source's new state and returns how the cached state's nodes
  // changed. A ready state's "cells" change from the nodes the registry last
  // read, with the rest of the snapshot as it was, is checked and patched
  // (`cacheCellsChange`): row keys and membership stay as they are, and the
  // change carries on. Anything else, or a change that fails the check, is
  // adapted and checked in full, row keys included, and is a "reset".
  function cacheState(entry: SourceEntry, next: LevelSourceState): NodesChange {
    const read = entry.sourceSnapshot;
    const readFrozen = entry.sourceNodesFrozen;
    entry.sourceSnapshot = next.snapshot;
    entry.sourceNodesFrozen = Object.isFrozen(next.snapshot.nodes);
    try {
      // A "cells" change is valid in any phase, within one epoch.
      if (
        read !== null &&
        next.status === entry.state.status &&
        next.snapshot.epoch === read.epoch
      ) {
        const cells = cellsChangeFrom(next.nodesChange ?? RESET, read.nodes);
        if (cells && restAdaptsAlike(next.snapshot, read)) {
          const change = cacheCellsChange(
            entry,
            next.snapshot,
            cells,
            readFrozen,
          );
          if (change) return change;
        }
      }
      const adapted = snapshotSourceState(next, (snapshot) =>
        adaptSnapshot(entry, snapshot),
      );
      assertUniqueNodeKeys(adapted.snapshot.nodes, entry.path);
      for (const node of adapted.snapshot.nodes) {
        args.validateNode?.(entry.path, node);
      }
      entry.state = adapted;
      entry.hasIdentityError = false;
      updateMembership(entry, adapted.snapshot.nodes);
    } catch (cause) {
      // Duplicate or malformed row identity makes lookup and mutation unsafe.
      // Preserve the last usable snapshot as an error state and disable writes.
      const error = errorOf(cause);
      const previous = entry.state.snapshot;
      entry.state = Object.freeze({
        status: hasLoaded(entry.state) ? "refreshError" : "initialError",
        snapshot: previous,
        error,
      });
      entry.hasIdentityError = true;
    }
    return RESET;
  }

  // Checks a source's "cells" change (`CellsChange`) from the nodes the
  // registry last read, `from`, against the nodes it made: `from` was frozen
  // when read, so it is as it was then; the lengths match; each listed
  // position is one of the nodes, and its node keeps its row key and every
  // column outside `colIds` (`assertCellsReplacement`); every unlisted
  // position holds `from`'s node, a pointer compare over the level. Then
  // patches the cached nodes with snapshots of the replaced ones and returns
  // the change of the cached nodes. When a check fails, the source broke the
  // contract: reports it and returns undefined, and the caller rebuilds.
  function cacheCellsChange(
    entry: SourceEntry,
    snapshot: LevelSnapshot,
    change: CellsChange,
    fromFrozen: boolean,
  ): NodesChange | undefined {
    const { nodes } = snapshot;
    const { from, colIds } = change;
    const listed = new Set(change.at);
    try {
      if (!fromFrozen) {
        throw new Error(
          "its `from` list was not frozen when the grid read it",
        );
      }
      if (nodes.length !== from.length) {
        throw new Error(
          `the change keeps ${from.length} nodes, but there are ${nodes.length}`,
        );
      }
      for (const index of listed) {
        if (!Number.isInteger(index) || index < 0 || index >= nodes.length) {
          throw new Error(`position ${index} is not one of the nodes`);
        }
        assertCellsReplacement(from[index], nodes[index], colIds);
      }
      for (let index = 0; index < nodes.length; index++) {
        if (nodes[index] !== from[index] && !listed.has(index)) {
          throw new Error(
            `the node at position ${index} (row "${from[index].rowKey}") was replaced, but the change does not list it`,
          );
        }
      }
    } catch (cause) {
      reportObserverError(
        new Error(
          `GridRuntime: the source at path "${entry.path}" published a "cells" nodes change that breaks its contract (${errorOf(cause).message}). The grid rebuilt the level instead.`,
          { cause },
        ),
        args.onObserverError,
      );
      return undefined;
    }
    const held = entry.state.snapshot;
    const patched = snapshotPatchedTreeNodes(
      held.nodes,
      from,
      nodes,
      [...listed],
      adaptedStructuralSnapshots,
    );
    if (patched.nodes !== held.nodes) {
      for (const index of patched.at) {
        args.validateNode?.(entry.path, patched.nodes[index]);
      }
      entry.state = Object.freeze({
        ...entry.state,
        snapshot: rememberAdapted(
          snapshot,
          Object.freeze({ ...held, nodes: patched.nodes }),
        ),
      });
    }
    return Object.freeze({
      kind: "cells",
      from: held.nodes,
      at: patched.at,
      colIds,
    });
  }

  function updateMembership(entry: SourceEntry, nodes: readonly TreeNode[]) {
    const previous = new Map(entry.membership);
    const present = new Map(nodes.map((node, index) => [node.rowKey, index]));
    for (const [rowKey, membership] of previous) {
      entry.membership.set(rowKey, {
        generation: membership.generation,
        index: present.get(rowKey),
      });
    }
    for (const [rowKey, index] of present) {
      const old = previous.get(rowKey);
      entry.membership.set(rowKey, {
        generation:
          old?.index !== undefined ? old.generation : ++membershipGeneration,
        index,
      });
    }
  }

  // `next` is the state the source published. Each publish is handled with
  // its own state, in order, so a "cells" change follows the state it was
  // made from.
  function refresh(entry: SourceEntry, next: LevelSourceState): void {
    // Source state is cached before onRefresh runs. Every runtime callback can
    // therefore re-read this entry and observe the new state. A closed
    // registry caches and stops there.
    if (!entry.active || entries.get(entry.path) !== entry) return;
    const change = cacheState(entry, next);
    if (closed) return;
    const status = entry.state.status;
    const statusChanged =
      entry.lastNotifiedStatus === status
        ? undefined
        : {
            status,
            ...(entry.state.status === "initialError" ||
            entry.state.status === "refreshError"
              ? { error: entry.state.error }
              : {}),
          };
    entry.lastNotifiedStatus = status;
    args.onRefresh({
      handle: entry.handle,
      state: entry.state,
      statusChanged,
      change,
    });
  }

  function register(
    path: GridPath,
    acquire: () => LevelDataSource,
  ): LevelHandle {
    args.assertRuntimeLive();
    // Registration is idempotent for the current path lifetime. This is what
    // makes repeated expansion reuse its already acquired child source.
    if (entries.has(path)) return entries.get(path)!.handle;
    const source = acquire();
    const handle = Object.freeze({ path }) as LevelHandle;
    const entry: SourceEntry = {
      handle,
      path,
      source,
      sourceSnapshot: null,
      sourceNodesFrozen: false,
      membership: new Map(),
      registrationCleanup: new Set(),
      viewListeners: createObserverList(args.onObserverError),
      state: EMPTY_INITIAL_STATE,
      lastNotifiedStatus: "initialLoading",
      hasIdentityError: false,
      view: undefined,
      active: true,
      disposed: false,
    };
    entries.set(path, entry);
    membershipChanged(path);
    entriesByHandle.set(handle, entry);
    const acquired: Array<() => void> = [];
    try {
      // Read the first state before subscribing. A conforming source publishes
      // state before notification, so no later callback can expose an older
      // snapshot than this one.
      cacheState(entry, source.state());
      entry.lastNotifiedStatus = entry.state.status;
      acquired.push(
        source.subscribe(() => {
          const next = source.state();
          args.post(() => refresh(entry, next));
        }),
      );
      for (const cleanup of acquired) entry.registrationCleanup.add(cleanup);
      return handle;
    } catch (error) {
      entry.active = false;
      entries.delete(path);
      membershipChanged(path);
      for (const cleanup of acquired.reverse()) cleanupSafely(cleanup);
      disposeEntry(entry);
      throw error;
    }
  }

  function addCleanup(handle: LevelHandle, cleanup: () => void): () => void {
    // Cleanup joins the registration lifetime and is itself idempotent. Level
    // subscriptions use this to stop when their source registration ends.
    const entry = assertHandleLive(handle);
    let active = true;
    const tracked = () => {
      if (!active) return;
      active = false;
      entry.registrationCleanup.delete(tracked);
      cleanupSafely(cleanup);
    };
    entry.registrationCleanup.add(tracked);
    return tracked;
  }

  function deactivate(handle: LevelHandle): LevelHandle | undefined {
    // Deactivation makes every dynamic view fail immediately. Source disposal
    // is separate so the runtime can first release dependent level resources.
    const entry = entryForHandle(handle);
    if (!entry) return undefined;
    entry.active = false;
    entries.delete(entry.path);
    membershipChanged(entry.path);
    for (const cleanup of Array.from(entry.registrationCleanup).reverse()) {
      cleanupSafely(cleanup);
    }
    entry.registrationCleanup.clear();
    entry.viewListeners.clear();
    return handle;
  }

  function deactivatePath(path: GridPath): LevelHandle | undefined {
    const entry = entries.get(path);
    return entry ? deactivate(entry.handle) : undefined;
  }

  function disposeHandle(handle: LevelHandle): void {
    const entry = entriesByHandle.get(handle);
    if (entry) disposeEntry(entry);
  }

  function disposeEntry(entry: SourceEntry): void {
    if (entry.disposed) return;
    entry.disposed = true;
    cleanupSafely(() => entry.source.dispose());
    entry.membership.clear();
    entry.view = undefined;
  }

  // Stops every delivery: `onRefresh` and the `level.data` listeners. Registrations stay, so an operation still settling reads the
  // cache that `refresh` keeps up to date; `dispose()` releases them later,
  // the child levels of rows that left since included.
  function close(): void {
    closed = true;
    for (const entry of entries.values()) entry.viewListeners.clear();
  }

  function dispose(): void {
    for (const entry of Array.from(entries.values())) {
      deactivate(entry.handle);
      disposeEntry(entry);
    }
  }

  function view(handle: LevelHandle): RuntimeLevelDataSource {
    const entry = assertHandleLive(handle);
    if (entry.view) return entry.view;
    const query = wrapQuery(entry);
    // The public view keeps reads, queries, and reconcile observation. Concrete
    // write verbs stay behind the runtime mutation boundary.
    entry.view = Object.freeze({
      get canWrite() {
        assertHandleLive(handle);
        return entry.source.write !== undefined;
      },
      state: () => stateForHandle(handle),
      subscribe(listener: () => void) {
        assertHandleLive(handle);
        return addCleanup(
          handle,
          args.observe(entry.viewListeners.subscribe, listener),
        );
      },
      ...(query ? { query } : {}),
    });
    return entry.view;
  }

  function wrapQuery(entry: SourceEntry): LevelQueryCapabilities | undefined {
    const sourceQuery = entry.source.query;
    if (!sourceQuery) return undefined;
    const handle = entry.handle;
    return Object.freeze({
      ...(sourceQuery.sort
        ? {
            sort: Object.freeze({
              current: () => {
                assertHandleLive(handle);
                return sourceQuery.sort!.current();
              },
              set: (
                sort: Parameters<
                  NonNullable<typeof sourceQuery.sort>["set"]
                >[0],
              ) =>
                args.runOperation(async () => {
                  assertHandleLive(handle);
                  return adaptLoadResult(
                    entry,
                    await sourceQuery.sort!.set(sort),
                  );
                }),
            }),
          }
        : {}),
      ...(sourceQuery.filter
        ? {
            filter: Object.freeze({
              current: () => {
                assertHandleLive(handle);
                return sourceQuery.filter!.current();
              },
              set: (
                filter: Parameters<
                  NonNullable<typeof sourceQuery.filter>["set"]
                >[0],
              ) =>
                args.runOperation(async () => {
                  assertHandleLive(handle);
                  return adaptLoadResult(
                    entry,
                    await sourceQuery.filter!.set(filter),
                  );
                }),
            }),
          }
        : {}),
      ...(sourceQuery.group
        ? {
            group: Object.freeze({
              current: () => {
                assertHandleLive(handle);
                return sourceQuery.group!.current();
              },
              set: (
                by: Parameters<
                  NonNullable<typeof sourceQuery.group>["set"]
                >[0],
              ) =>
                args.runOperation(async () => {
                  assertHandleLive(handle);
                  return adaptLoadResult(
                    entry,
                    await sourceQuery.group!.set(by),
                  );
                }),
            }),
          }
        : {}),
      ...(sourceQuery.refetch
        ? {
            refetch: (opts?: { readonly newEpoch?: boolean }) =>
              args.runOperation(async () => {
                assertHandleLive(handle);
                return adaptLoadResult(entry, await sourceQuery.refetch!(opts));
              }),
          }
        : {}),
    });
  }

  function adaptLoadResult(
    entry: SourceEntry,
    result: SourceLoadResult,
  ): SourceLoadResult {
    if (result.kind === "superseded" || result.kind === "disposed")
      return result;
    const current = entry.state;
    if (current.status === "ready") return { kind: "ready", state: current };
    if (
      current.status === "initialError" ||
      current.status === "refreshError"
    ) {
      return { kind: "error", state: current };
    }
    return { kind: "unchanged", state: current };
  }

  function notifyView(handle: LevelHandle): void {
    // Runtime orchestration calls this only after displayed rows, selection,
    // boundary navigation, and host status events have processed the refresh.
    const entry = entryForHandle(handle);
    entry?.viewListeners.notify();
  }

  // Wakes every level's `level.data` listeners, for a change all their reads
  // share: the runtime faulted, so each read now throws.
  function notifyViews(): void {
    for (const entry of entries.values()) {
      if (entry.active) entry.viewListeners.notify();
    }
  }

  function membershipGenerationFor(path: GridPath, rowKey: RowKey) {
    const membership = entries.get(path)?.membership.get(rowKey);
    return membership?.index !== undefined ? membership.generation : undefined;
  }

  // The cached node of a row the level's snapshot holds, and its position,
  // from the row's membership: the one lookup of a row by key in the source
  // snapshot.
  function locateNode(
    path: GridPath,
    rowKey: RowKey,
  ): { readonly node: TreeNode; readonly index: number } | undefined {
    const entry = entries.get(path);
    const index = entry?.membership.get(rowKey)?.index;
    if (entry === undefined || index === undefined) return undefined;
    return { node: entry.state.snapshot.nodes[index], index };
  }

  function isWritable(path: GridPath): boolean {
    const entry = entries.get(path);
    return !!entry?.source.write && !entry.hasIdentityError;
  }

  function cleanupSafely(cleanup: () => void): void {
    try {
      cleanup();
    } catch (error) {
      reportObserverError(error, args.onObserverError);
    }
  }

  return {
    register,
    has,
    paths,
    childMembershipVersion,
    handleFor,
    assertHandleLive,
    entryForHandle,
    source,
    state,
    stateForHandle,
    view,
    addCleanup,
    deactivate,
    deactivatePath,
    disposeHandle,
    close,
    dispose,
    notifyView,
    notifyViews,
    membershipGenerationFor,
    locateNode,
    isWritable,
  };
}

// The parts of a snapshot besides its nodes that decide how it adapts.
type SnapshotRest = Pick<
  LevelSnapshot,
  | "footerRows"
  | "treeContextRowKeys"
  | "grouping"
  | "cellWrites"
  | "rowWrites"
  | "drafts"
  | "updating"
  | "sort"
  | "epoch"
>;

// Whether two snapshots with the same (or patched) nodes adapt alike.
function restAdaptsAlike(a: SnapshotRest, b: SnapshotRest): boolean {
  return (
    a.footerRows === b.footerRows &&
    rowKeyListsEqual(a.treeContextRowKeys, b.treeContextRowKeys) &&
    a.grouping === b.grouping &&
    a.cellWrites === b.cellWrites &&
    a.rowWrites === b.rowWrites &&
    a.drafts === b.drafts &&
    a.updating === b.updating &&
    a.sort === b.sort &&
    a.epoch === b.epoch
  );
}

function snapshotSourceState(
  state: LevelSourceState,
  snapshotFor: (snapshot: LevelSnapshot) => LevelSnapshot,
): LevelSourceState {
  return Object.freeze({
    status: state.status,
    snapshot: snapshotFor(state.snapshot),
    ...(state.error ? { error: state.error } : {}),
  });
}

function assertUniqueNodeKeys(
  nodes: readonly TreeNode[],
  path: GridPath,
): void {
  const seen = new Set<RowKey>();
  for (const node of nodes) {
    if (seen.has(node.rowKey)) {
      throw new Error(
        `GridRuntime: duplicate TreeNode.rowKey "${node.rowKey}" at path "${path}".`,
      );
    }
    seen.add(node.rowKey);
  }
}

function missingSourceError(path: GridPath): Error {
  return new Error(
    `GridRuntime: no source has been resolved for path "${path}".`,
  );
}

function errorOf(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

const EMPTY_LEVEL_SNAPSHOT: LevelSnapshot = Object.freeze({
  nodes: Object.freeze([]),
  epoch: 0,
});
const EMPTY_INITIAL_STATE: LevelSourceState = Object.freeze({
  status: "initialLoading",
  snapshot: EMPTY_LEVEL_SNAPSHOT,
});
// Live source registrations for one grid runtime.
//
// A path string names a location, while LevelHandle names one particular
// registration of that location. The distinction matters after a parent row is
// removed: an old level object must remain stale even if the same path is later
// registered again.
//
// The registry adapts source state before the rest of the runtime sees it. It
// freezes snapshots, preserves identities, validates row keys, tracks row
// membership generations, and publishes a readonly runtime source view. A
// snapshot whose rows are already frozen is taken without a copy
// (`immutable-snapshot.ts`). Every source is treated alike: the registry
// checks row keys on every reset, and checks a source's "cells" change
// (`cacheCellsChange`) before it passes it on to the runtime.
