import type { RowId } from "../types/identity";
import type {
  DisplayedRows,
  DisplayedRowSequence,
  LevelRow,
} from "../types/level-row";
import type { NodesChange } from "../data-sources/nodes-change";
import type {
  DisplayedRowsInput,
  DisplayedRowsState,
  PatchedDisplayedRowsState,
} from "./types";
import type { TreeStructure } from "../types/tree";
import {
  createObserverList,
  type ObserverErrorReporter,
  type ObserverList,
} from "../observer-notification";
import { displayedRowById } from "../types/level-row";

export type CreateDisplayedRowsStoreArgs = {
  readInput(): DisplayedRowsInput;
  deriveDisplayedRowsState(
    input: DisplayedRowsInput,
    previous?: DisplayedRowsState,
  ): DisplayedRowsState;
  // `previous` patched for `change`, or undefined to derive in full.
  // `previousInput` is the input `previous` was derived from.
  patchDisplayedRowsState(
    input: DisplayedRowsInput,
    previous: DisplayedRowsState,
    previousInput: DisplayedRowsInput,
    change: NodesChange,
  ): PatchedDisplayedRowsState | undefined;
  // Runs after the new state is installed and before subscribers wake.
  // `previous` is the state the change replaced, and `viewChanged` whether the
  // change was to the view state (an expansion) rather than to the rows or
  // drafts. Returning true says it changed the view state the rows derive
  // from (it opened a group); the store then derives once more, installs that
  // state, and calls it again with the same arguments, whose return is not
  // asked for. Subscribers wake once, after both.
  beforeNotify?: (
    previous: DisplayedRowsState,
    viewChanged: boolean,
  ) => boolean | void;
  onObserverError?: ObserverErrorReporter;
};

export type DisplayedRowsStore = {
  getDisplayedRows(): DisplayedRows;
  getDisplayedRowSequence(): DisplayedRowSequence;
  getDisplayedRow(rowId: RowId): LevelRow | undefined;
  /** Tree levels only: the whole tree, including rows hidden by collapse. */
  getTreeStructure(): TreeStructure | null;
  /**
   * Re-reads the input and derives the rows again. `change` says how the
   * source nodes changed since the last read; anything other than a source
   * change is a "reset".
   */
  invalidateDisplayedRows(change: NodesChange): void;
  /**
   * Observes the complete displayed-row value.
   *
   * Use this when a result depends on several visible rows, such as a selected
   * range summary. Row rendering should use the narrower sequence and
   * single-row subscriptions instead.
   */
  subscribeDisplayedRows(fn: () => void): () => void;
  subscribeDisplayedRowSequence(fn: () => void): () => void;
  subscribeDisplayedRow(rowId: RowId, fn: () => void): () => void;
  dispose(): void;
};

// External store for exactly one grid path's body read model.
//
// The store owns cached full-row and row-sequence snapshots plus three
// subscription surfaces:
//   - full-row subscribers care about the complete displayed-row snapshot;
//   - sequence subscribers care about the ordered row refs the body maps;
//   - row subscribers care about one `LevelRow` object by id.
//
// It does not know where data lives. On invalidation it asks `readInput` for
// the complete current recipe, patches the last result for a "cells" change
// of the source nodes or else runs the pure deriver, then compares object
// identities to decide which subscribers should wake: after a patch, only the
// subscribers of the rows it replaced. That keeps source, phantom, and future
// view-state changes on one path from leaking into React components that only
// care about another path or another row.
export function createDisplayedRowsStore(
  args: CreateDisplayedRowsStoreArgs,
): DisplayedRowsStore {
  let currentInput = args.readInput();
  let current = args.deriveDisplayedRowsState(currentInput, undefined);
  const displayedRowsSubscribers = createObserverList<[]>(args.onObserverError);
  const displayedRowSequenceSubscribers = createObserverList<[]>(
    args.onObserverError,
  );
  const displayedRowSubscribersById = new Map<RowId, ObserverList<[]>>();
  let disposed = false;

  function notifyDisplayedRowSequenceSubscribers(): void {
    displayedRowSequenceSubscribers.notify();
  }

  function notifyDisplayedRowSubscribers(rowId: RowId): void {
    displayedRowSubscribersById.get(rowId)?.notify();
  }

  return {
    getDisplayedRows() {
      return current.displayedRows;
    },
    getDisplayedRowSequence() {
      return current.displayedRowSequence;
    },
    getDisplayedRow(rowId) {
      return displayedRowById(current.displayedRows, rowId);
    },
    getTreeStructure() {
      return current.tree;
    },
    invalidateDisplayedRows(change) {
      if (disposed) return;
      const previous = current;
      const previousInput = currentInput;
      let input = args.readInput();
      const patched = args.patchDisplayedRowsState(
        input,
        previous,
        previousInput,
        change,
      );
      let next = patched
        ? patched.state
        : args.deriveDisplayedRowsState(input, previous);
      current = next;
      currentInput = input;
      // View state is replaced, never mutated, so a new object is a change of
      // view (an expansion) rather than of rows or drafts.
      const viewChanged = input.viewState !== previousInput.viewState;
      let resettled = false;
      if (args.beforeNotify?.(previous, viewChanged) === true) {
        input = args.readInput();
        next = args.deriveDisplayedRowsState(input, current);
        current = next;
        currentInput = input;
        resettled = true;
        args.beforeNotify(previous, viewChanged);
      }

      if (previous.displayedRows !== next.displayedRows) {
        displayedRowsSubscribers.notify();
      }

      if (previous.displayedRowSequence !== next.displayedRowSequence) {
        notifyDisplayedRowSequenceSubscribers();
      }

      // A patch replaced only the rows it names; a full derivation may have
      // replaced any.
      const rowIds =
        patched && !resettled
          ? patched.rowIds
          : Array.from(displayedRowSubscribersById.keys());
      for (const rowId of rowIds) {
        if (
          displayedRowById(previous.displayedRows, rowId) !==
          displayedRowById(next.displayedRows, rowId)
        ) {
          notifyDisplayedRowSubscribers(rowId);
        }
      }
    },
    subscribeDisplayedRows(fn) {
      if (disposed) return () => {};
      return displayedRowsSubscribers.subscribe(fn);
    },
    subscribeDisplayedRowSequence(fn) {
      if (disposed) return () => {};
      return displayedRowSequenceSubscribers.subscribe(fn);
    },
    subscribeDisplayedRow(rowId, fn) {
      if (disposed) return () => {};
      let observers = displayedRowSubscribersById.get(rowId);
      if (!observers) {
        observers = createObserverList(args.onObserverError);
        displayedRowSubscribersById.set(rowId, observers);
      }
      const unsubscribe = observers.subscribe(fn);
      let unsubscribed = false;
      return () => {
        if (unsubscribed) return;
        unsubscribed = true;
        unsubscribe();
        if (observers.size() === 0) displayedRowSubscribersById.delete(rowId);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      displayedRowsSubscribers.clear();
      displayedRowSequenceSubscribers.clear();
      for (const observers of displayedRowSubscribersById.values()) {
        observers.clear();
      }
      displayedRowSubscribersById.clear();
    },
  };
}
