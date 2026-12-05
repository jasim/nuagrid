import type { SavedRow } from "./drafts";
import type {
  CellChange,
  RuntimeLevelDataSource,
} from "../data-sources/types";
import type { ColId, Coord, GridPath, RowId, RowKey } from "../types/identity";
import type {
  DisplayedRows,
  DisplayedRowSequence,
  LevelRow,
  PhantomRow,
  TreeNode,
} from "../types/level-row";
import type {
  RowCursor,
  RowInteractionSnapshot,
  RowSelection,
} from "../types/row-selection";
import type { CellRenderActivation, LevelSchema } from "../types/schema";
import type { GridPresentation } from "../types/presentation";
import type { Mailbox } from "./mailbox";
import type { RowOperationTarget } from "./row-operations";

/**
 * Expansion and structure of a tree level (`LevelSchema.tree`), whose rows
 * form a tree through a parent-key field.
 */
export type GridLevelTree = {
  /** Reads whether a row with children is expanded. A leaf reads `false`. */
  isExpanded(rowId: RowId): boolean;
  /** Shows a row's children. A leaf is left unchanged. */
  expand(rowId: RowId): void;
  /** Hides a row's descendants and moves a cursor out of them. */
  collapse(rowId: RowId): void;
  /** Applies `expand` or `collapse` from the row's current state. */
  toggle(rowId: RowId): void;
  /** Expands every row, including rows that load later. */
  expandAll(): void;
  /** Collapses every row, including rows that load later. */
  collapseAll(): void;
  /** Expands every ancestor of a row so that the row is displayed. */
  reveal(rowId: RowId): void;
  /** Reads a row's parent, or `null` for a top-level row. */
  parentOf(rowId: RowId): RowId | null;
  /** Reads a row's children in display order, including hidden ones. */
  childrenOf(rowId: RowId): readonly RowId[];
  /**
   * Adds a draft row under a data row and reveals it. The draft's parent-key
   * field holds the parent's row key unless `columns` supplies a value.
   * Returns the draft's row id. Throws, as `drafts.add` does, on a level
   * whose options do not set `allowPhantoms`, and when the host's
   * `phantomRows.makeRowKey` returns a loaded row's key or another draft's.
   */
  addChild(
    parentRowId: RowId,
    columns?: Readonly<Record<ColId, unknown>>,
  ): RowId;
  /** Observes expansion changes on this level. */
  subscribe(listener: () => void): () => void;
};

/**
 * The group rows of a level whose source can group
 * (`LevelQueryCapabilities.group`). It reads the same way as
 * `GridLevelTree`: while the level is grouped, its group rows are the
 * parents of the rows they hold. While it is not grouped, every read is empty
 * and every command does nothing.
 */
export type GridLevelGroups = {
  /** Reads whether a group row is expanded. Any other row reads `false`. */
  isExpanded(rowId: RowId): boolean;
  /** Shows a group's rows. Any other row is left unchanged. */
  expand(rowId: RowId): void;
  /** Hides a group's rows and moves a cursor out of them to the group row. */
  collapse(rowId: RowId): void;
  /** Applies `expand` or `collapse` from the group's current state. */
  toggle(rowId: RowId): void;
  /** Expands every group, including groups that appear later. */
  expandAll(): void;
  /** Collapses every group, including groups that appear later. */
  collapseAll(): void;
  /** Expands the groups above a row so that the row is displayed. */
  reveal(rowId: RowId): void;
  /** Reads the innermost group row above a row, or `null` for none. */
  groupOf(rowId: RowId): RowId | null;
  /** Reads the data rows inside a group in display order, hidden ones included. */
  rowsOf(groupRowId: RowId): readonly RowId[];
  /** Observes group expansion changes on this level. */
  subscribe(listener: () => void): () => void;
};

/**
 * Expansion of a level's rows into its child levels
 * (`LevelSchema.childLevels`). Expanding a row registers its child levels,
 * which starts their fetches.
 */
