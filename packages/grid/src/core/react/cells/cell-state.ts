// What a level's cells read about themselves besides their row: their status
// (focus, range, editing) and their write state.
//
// A cell's status depends on the level's controller and on the order of its
// rows, and its write state on the level's source. Each change of those
// concerns a few rows: a cursor move the row it leaves and the row it
// enters, a range change the rows at its edges, a write state the row
// written. When every cell subscribed to the controller, the row sequence
// and the source itself, each change woke every mounted cell of the level,
// a thousand on a typical screen, to find that nothing changed for most of
// them. The level's cells share one `LevelCellState` instead. It observes
// those stores on their behalf while a cell listens, reads the change once,
// and wakes only the cells of the rows whose facts changed. It reads the
// runtime through the public API, as every renderer does.

import type { GridController } from "../../interaction/controller";
import type { GridLevelRuntime } from "../../runtime/grid-level-runtime";
import { controllerFor } from "../../runtime/runtime-controls";
import type { GridRuntime } from "../../runtime/runtime";
import type { ControllerState } from "../../types/controller-state";
import type { CellWriteState } from "../../data-sources/types";
import type { ColId, GridPath, RowId, RowKey } from "../../types/identity";
import type { DisplayedRows } from "../../types/level-row";
import {
  createObserverList,
  type ObserverList,
} from "../../observer-notification";
import {
  sameSelectionColumns,
  selectionCoversColumn,
  selectionCoversRow,
  type CellSelectionState,
  type CellSelectionStatus,
} from "../../types/selection";

/**
 * A row's part of its cells' status: the column whose editor is open, the
 * focused column, and the cell range when it covers the row. A cell's status
 * follows from these and its column alone (`cellStatusOf`).
 */
export type RowCellFacts = {
  readonly editing: ColId | null;
  readonly focus: ColId | null;
  readonly selection: CellSelectionState | null;
};

export type CellWrites = ReadonlyMap<ColId, CellWriteState>;

export type LevelCellState = {
  readonly level: GridLevelRuntime;
  readonly controller: GridController;
  /** The facts of a row's cells now. */
  rowFacts(rowId: RowId): RowCellFacts;
  /** Calls `listener` after the facts of the row's cells change. */
  subscribeRowFacts(rowId: RowId, listener: () => void): () => void;
  /** The write states of a data row's cells now, by column. */
  rowWrites(rowKey: RowKey): CellWrites | undefined;
  /** Calls `listener` after the write states of the row's cells change. */
  subscribeRowWrites(rowKey: RowKey, listener: () => void): () => void;
};

/**
 * Editing wins, but only while the cursor is on this level: `liveCellFocus`
 * is the level's mirror of the cell cursor and is null on every other level,
 * so editing chrome cannot paint on a level the cursor is not in.
 */
function rowCellFactsOf(
  s: ControllerState,
  rowId: RowId,
  displayed: DisplayedRows,
): RowCellFacts {
  return {
    editing:
      s.editing && s.liveCellFocus && s.editing.coord.rowId === rowId
        ? s.editing.coord.colId
        : null,
    focus: s.liveCellFocus?.rowId === rowId ? s.liveCellFocus.colId : null,
    selection:
      s.cellSelection && selectionCoversRow(s.cellSelection, rowId, displayed)
        ? s.cellSelection
        : null,
  };
}

// Whether every cell of the row has the same status under both.
function sameRowCellFacts(a: RowCellFacts, b: RowCellFacts): boolean {
  return (
    a.editing === b.editing &&
    a.focus === b.focus &&
    (a.selection === b.selection ||
      (a.selection !== null &&
        b.selection !== null &&
        sameSelectionColumns(a.selection, b.selection)))
  );
}

// Whether a row's cells have the same write states under both: the same
// columns, each with the same state object. A source may build the row's map
// anew on each snapshot.
function sameCellWrites(
  a: CellWrites | undefined,
  b: CellWrites | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.size !== b.size) return false;
  for (const [colId, state] of a) {
    if (b.get(colId) !== state) return false;
  }
  return true;
}

