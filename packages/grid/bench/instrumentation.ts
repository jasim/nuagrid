import type {
  FilterQueryCapability,
  GridDataSource,
  GroupQueryCapability,
  LevelDataSource,
  LevelQueryCapabilities,
  SortQueryCapability,
  LevelWrites,
} from "../src/core/data-sources/types";
import type { GridEvents } from "../src/core/runtime/emitter";
import type { GridRuntime } from "../src/core/runtime/runtime";
import { controllerFor } from "../src/core/runtime/runtime-controls";

// The cells a mounted grid renders: each subscribes to its level's controller
// the way GridDataCell does. Levels fill the window in registry order.
const VIEWPORT_ROWS = 40;
const VIEWPORT_COLUMNS = 12;

export type BenchCounters = {
  rootSourceCalls: number;
  resolveChildCalls: number;
  sourceStateCalls: number;
  sourceSubscribeCalls: number;
  sourceSubscriberFires: number;
  sourceDisposeCalls: number;
  // Writes are inputs to the data source (`LevelWrites`). The counters keep
  // the names of the verbs they replace: `edit` calls, `saveDraft` calls
  // (the verb that sends a new row), and the rows `remove` is given.
  sourceApplyChangesCalls: number;
  sourceCreateNodeCalls: number;
  sourceRemoveNodeCalls: number;
  // The host-event subscription that replaced `onReconcile`:
  // `GridDataSource.onWrite`, and the `saved`/`failed` events it delivers.
  reconcileSubscribeCalls: number;
  reconcileSubscriberFires: number;
  runtimeDisplayedSequenceSubscribes: number;
  runtimeDisplayedSequenceFires: number;
  runtimeDisplayedRowSubscribes: number;
  runtimeDisplayedRowFires: number;
  runtimeActiveRowSubscribes: number;
  runtimeActiveRowFires: number;
  runtimeSelectedRowSubscribes: number;
  runtimeSelectedRowFires: number;
  runtimeRowInteractionSubscribes: number;
  runtimeRowInteractionFires: number;
  controllerCellSubscribes: number;
  controllerCellFires: number;
  controllerEffectsSubscribes: number;
  controllerEffectsFires: number;
  // Writes made, as the removed `mutationCommitted` event counted them (no
  // event fires when a write is made now): one per `edit`, `saveDraft` and
  // `remove` call on the instrumented level sources.
  hostMutationCommittedEvents: number;
  hostSavedEvents: number;
  hostFailedEvents: number;
  hostCellSelectionChangedEvents: number;
  hostRowSelectionChangedEvents: number;
  hostLevelStatusChangedEvents: number;
  hostPhantomRowKeyMovedEvents: number;
  hostCellActivationErrorEvents: number;
  hostRowActivatedEvents: number;
  hostTreeExpansionChangedEvents: number;
  hostGroupExpansionChangedEvents: number;
};

export function createBenchCounters(): BenchCounters {
  return {
    rootSourceCalls: 0,
    resolveChildCalls: 0,
    sourceStateCalls: 0,
    sourceSubscribeCalls: 0,
    sourceSubscriberFires: 0,
    sourceDisposeCalls: 0,
    sourceApplyChangesCalls: 0,
    sourceCreateNodeCalls: 0,
    sourceRemoveNodeCalls: 0,
    reconcileSubscribeCalls: 0,
    reconcileSubscriberFires: 0,
    runtimeDisplayedSequenceSubscribes: 0,
    runtimeDisplayedSequenceFires: 0,
    runtimeDisplayedRowSubscribes: 0,
    runtimeDisplayedRowFires: 0,
    runtimeActiveRowSubscribes: 0,
    runtimeActiveRowFires: 0,
    runtimeSelectedRowSubscribes: 0,
    runtimeSelectedRowFires: 0,
    runtimeRowInteractionSubscribes: 0,
    runtimeRowInteractionFires: 0,
    controllerCellSubscribes: 0,
    controllerCellFires: 0,
    controllerEffectsSubscribes: 0,
    controllerEffectsFires: 0,
    hostMutationCommittedEvents: 0,
    hostSavedEvents: 0,
    hostFailedEvents: 0,
    hostCellSelectionChangedEvents: 0,
    hostRowSelectionChangedEvents: 0,
    hostLevelStatusChangedEvents: 0,
    hostPhantomRowKeyMovedEvents: 0,
    hostCellActivationErrorEvents: 0,
    hostRowActivatedEvents: 0,
    hostTreeExpansionChangedEvents: 0,
    hostGroupExpansionChangedEvents: 0,
  };
}

export function instrumentGridDataSource(
  source: GridDataSource,
  counters: BenchCounters,
): GridDataSource {
  return {
    rootSource() {
      counters.rootSourceCalls++;
      return instrumentLevelDataSource(source.rootSource(), counters);
    },
    resolveChild(parentPath, parentRowKey, childLevelName) {
      counters.resolveChildCalls++;
      return instrumentLevelDataSource(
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
            return source.onWrite!((event) => {
              counters.reconcileSubscriberFires++;
              fn(event);
            });
          },
        }
      : {}),
    dispose() {
      source.dispose();
    },
  };
}