export type GridLevelChildLevels = {
  /** Reads whether a row's child levels are shown. */
  isExpanded(rowId: RowId): boolean;
  /**
   * Registers missing child levels before publishing the expanded state.
   * Calling this for an already expanded row is a no-op.
   */
  expand(rowId: RowId): void;
  /**
   * Hides child levels while retaining their registered resources. A row that
   * leaves the loaded rows, such as on a page change, is collapsed and its
   * child levels are released; they are fetched again if the row returns.
   */
  collapse(rowId: RowId): void;
  /** Applies `expand` or `collapse` from the row's current state. */
  toggle(rowId: RowId): void;
  /**
   * Expands every row, including rows that load later. Each expanded row
   * registers its child levels, which starts their fetches.
   */
  expandAll(): void;
  /** Collapses every row, including rows that load later. */
  collapseAll(): void;
  /**
   * Reads the child levels shown under this level's rows: each displayed row
   * that is expanded and has registered child levels, mapped to those levels
   * in schema order. A renderer mounts these levels under their rows.
   *
   * The map keeps its identity while its contents stay the same, so it can
   * be a store snapshot with `subscribeShown`.
   */
  shown(): ReadonlyMap<RowId, readonly GridLevelRuntime[]>;
  /**
   * Calls `listener` after `shown()` changes, whatever changed it: an expand
   * or a collapse, rows that came or left, or child levels that registered
   * or were released.
   */
  subscribeShown(listener: () => void): () => void;
  /** Observes expansion changes on this level only. */
  subscribe(listener: () => void): () => void;
};

/**
 * The public runtime for one registered grid path.
 *
 * Static fields remain readable after the level is unregistered. Dynamic
 * reads and commands are lifetime-guarded by the owning GridRuntime.
 */
