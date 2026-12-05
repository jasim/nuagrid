// A data-source wrapper that counts what the grid asks of its sources, for the
// property-test fixture. It is the fixture's view of subscriptions and source
// lifetimes from outside the grid, using only the data-source interface: live
// subscriptions are `sourceSubscribeCalls - sourceUnsubscribeCalls` and
// `reconcileSubscribeCalls - reconcileUnsubscribeCalls`.
//
// Writes are inputs to the data source (`LevelWrites`); the counters keep
// their names from the write verbs they replace: `sourceApplyChangesCalls`
// counts `edit` calls, `sourceCreateNodeCalls` counts `saveDraft` calls (the
// verb that sends a new row), and `sourceRemoveNodeCalls` counts the rows
// `remove` is given. The `reconcile…` counters count the host-event
// subscription that replaced `onReconcile`: `GridDataSource.onWrite`.
//
// Adapted from `bench/instrumentation.ts`, with unsubscribe and grid-level
// dispose counters added and the benchmark's own `runtime…` subscriber
// counters left out (they stay 0 in the fixture). The bench copy is left
// unchanged; the two are separate for now.
//
// The wrapper forwards `query` unchanged, so sort, filter and grouping still work, and
// it imports only types from the grid, so it runs against source or `dist/`.

import type {
  FilterQueryCapability,
  GroupQueryCapability,
  GridDataSource,
  LevelDataSource,
  LevelQueryCapabilities,
  SortQueryCapability,
  LevelWrites,
} from "../src/core/data-sources/types";

export const DEBUG_COUNTER_NAMES = [
  "rootSourceCalls",
  "resolveChildCalls",
  "dataSourceDisposeCalls",
  "sourceStateCalls",
  "sourceSubscribeCalls",
  "sourceUnsubscribeCalls",
  "sourceSubscriberFires",
  "sourceDisposeCalls",
  "sourceApplyChangesCalls",
  "sourceCreateNodeCalls",
  "sourceRemoveNodeCalls",
  "sourceAddDraftCalls",
  "sourceDiscardDraftCalls",
  "reconcileSubscribeCalls",
  "reconcileUnsubscribeCalls",
  "reconcileSubscriberFires",
  "observerErrors",
] as const;

export type DebugCounterName = (typeof DEBUG_COUNTER_NAMES)[number];

/**
 * A flat, mutable record of counts. Create it once per page so the counts are
 * cumulative across runtimes; `counters()` on the bridge returns a copy.
 */
export type DebugCounters = Record<DebugCounterName, number>;

export function createDebugCounters(): DebugCounters {
  const counters = {} as DebugCounters;
  for (const name of DEBUG_COUNTER_NAMES) counters[name] = 0;
  return counters;
}

/**
 * Wraps a grid data source so every level source it hands out is counted.
 * An unsubscribe is counted once, on its first call, so the difference
 * between subscribes and unsubscribes is the number of live subscriptions.
 */
export function countingGridDataSource(
  source: GridDataSource,
  counters: DebugCounters,
): GridDataSource {
  return {
    rootSource() {
      counters.rootSourceCalls++;
      return countingLevelDataSource(source.rootSource(), counters);
    },
    resolveChild(parentPath, parentRowKey, childLevelName) {
      counters.resolveChildCalls++;
      return countingLevelDataSource(
        source.resolveChild(parentPath, parentRowKey, childLevelName),
        counters,
      );
    },
    canHaveChildRows(parentPath, node, childLevelName) {
      return source.canHaveChildRows(parentPath, node, childLevelName);
    },
    ...(source.hasUnsavedWork
      ? { hasUnsavedWork: () => source.hasUnsavedWork!() }
      : {}),
    ...(source.onWrite
      ? {
          onWrite(fn) {
            counters.reconcileSubscribeCalls++;
            const unsubscribe = source.onWrite!((event) => {
              counters.reconcileSubscriberFires++;
              fn(event);
            });
            return countOnce(unsubscribe, () => {
              counters.reconcileUnsubscribeCalls++;
            });
          },
        }
      : {}),
    dispose() {
      counters.dataSourceDisposeCalls++;
      source.dispose();
    },
  };
}

function countOnce(
  unsubscribe: () => void,
  count: () => void,
): () => void {
  let done = false;
  return () => {
    if (!done) {
      done = true;
      count();
    }
    unsubscribe();
  };
}

function countingLevelDataSource(
  source: LevelDataSource,
  counters: DebugCounters,
): LevelDataSource {
  const counted = {
    state() {
      counters.sourceStateCalls++;
      return source.state();
    },
    subscribe(fn) {
      counters.sourceSubscribeCalls++;
      const unsubscribe = source.subscribe(() => {
        counters.sourceSubscriberFires++;
        fn();
      });
      return countOnce(unsubscribe, () => {
        counters.sourceUnsubscribeCalls++;
      });
    },
    dispose() {
      counters.sourceDisposeCalls++;
      source.dispose();
    },
  } satisfies LevelDataSource;

  const sourceQuery = source.query;
  const sourceWrite = source.write;
  return {
    ...counted,
    ...(sourceQuery ? { query: forwardQuery(sourceQuery) } : {}),
    ...(sourceWrite ? { write: countingWrite(sourceWrite, counters) } : {}),
  };
}

function forwardQuery(query: LevelQueryCapabilities): LevelQueryCapabilities {
  const { sort, filter, group, refetch } = query;
  return {
    ...(sort
      ? {
          sort: {
            current: () => sort.current(),
            set: (nextSort) => sort.set(nextSort),
          } satisfies SortQueryCapability,
        }
      : {}),
    ...(filter
      ? {
          filter: {
            current: () => filter.current(),
            set: (nextFilter) => filter.set(nextFilter),
          } satisfies FilterQueryCapability<unknown>,
        }
      : {}),
    ...(group
      ? {
          group: {
            current: () => group.current(),
            set: (by) => group.set(by),
          } satisfies GroupQueryCapability,
        }
      : {}),
    ...(refetch ? { refetch: (opts) => refetch(opts) } : {}),
  };
}

function countingWrite(
  write: LevelWrites,
  counters: DebugCounters,
): LevelWrites {
  return {
    edit(edits) {
      counters.sourceApplyChangesCalls++;
      write.edit(edits);
    },
    remove(rowKeys) {
      counters.sourceRemoveNodeCalls += rowKeys.length;
      return write.remove(rowKeys);
    },
    addDraft(node, opts) {
      counters.sourceAddDraftCalls++;
      write.addDraft(node, opts);
    },
    saveDraft(rowKey) {
      counters.sourceCreateNodeCalls++;
      return write.saveDraft(rowKey);
    },
    discardDraft(rowKey) {
      counters.sourceDiscardDraftCalls++;
      write.discardDraft(rowKey);
    },
    retry: (rowKey, colId) => write.retry(rowKey, colId),
    keepServerValue: (rowKey, colId) => write.keepServerValue(rowKey, colId),
    editorOpen: (open) => write.editorOpen(open),
    canAppendRow: () => write.canAppendRow(),
  };
}