export function eventCounters(counters: BenchCounters): {
  [E in keyof GridEvents]: (payload: GridEvents[E]) => void;
} {
  return {
    saved: () => {
      counters.hostSavedEvents++;
    },
    failed: () => {
      counters.hostFailedEvents++;
    },
    cellSelectionChanged: () => {
      counters.hostCellSelectionChangedEvents++;
    },
    rowSelectionChanged: () => {
      counters.hostRowSelectionChangedEvents++;
    },
    levelStatusChanged: () => {
      counters.hostLevelStatusChangedEvents++;
    },
    phantomRowKeyMoved: () => {
      counters.hostPhantomRowKeyMovedEvents++;
    },
    cellActivationError: () => {
      counters.hostCellActivationErrorEvents++;
    },
    rowActivated: () => {
      counters.hostRowActivatedEvents++;
    },
    treeExpansionChanged: () => {
      counters.hostTreeExpansionChangedEvents++;
    },
    groupExpansionChanged: () => {
      counters.hostGroupExpansionChangedEvents++;
    },
  };
}

export function attachRuntimeSubscribers(
  runtime: GridRuntime,
  counters: BenchCounters,
): () => void {
  const unsubs: Array<() => void> = [];
  let viewportRows = VIEWPORT_ROWS;
  for (const level of runtime.registeredLevels()) {
    // One effect runner per mounted level.
    const controller = controllerFor(runtime, level.path);
    counters.controllerEffectsSubscribes++;
    unsubs.push(
      controller.effects.subscribe(() => {
        counters.controllerEffectsFires++;
      }),
    );
    const rows = level.displayedRowSequence().rows.slice(0, viewportRows);
    viewportRows -= rows.length;
    const columns = level.schema.columns.slice(0, VIEWPORT_COLUMNS);
    for (let cell = 0; cell < rows.length * columns.length; cell++) {
      counters.controllerCellSubscribes++;
      unsubs.push(
        controller.subscribe(() => {
          counters.controllerCellFires++;
        }),
      );
    }
    counters.runtimeDisplayedSequenceSubscribes++;
    unsubs.push(
      level.subscribeDisplayedRowSequence(() => {
        counters.runtimeDisplayedSequenceFires++;
      }),
    );
    counters.runtimeActiveRowSubscribes++;
    unsubs.push(
      level.subscribeActiveRow(() => {
        counters.runtimeActiveRowFires++;
      }),
    );
    counters.runtimeSelectedRowSubscribes++;
    unsubs.push(
      level.subscribeSelectedRowIds(() => {
        counters.runtimeSelectedRowFires++;
      }),
    );
    counters.runtimeRowInteractionSubscribes++;
    unsubs.push(
      level.subscribeRowInteractionSnapshot(() => {
        counters.runtimeRowInteractionFires++;
      }),
    );
    for (const row of level.displayedRowSequence().rows) {
      counters.runtimeDisplayedRowSubscribes++;
      unsubs.push(
        level.subscribeDisplayedRow(row.id, () => {
          counters.runtimeDisplayedRowFires++;
        }),
      );
    }
  }
  return () => {
    for (const unsub of unsubs) unsub();
  };
}

function instrumentLevelDataSource(
  source: LevelDataSource,
  counters: BenchCounters,
): LevelDataSource {
  const instrumented = {
    state() {
      counters.sourceStateCalls++;
      return source.state();
    },
    subscribe(fn) {
      counters.sourceSubscribeCalls++;
      return source.subscribe(() => {
        counters.sourceSubscriberFires++;
        fn();
      });
    },
    dispose() {
      counters.sourceDisposeCalls++;
      source.dispose();
    },
  } satisfies LevelDataSource;

  const sourceQuery = source.query;
  const sourceWrite = source.write;
  // The wrapper hands on the source's own states, and with them their
  // `nodesChange`, so the runtime takes the same path as without it.
  return {
    ...instrumented,
    ...(sourceQuery ? { query: instrumentQuery(sourceQuery) } : {}),
    ...(sourceWrite ? { write: instrumentWrite(sourceWrite, counters) } : {}),
  };
}

function instrumentQuery(
  query: LevelQueryCapabilities,
): LevelQueryCapabilities {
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

function instrumentWrite(
  write: LevelWrites,
  counters: BenchCounters,
): LevelWrites {
  return {
    edit(edits) {
      counters.sourceApplyChangesCalls++;
      counters.hostMutationCommittedEvents++;
      write.edit(edits);
    },
    remove(rowKeys) {
      counters.sourceRemoveNodeCalls += rowKeys.length;
      counters.hostMutationCommittedEvents++;
      return write.remove(rowKeys);
    },
    addDraft: (node, opts) => write.addDraft(node, opts),
    saveDraft(rowKey) {
      counters.sourceCreateNodeCalls++;
      counters.hostMutationCommittedEvents++;
      return write.saveDraft(rowKey);
    },
    discardDraft: (rowKey) => write.discardDraft(rowKey),
    retry: (rowKey, colId) => write.retry(rowKey, colId),
    keepServerValue: (rowKey, colId) => write.keepServerValue(rowKey, colId),
    editorOpen: (open) => write.editorOpen(open),
    canAppendRow: () => write.canAppendRow(),
  };
}