/** One cell's status from its row's facts. */
export function cellStatusOf(
  facts: RowCellFacts,
  colId: ColId,
  colOrder: readonly ColId[],
): CellSelectionStatus {
  if (facts.editing === colId) return "editing";
  if (facts.focus === colId) return "focus";
  if (facts.selection && selectionCoversColumn(facts.selection, colId, colOrder))
    return "in-selection";
  return "none";
}

type Watched<T> = { value: T; readonly listeners: ObserverList<[]> };

const byLevel = new WeakMap<GridLevelRuntime, LevelCellState>();

/**
 * The cell state of a registered level, shared by its cells. A level
 * registered again gets a new one.
 */
export function levelCellStateFor(
  runtime: GridRuntime,
  path: GridPath,
): LevelCellState {
  const level = runtime.level(path);
  let state = byLevel.get(level);
  if (!state) {
    state = createLevelCellState(level, controllerFor(runtime, path));
    byLevel.set(level, state);
  }
  return state;
}

function createLevelCellState(
  level: GridLevelRuntime,
  controller: GridController,
): LevelCellState {
  const facts = new Map<RowId, Watched<RowCellFacts>>();
  const writes = new Map<RowKey, Watched<CellWrites | undefined>>();
  let offFacts: (() => void) | null = null;
  let offWrites: (() => void) | null = null;

  function rowWrites(rowKey: RowKey): CellWrites | undefined {
    return level.data.state().snapshot.cellWrites?.get(rowKey);
  }

  // A row's facts change with the controller and with the row order (a sort
  // or an insert moves rows into or out of a range).
  function checkFacts(): void {
    const s = controller.getState();
    const displayed = level.displayedRows();
    for (const [rowId, watched] of Array.from(facts)) {
      const next = rowCellFactsOf(s, rowId, displayed);
      if (sameRowCellFacts(watched.value, next)) continue;
      watched.value = next;
      watched.listeners.notify();
    }
  }

  function checkWrites(): void {
    for (const [rowKey, watched] of Array.from(writes)) {
      const next = rowWrites(rowKey);
      if (sameCellWrites(watched.value, next)) continue;
      watched.value = next;
      watched.listeners.notify();
    }
  }

  // Adds a listener for a key, observing the stores on the first one and
  // letting them go after the last.
  function watch<K, T>(
    map: Map<K, Watched<T>>,
    key: K,
    read: () => T,
    listener: () => void,
    observe: () => void,
    release: () => void,
  ): () => void {
    if (map.size === 0) observe();
    let watched = map.get(key);
    if (!watched) {
      watched = { value: read(), listeners: createObserverList() };
      map.set(key, watched);
    }
    const listeners = watched.listeners;
    const unsubscribe = listeners.subscribe(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      unsubscribe();
      if (listeners.size() > 0 || map.get(key)?.listeners !== listeners) return;
      map.delete(key);
      if (map.size === 0) release();
    };
  }

  return {
    level,
    controller,
    rowFacts: (rowId) =>
      rowCellFactsOf(controller.getState(), rowId, level.displayedRows()),
    subscribeRowFacts: (rowId, listener) =>
      watch(
        facts,
        rowId,
        () =>
          rowCellFactsOf(controller.getState(), rowId, level.displayedRows()),
        listener,
        () => {
          const offController = controller.subscribe(checkFacts);
          const offSequence = level.subscribeDisplayedRowSequence(checkFacts);
          offFacts = () => {
            offController();
            offSequence();
          };
        },
        () => {
          offFacts?.();
          offFacts = null;
        },
      ),
    rowWrites,
    subscribeRowWrites: (rowKey, listener) =>
      watch(
        writes,
        rowKey,
        () => rowWrites(rowKey),
        listener,
        () => {
          offWrites = level.data.subscribe(checkWrites);
        },
        () => {
          offWrites?.();
          offWrites = null;
        },
      ),
  };
}
