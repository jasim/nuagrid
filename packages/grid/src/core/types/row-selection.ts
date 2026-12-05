import type { CellCursor, GridPath, RowId } from "./identity";
import type { DisplayedRows } from "./level-row";
import type {
  GridInteractionConfig,
  RowListInteractionConfig,
  RowSelectionMode,
  SelectedRowsConfig,
} from "./interaction";
import { displayedRowById } from "./level-row";

// Row interaction has two different values:
//
//   - `RowCursor`: the row that owns row-list keyboard navigation.
//   - `RowSelection`: the rows that an operation should apply to.
//
// A cursor answers "where will the next Arrow key start?". Selection answers
// "which rows are targets for delete/export/bulk action?". Keeping the two
// values separate is what lets a checkbox column toggle operation targets
// without stealing keyboard focus or changing routing.
//
// `RowSelection` is always interpreted for one GridPath at a time. Runtime
// reads such as `selectedRowsFor(path)` and `selectedRowIds(path)` project that
// path-local value through the path's displayed rows. There is intentionally no
// table-wide row selection value in this type; callers that want a page-level
// command target must aggregate across registered paths explicitly.
export type RowCursor = {
  readonly path: GridPath;
  readonly rowId: RowId;
};

export function rowCursorEqual(
  a: RowCursor | null,
  b: RowCursor | null,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.path === b.path && a.rowId === b.rowId;
}

// The rows that operations act on, as a set of row ids. `null` means nothing is
// selected; an empty set is never stored, so subscribers compare one empty
// value. The set holds ids, never display positions, so a sort cannot change
// which rows are selected. Readers project it through the displayed rows
// (`rowIdsInRowSelection`), which returns ids in displayed order.
export type RowSelection = ReadonlySet<RowId> | null;

// What the next Shift gesture in one level needs. There is one per level,
// kept next to the selection but never derived from it, and never used to
// derive it.
//
// A Shift gesture is open-ended: Shift+Up three times then Shift+Down once
// must replace the range each time, not add to it. So every Shift step is
// recomputed as
//
//   alreadySelectedRowIds ∪ rows between anchorRowId and the new head
//
// `alreadySelectedRowIds` is what was selected when the anchor was set (minus
// the anchor itself). It is what lets ticked rows survive a Shift gesture that
// later shrinks or reverses. Storing the previous head instead, and undoing
// the old range before applying the new one, drops a tick that sat inside the
// old range, and after a sort undoes rows the user never selected.
//
// The anchor is kept in the order the user set it. It is never swapped into
// top-to-bottom order: doing that was the bug where a range extended upward
// grew from the wrong end on the next Shift.
export type RowSelectionExtension = {
  readonly anchorRowId: RowId;
  readonly alreadySelectedRowIds: ReadonlySet<RowId>;
};

export type RowInteractionStatus =
  "idle" | "selected" | "cursor" | "cursor-selected";

export type RowInteractionSnapshot = {
  readonly activeRowId: RowId | null;
  // Selected row ids for this path only. This does not include rows covered by
  // a cell selection unless a command deliberately projects cells to row
  // operation targets outside this snapshot.
  readonly selectedRowIds: readonly RowId[];
  readonly statusByRowId: ReadonlyMap<RowId, RowInteractionStatus>;
};

export function makeRowCursor(path: GridPath, rowId: RowId): RowCursor {
  return { path, rowId };
}

export function makeRowSelection(rowIds: Iterable<RowId>): RowSelection {
  const rowIdsSet = new Set(rowIds);
  return rowIdsSet.size === 0 ? null : rowIdsSet;
}

export function activeRowFor(
  config: GridInteractionConfig,
  cellCursor: CellCursor | null,
  liveRowFocus: RowId | null,
  path: RowCursor["path"],
): RowCursor | null {
  if (config.mode === "cell-grid") {
    if (config.activeRow.kind === "none") return null;
    // Cell-grid active row is derived, not stored. A cell cursor may point at a
    // row in another path; the path-bound level read filters that after this
    // pure helper returns the canonical active-row value.
    return cellCursor
      ? { path: cellCursor.path, rowId: cellCursor.rowId }
      : null;
  }
  return liveRowFocus ? { path, rowId: liveRowFocus } : null;
}

// The mode of a stored row selection, or null when there is none: selection
// is disabled, or it follows the active row and is derived on read. Only a
// stored selection can be toggled, extended or written.
export function storedRowSelectionMode(
  selectedRows: SelectedRowsConfig,
): RowSelectionMode | null {
  return selectedRows.kind === "enabled" &&
    selectedRows.sync.kind === "independent"
    ? selectedRows.mode
    : null;
}

// Whether a Shift move of the row cursor (Shift+arrow, or Shift-click in a row
// list) extends the stored selection. Otherwise it is a plain cursor move.
export function shiftMoveExtendsRowSelection(
  config: RowListInteractionConfig,
): boolean {
  return (
    config.activeRow.keyboard.shiftArrows === "extend-selected-rows" &&
    storedRowSelectionMode(config.selectedRows) !== null
  );
}

export function selectedRowsFor(
  config: GridInteractionConfig,
  activeRow: RowCursor | null,
  storedSelection: RowSelection,
): RowSelection {
  if (config.selectedRows.kind === "none") return null;
  if (config.selectedRows.sync.kind === "follows-active-row") {
    // Derived selection intentionally ignores storedSelection. This is the
    // side-panel/master-detail case: moving the active row changes the
    // effective selected row, but no controller rowSelection write occurs.
    return activeRow ? new Set([activeRow.rowId]) : null;
  }
  return storedSelection;
}

