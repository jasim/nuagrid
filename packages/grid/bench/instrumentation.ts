import type {
  FilterQueryCapability,
  GridDataSource,
  LevelDataSource,
  LevelQueryCapabilities,
  SortQueryCapability,
  WriteCapability,
} from "../src/core/data-sources/types";
import type { GridEvents } from "../src/core/runtime/emitter";
import type { GridRuntime } from "../src/core/runtime/runtime";

export type BenchCounters = {
  rootSourceCalls: number;
  resolveChildCalls: number;
  sourceStateCalls: number;
  sourceSubscribeCalls: number;
  sourceSubscriberFires: number;
  sourceDisposeCalls: number;
  sourceApplyChangesCalls: number;
  sourceCreateNodeCalls: number;
  sourceRemoveNodeCalls: number;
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
  hostMutationCommittedEvents: number;
  hostCellSelectionChangedEvents: number;
  hostRowSelectionChangedEvents: number;
  hostCellReconciledEvents: number;
  hostLevelStatusChangedEvents: number;
  hostPhantomRowCommittedEvents: number;
  hostPhantomRowCreateFailedEvents: number;
  hostCellActivationErrorEvents: number;
  hostRowActivatedEvents: number;
  hostTreeExpansionChangedEvents: number;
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
    hostMutationCommittedEvents: 0,
    hostCellSelectionChangedEvents: 0,
    hostRowSelectionChangedEvents: 0,
    hostCellReconciledEvents: 0,
    hostLevelStatusChangedEvents: 0,
    hostPhantomRowCommittedEvents: 0,
    hostPhantomRowCreateFailedEvents: 0,
    hostCellActivationErrorEvents: 0,
    hostRowActivatedEvents: 0,
    hostTreeExpansionChangedEvents: 0,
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
    dispose() {
      source.dispose();
    },
  };
}

export function eventCounters(counters: BenchCounters): {
  [E in keyof GridEvents]: (payload: GridEvents[E]) => void;
} {
  return {
    mutationCommitted: () => {
      counters.hostMutationCommittedEvents++;
    },
    cellSelectionChanged: () => {
      counters.hostCellSelectionChangedEvents++;
    },
    rowSelectionChanged: () => {
      counters.hostRowSelectionChangedEvents++;
    },
    cellReconciled: () => {
      counters.hostCellReconciledEvents++;
    },
    levelStatusChanged: () => {
      counters.hostLevelStatusChangedEvents++;
    },
    phantomRowCommitted: () => {
      counters.hostPhantomRowCommittedEvents++;
    },
    phantomRowCreateFailed: () => {
      counters.hostPhantomRowCreateFailedEvents++;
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
  };
}

export function attachRuntimeSubscribers(
  runtime: GridRuntime,
  counters: BenchCounters,
): () => void {
  const unsubs: Array<() => void> = [];
  for (const level of runtime.registeredLevels()) {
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
  return {
    ...instrumented,
    ...(sourceQuery ? { query: instrumentQuery(sourceQuery) } : {}),
    ...(sourceWrite ? { write: instrumentWrite(sourceWrite, counters) } : {}),
  };
}

function instrumentQuery(
  query: LevelQueryCapabilities,
): LevelQueryCapabilities {
  const { sort, filter, refetch } = query;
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
    ...(refetch ? { refetch: () => refetch() } : {}),
  };
}

function instrumentWrite(
  write: WriteCapability,
  counters: BenchCounters,
): WriteCapability {
  const { addSavedNode, canAppendRow } = write;
  return {
    applyChanges(changes) {
      counters.sourceApplyChangesCalls++;
      write.applyChanges(changes);
    },
    createNode(node, atIndex) {
      counters.sourceCreateNodeCalls++;
      return write.createNode(node, atIndex);
    },
    removeNode(rowKey) {
      counters.sourceRemoveNodeCalls++;
      return write.removeNode(rowKey);
    },
    onReconcile(fn) {
      counters.reconcileSubscribeCalls++;
      return write.onReconcile((event) => {
        counters.reconcileSubscriberFires++;
        fn(event);
      });
    },
    ...(addSavedNode
      ? { addSavedNode: (node, atIndex) => addSavedNode(node, atIndex) }
      : {}),
    ...(canAppendRow ? { canAppendRow: () => canAppendRow() } : {}),
  };
}