export type GridLevelRuntime = {
  /** The dynamic location of this level in the expanded grid hierarchy. */
  readonly path: GridPath;
  /** The static level definition selected by the path's final level name. */
  readonly schema: LevelSchema;
  /**
   * The level's source state, query commands, and reconciliation events.
   * Writes stay on this level runtime so every write uses runtime validation
   * and host events.
   */
  readonly data: RuntimeLevelDataSource;

  /** Reads the complete row model for interaction or imperative work. */
  displayedRows(): DisplayedRows;
  /** Reads the ordered row identities used to mount and reorder row shells. */
  displayedRowSequence(): DisplayedRowSequence;
  /** Reads one displayed row without subscribing to every row in the level. */
  displayedRow(rowId: RowId): LevelRow | undefined;
  /**
   * Issues a current, source-backed target for a later row operation.
   * The result is absent for a stale id or a non-data row.
   */
  dataRowTarget(rowId: RowId): RowOperationTarget<"data"> | undefined;
  /**
   * Observes changes to the complete displayed rows for this level.
   *
   * Use this with `displayedRows()` when a calculation depends on several
   * visible rows. Components concerned with row order or one row should prefer
   * the narrower subscriptions below.
   */
  subscribeDisplayedRows(listener: () => void): () => void;
  /**
   * Observes additions, removals, reordering, and row-kind changes.
   * Cell-content changes do not wake this subscription when row refs stay the
   * same.
   */
  subscribeDisplayedRowSequence(listener: () => void): () => void;
  /** Observes content or capability changes for one displayed row. */
  subscribeDisplayedRow(rowId: RowId, listener: () => void): () => void;

  /** Reads the row that currently drives active-row behavior on this path. */
  activeRow(): RowCursor | null;
  /** Reads the configured row-selection value before displayed-order projection. */
  selectedRows(): RowSelection;
  /** Reads selected row ids in current displayed order. */
  selectedRowIds(): readonly RowId[];
  /** Reads active and selected status for all affected rows in one snapshot. */
  rowInteractionSnapshot(): RowInteractionSnapshot;
  /** Observes active-row changes and ignores unrelated cursor changes. */
  subscribeActiveRow(listener: () => void): () => void;
  /**
   * Observes the configured selection value. It follows active-row changes
   * when selection is derived, and stored row selection when it is independent.
   */
  subscribeSelectedRows(listener: () => void): () => void;
  /**
   * Observes the selected-id projection. Displayed-row changes can wake this
   * subscription even when the selection value itself did not change.
   */
  subscribeSelectedRowIds(listener: () => void): () => void;
  /** Observes the combined active/selected row decoration snapshot. */
  subscribeRowInteractionSnapshot(listener: () => void): () => void;

  /** Replaces independent row selection with one row. */
  selectRow(rowId: RowId): void;
  /** Writes a row-selection value after normalizing it against displayed rows. */
  setRowSelection(selection: RowSelection): void;
  /** Adds or removes one row from independent row selection. */
  toggleRowSelection(rowId: RowId): void;
  /** Extends independent row selection to a displayed row. */
  extendRowSelectionTo(rowId: RowId): void;
  /** Clears stored independent row selection for this path. */
  clearRowSelection(): void;
  /**
   * Puts the cursor on a loaded data row and scrolls it into view. On a tree
   * level the branches above the row open first, so a row under a collapsed
   * parent is found too; on a grouped level the groups above the row open. In a cell grid the cursor lands on `colId`, else on
   * the column the cursor already has on this level, else on the first
   * column. Returns false, and leaves the cursor alone, when the level's
   * loaded rows do not include the row.
   */
  focusRow(rowKey: RowKey, options?: { readonly colId?: ColId }): boolean;

  /**
   * Reads a cell's activation as `column.renderCell` receives it in its
   * `activation` prop: the column's activation label and availability for
   * this row, and a `run` that activates the cell as a pointer click does.
   * `null` when the column has no activation or the level does not display
   * the row. Throws for a row of another level, as the other row reads do.
   */
  cellActivation(coord: Coord): CellRenderActivation | null;

  /**
   * Expansion of rows into child levels. `null` unless the level declares
   * `childLevels`.
   */
  readonly childLevels: GridLevelChildLevels | null;

  /** Same-level tree rows. `null` unless the level declares `tree`. */
  readonly tree: GridLevelTree | null;

  /**
   * Group rows. `null` unless the level's source can group
   * (`LevelQueryCapabilities.group`).
   */
  readonly groups: GridLevelGroups | null;

  /**
   * Writes one data cell, or one draft cell when the row is a draft. The
   * write shows at once and goes to the server in the order it was made;
   * `saved` or `failed` tells its outcome. Returns true: every draft takes
   * edits, and one whose insert is out takes the edit as a set queued
   * behind the insert. Made from a host listener while the runtime is busy,
   * the write waits its turn and returns true. Throws for a row the level
   * does not hold, a row with nowhere to write (a rollup, opening, closing,
   * subtotal or footer row), or a readonly source.
   */
  writeCell(coord: Coord, value: unknown): boolean;
  /**
   * Sets cells of rows the level shows, as one write: each a set, sent in
   * order after the writes before it. Throws for a readonly source.
   */
  applyChanges(changes: readonly CellChange[]): void;
  /**
   * Writes a block of text into the cells at the top-left of the selected
   * range, or at the active cell, in a cell grid. Each row of `block` is one
   * grid row, and each string is parsed with the column's `edit.parseText`.
   * Cells that cannot be edited are skipped, and when the selected range is
   * a whole multiple of the block, the block repeats to fill it. For
   * example, `level.pasteCells([["12", "4"]], "tabular")` writes 12 and 4
   * into the active cell and the cell to its right.
   *
   * `presentation` is the one the level is drawn in; the block's fields go
   * across the columns in the order it shows them, the order Tab walks. In
   * `"cards"` the title field comes first, so a block pasted on the title
   * goes on into the field drawn after it.
   */
  pasteCells(
    block: readonly (readonly string[])[],
    presentation: GridPresentation,
  ): void;
  /**
   * Adds a new row and saves it: a draft the host adds, saved at once, which
   * reaches the server in the order it was made. Resolves with the saved row
   * once its insert is answered, under its saved key. Rejects, sending
   * nothing, when a loaded row or a draft of the level holds the row's key,
   * and rejects when the server refuses the row.
   */
  createRow(node: TreeNode): Promise<SavedRow>;
  /**
   * Removes one current data row and preserves a valid cursor landing. The
   * row leaves at once; the promise settles once the remove is answered,
   * and rejects when the server refuses it.
   */
  removeRow(rowKey: RowKey): Promise<void>;

  readonly drafts: {
    /** Reads the current draft rows for this path. */
    get(): readonly PhantomRow[];
    /** Observes draft additions, edits, state changes, and removals. */
    subscribe(listener: () => void): () => void;
    /**
     * Adds an editing draft, in the data source's log from the call, blank
     * or not. A draft is a write, and no write waits for a read: it can be
     * added while the level loads, refreshes or failed to. Throws unless the
     * path is writable and its level sets `allowPhantoms`, the option that
     * displays drafts, and when `rowKey` is taken: a loaded row's key or
     * another draft's.
     */
    add(rowKey: RowKey, columns?: Readonly<Record<ColId, unknown>>): void;
    /**
     * Discards a draft, sending nothing. Throws when the level has no draft
     * with `rowKey`. A draft whose save may have reached the server shows,
     * if it was saved, at the next fetch like any server row.
     */
    remove(rowKey: RowKey): void;
    /**
     * Edits a draft, as typing into it does. A draft whose save is out takes
     * the edit as a set queued behind its insert. Returns true. Throws when
     * the level has no draft with `rowKey`.
     */
    setCell(rowKey: RowKey, colId: ColId, value: unknown): boolean;
    /**
     * Saves a non-blank draft with the values on screen. A draft whose save
     * is out isn't sent again: the call waits on the insert already out.
     * Resolves with the saved row once its insert is answered, or a fetch
     * shows its key; rejects when the insert is refused or in doubt ("may
     * have been saved"), and rejects at once for a blank draft.
     */
    commit(rowKey: RowKey): Promise<SavedRow>;
  };
};