export function rowIdsInRowSelection(
  selection: RowSelection,
  displayed: DisplayedRows,
): readonly RowId[] {
  if (!selection) return [];
  return displayed.rows
    .filter((row) => row.rowSelectable && selection.has(row.id))
    .map((row) => row.id);
}

// Whether `rowId` is a displayed row that can be selected: the rows a gesture
// may act on, anchor on, or leave selected.
export function isSelectableRow(
  displayed: DisplayedRows,
  rowId: RowId,
): boolean {
  return displayedRowById(displayed, rowId)?.rowSelectable === true;
}

export function rowInteractionStatusFor(
  rowId: RowId,
  snapshot: RowInteractionSnapshot,
): RowInteractionStatus {
  return snapshot.statusByRowId.get(rowId) ?? "idle";
}

export function normalizeRowSelection(
  selection: RowSelection,
  displayed: DisplayedRows,
  mode: RowSelectionMode,
): RowSelection {
  // The invariant for stored independent row selection: only rows that are
  // currently displayed and row-selectable may remain. DisplayedRows already
  // carries `rowSelectable`, so selection helpers do not re-derive capabilities
  // from row kind and cannot drift from the renderer's view of the row.
  //
  // Normalization only removes rows; it never adds any. "range" mode is a
  // rule about gestures (see `RowSelectionMode`), not a shape this value must
  // have: a sort or filter can leave gaps in a run, and they are never filled
  // with rows the user did not select.
  const valid = rowIdsInRowSelection(selection, displayed);
  const kept = mode === "single" ? valid.slice(0, 1) : valid;
  if (kept.length === 0) return null;
  // `kept` is a subset of `selection`, so equal sizes mean equal sets.
  if (selection && selection.size === kept.length) return selection;
  return new Set(kept);
}

// The rows a toggle or a new Shift anchor keeps from `selection`. Only "multi"
// mode keeps other rows; in "single" and "range" mode a gesture starts from
// nothing, so a toggle there selects one row and a Shift gesture selects one
// run of rows at the time it is made.
function rowsKeptByGesture(
  selection: RowSelection,
  mode: RowSelectionMode,
): Set<RowId> {
  return new Set(mode === "multi" && selection ? selection : []);
}

/**
 * The selection after toggling `rowId`. In "multi" mode the other selected
 * rows stay; in "single" and "range" mode the toggle selects only `rowId`, or
 * clears the selection when `rowId` was selected.
 */
export function toggledRowSelection(
  current: RowSelection,
  rowId: RowId,
  mode: RowSelectionMode,
): RowSelection {
  const next = rowsKeptByGesture(current, mode);
  if (current?.has(rowId)) next.delete(rowId);
  else next.add(rowId);
  return makeRowSelection(next);
}

/**
 * The only way to create an extension. `keptFrom` holds the rows the next
 * Shift gesture keeps: the selection the anchoring gesture (a click, a tick, a
 * plain cursor move) left behind, or, when rows were pruned, what is still
 * selected of the extension's earlier rows. The anchor is left out of
 * `alreadySelectedRowIds`: it always lies inside the range, so its state after
 * a Shift gesture comes from the range alone.
 *
 * Returns null when the anchor is not a displayed, selectable row. No Shift
 * gesture can extend from such a row, so there is no gesture to continue.
 */
export function startRowSelectionExtension(
  anchorRowId: RowId,
  keptFrom: RowSelection,
  mode: RowSelectionMode,
  displayed: DisplayedRows,
): RowSelectionExtension | null {
  if (!isSelectableRow(displayed, anchorRowId)) return null;
  const alreadySelectedRowIds = rowsKeptByGesture(keptFrom, mode);
  alreadySelectedRowIds.delete(anchorRowId);
  return { anchorRowId, alreadySelectedRowIds };
}

/**
 * The rows from `anchorRowId` to `headRowId`, both included, in the current
 * displayed order. Rows that cannot be selected are left for the write to
 * drop. It is computed on every gesture and never cached, because sorting,
 * filtering and expanding change which rows lie between the two ends.
 */
export function rowsBetweenInDisplayOrder(
  displayed: DisplayedRows,
  anchorRowId: RowId,
  headRowId: RowId,
): readonly RowId[] {
  const anchorIndex = displayed.rowIndexById.get(anchorRowId);
  const headIndex = displayed.rowIndexById.get(headRowId);
  if (anchorIndex == null || headIndex == null) return [];
  return displayed.rows
    .slice(
      Math.min(anchorIndex, headIndex),
      Math.max(anchorIndex, headIndex) + 1,
    )
    .map((row) => row.id);
}

/**
 * The selection a Shift gesture to `headRowId` produces. In "single" mode a
 * Shift gesture behaves like a plain click on the head.
 */
export function rowSelectionExtendedTo(
  extension: RowSelectionExtension,
  headRowId: RowId,
  displayed: DisplayedRows,
  mode: RowSelectionMode,
): RowSelection {
  if (mode === "single") return makeRowSelection([headRowId]);
  return makeRowSelection([
    ...extension.alreadySelectedRowIds,
    ...rowsBetweenInDisplayOrder(displayed, extension.anchorRowId, headRowId),
  ]);
}