/** Package-private construction ports. */
export type GridLevelRuntimePorts = Omit<
  GridLevelRuntime,
  "path" | "schema" | "data" | "drafts" | "childLevels" | "tree" | "groups"
> & {
  readonly drafts: GridLevelRuntime["drafts"];
  readonly childLevels: GridLevelChildLevels | null;
  readonly tree: GridLevelTree | null;
  readonly groups: GridLevelGroups | null;
};

const disposersByLevel = new WeakMap<GridLevelRuntime, () => void>();
const subscriptionTrackersByLevel = new WeakMap<
  GridLevelRuntime,
  (unsubscribe: () => void) => () => void
>();

export function disposeGridLevelRuntime(level: GridLevelRuntime): void {
  disposersByLevel.get(level)?.();
}

/** Package-private bridge for public facades tied to a level registration. */
export function trackGridLevelSubscription(
  level: GridLevelRuntime,
  unsubscribe: () => void,
): () => void {
  const track = subscriptionTrackersByLevel.get(level);
  if (!track) {
    unsubscribe();
    throw new Error("Grid level is no longer registered.");
  }
  return track(unsubscribe);
}

export function createGridLevelRuntime(args: {
  readonly path: GridPath;
  readonly schema: LevelSchema;
  readonly data: RuntimeLevelDataSource;
  readonly ports: GridLevelRuntimePorts;
  readonly assertLive: () => void;
  // The runtime's queue (`mailbox.ts`): an intent is one step of it, and a
  // listener hears of a step once it is done.
  readonly mailbox: Pick<Mailbox, "command" | "asyncCommand" | "effect">;
  readonly isLive: () => boolean;
  readonly onObserverError: (error: unknown) => void;
}): GridLevelRuntime {
  // Subscriptions belong to this registration, not merely to the path string.
  // A later registration of the same path must not inherit old listeners.
  const subscriptions = new Set<() => void>();

  function trackSubscription(unsubscribe: () => void): () => void {
    let active = true;
    const tracked = () => {
      if (!active) return;
      active = false;
      subscriptions.delete(tracked);
      try {
        unsubscribe();
      } catch (error) {
        args.onObserverError(error);
      }
    };
    subscriptions.add(tracked);
    return tracked;
  }

  function read<Args extends readonly unknown[], Result>(
    run: (...values: Args) => Result,
  ): (...values: Args) => Result {
    return (...values) => {
      args.assertLive();
      return run(...values);
    };
  }

  // An intent is one step of the runtime's queue (`mailbox.ts`): what it
  // raises, such as the publish of a write it makes, is handled after it.
  // Made while the runtime is busy (by a host listener), it waits its turn
  // and answers `whenWaiting`.
  function command<Args extends readonly unknown[]>(
    run: (...values: Args) => void,
  ): (...values: Args) => void;
  function command<Args extends readonly unknown[], Result>(
    run: (...values: Args) => Result,
    whenWaiting: Result,
  ): (...values: Args) => Result;
  function command<Args extends readonly unknown[], Result>(
    run: (...values: Args) => Result,
    whenWaiting?: Result,
  ): (...values: Args) => Result {
    return (...values) => {
      args.assertLive();
      return args.mailbox.command(() => run(...values), whenWaiting as Result);
    };
  }

  // A port that makes its own step, because it answers at the call what the
  // step will do (`focusRow`, `tree.addChild`).
  const stepsItself = read;

  function asyncCommand<Args extends readonly unknown[], Result>(
    run: (...values: Args) => Promise<Result>,
  ): (...values: Args) => Promise<Result> {
    return (...values) => {
      try {
        args.assertLive();
        return args.mailbox.asyncCommand(() => run(...values));
      } catch (error) {
        return Promise.reject(error);
      }
    };
  }

  // The one place a level subscription's delivery is decided: a listener
  // runs only while this registration is live, and a listener that throws is
  // reported without interrupting the change that notified it. The ports
  // hand on their stores' notifications as they are.
  function subscription<Args extends readonly unknown[]>(
    subscribe: (...values: [...Args, listener: () => void]) => () => void,
  ): (...values: [...Args, listener: () => void]) => () => void {
    return (...values) => {
      args.assertLive();
      const listener = values[values.length - 1] as () => void;
      const leading = values.slice(0, -1) as unknown as Args;
      let active = true;
      const unsubscribe = subscribe(...leading, () => {
        // A wake-up is an effect: it runs once the step is done. By then the
        // listener can have unsubscribed, or the registration ended.
        args.mailbox.effect(() => {
          if (!active || !args.isLive()) return;
          try {
            listener();
          } catch (error) {
            args.onObserverError(error);
          }
        });
      });
      return trackSubscription(() => {
        active = false;
        unsubscribe();
      });
    };
  }

  const drafts = args.ports.drafts;
  const childLevels = args.ports.childLevels;
  const tree = args.ports.tree;
  const groups = args.ports.groups;
  const level = Object.freeze({
    path: args.path,
    schema: args.schema,
    data: args.data,
    displayedRows: read(args.ports.displayedRows),
    displayedRowSequence: read(args.ports.displayedRowSequence),
    displayedRow: read(args.ports.displayedRow),
    dataRowTarget: read(args.ports.dataRowTarget),
    subscribeDisplayedRows: subscription(args.ports.subscribeDisplayedRows),
    subscribeDisplayedRowSequence: subscription(
      args.ports.subscribeDisplayedRowSequence,
    ),
    subscribeDisplayedRow: subscription(args.ports.subscribeDisplayedRow),
    activeRow: read(args.ports.activeRow),
    selectedRows: read(args.ports.selectedRows),
    selectedRowIds: read(args.ports.selectedRowIds),
    rowInteractionSnapshot: read(args.ports.rowInteractionSnapshot),
    subscribeActiveRow: subscription(args.ports.subscribeActiveRow),
    subscribeSelectedRows: subscription(args.ports.subscribeSelectedRows),
    subscribeSelectedRowIds: subscription(args.ports.subscribeSelectedRowIds),
    subscribeRowInteractionSnapshot: subscription(
      args.ports.subscribeRowInteractionSnapshot,
    ),
    selectRow: command(args.ports.selectRow),
    setRowSelection: command(args.ports.setRowSelection),
    toggleRowSelection: command(args.ports.toggleRowSelection),
    extendRowSelectionTo: command(args.ports.extendRowSelectionTo),
    clearRowSelection: command(args.ports.clearRowSelection),
    focusRow: stepsItself(args.ports.focusRow),
    cellActivation: read(args.ports.cellActivation),
    writeCell: command(args.ports.writeCell, true),
    applyChanges: command(args.ports.applyChanges),
    pasteCells: command(args.ports.pasteCells),
    createRow: asyncCommand(args.ports.createRow),
    removeRow: asyncCommand(args.ports.removeRow),
    drafts: Object.freeze({
      get: read(drafts.get),
      subscribe: subscription(drafts.subscribe),
      add: command(drafts.add),
      remove: command(drafts.remove),
      setCell: command(drafts.setCell, true),
      commit: asyncCommand(drafts.commit),
    }),
    childLevels: childLevels
      ? Object.freeze({
          isExpanded: read(childLevels.isExpanded),
          expand: command(childLevels.expand),
          collapse: command(childLevels.collapse),
          toggle: command(childLevels.toggle),
          expandAll: command(childLevels.expandAll),
          collapseAll: command(childLevels.collapseAll),
          shown: read(childLevels.shown),
          subscribeShown: subscription(childLevels.subscribeShown),
          subscribe: subscription(childLevels.subscribe),
        })
      : null,
    tree: tree
      ? Object.freeze({
          isExpanded: read(tree.isExpanded),
          expand: command(tree.expand),
          collapse: command(tree.collapse),
          toggle: command(tree.toggle),
          expandAll: command(tree.expandAll),
          collapseAll: command(tree.collapseAll),
          reveal: command(tree.reveal),
          parentOf: read(tree.parentOf),
          childrenOf: read(tree.childrenOf),
          addChild: stepsItself(tree.addChild),
          subscribe: subscription(tree.subscribe),
        })
      : null,
    groups: groups
      ? Object.freeze({
          isExpanded: read(groups.isExpanded),
          expand: command(groups.expand),
          collapse: command(groups.collapse),
          toggle: command(groups.toggle),
          expandAll: command(groups.expandAll),
          collapseAll: command(groups.collapseAll),
          reveal: command(groups.reveal),
          groupOf: read(groups.groupOf),
          rowsOf: read(groups.rowsOf),
          subscribe: subscription(groups.subscribe),
        })
      : null,
  });
  disposersByLevel.set(level, () => {
    // An ended registration takes no new subscriptions: the bridge rejects it.
    subscriptionTrackersByLevel.delete(level);
    for (const unsubscribe of Array.from(subscriptions)) unsubscribe();
  });
  subscriptionTrackersByLevel.set(level, trackSubscription);
  return level;
}
