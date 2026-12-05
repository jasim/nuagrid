import type { GridRuntime } from "../runtime/runtime";
import type { CellCursor, ColId, Coord } from "../types/identity";
import type { CellSelectionState } from "../types/selection";
import { makeSelection, selectionContainsCoord } from "../types/selection";
import type { DisplayedRows } from "../types/level-row";
import type { ColumnSchema } from "../types/schema";
import { cellCursorFromEventTarget } from "../react/internal/dom-targets";
import { controllerFor, cursorManagerFor } from "../runtime/runtime-controls";
import { capabilitiesFor } from "../types/capabilities";
import { canHoldCellCursor } from "../types/level-row-traversal";
import {
  presentationColumnOrder,
  type GridPresentation,
} from "../types/presentation";

/**
 * The cells a copy takes: a cell selection in one level, read in the column
 * order of the presentation the level is drawn in (in `"cards"` the title
 * field comes first), so a range covers the fields drawn between its ends.
 */
export type GridCopyTarget = {
  path: CellCursor["path"];
  selection: CellSelectionState;
  presentation: GridPresentation;
};

type ValidCursorContext = {
  cursor: CellCursor;
  presentation: GridPresentation;
  coord: Coord;
  displayed: DisplayedRows;
  columns: readonly ColumnSchema[];
  colOrder: readonly ColId[];
};

/**
 * The cells a keyboard copy takes: the selected range when the active cell is
 * inside one, or the active cell alone. Null when no cell is active.
 * `presentation` is the one the level is drawn in, as passed to `GridLevel`.
 */
export function resolveGridCopyTargetFromActiveCell(
  runtime: GridRuntime,
  presentation: GridPresentation,
): GridCopyTarget | null {
  if (runtime.interaction.mode !== "cell-grid") return null;

  const cursor = cursorManagerFor(runtime).currentCellCursor();
  if (!cursor) return null;

  const context = validCursorContext(runtime, cursor, presentation);
  if (!context) return null;

  return (
    selectionTargetForCursor(runtime, context) ??
    singleCellTarget(cursor, presentation)
  );
}

/**
 * The cells a copy command opened on `eventTarget` takes, such as from a
 * context menu: the selected range when the target cell is inside it,
 * otherwise that cell alone, which becomes the active cell unless its row
 * cannot hold the cursor (a footer): then the cursor stays. A target outside
 * every cell falls back to the active cell. Null when the grid is not in
 * cell-grid mode or no cell applies. `presentation` is the one the level is
 * drawn in, as passed to `GridLevel`. Pass the result to
 * `serializeGridCopyTargetToCsv` when the command runs.
 */
export function prepareGridCopyTarget(
  runtime: GridRuntime,
  eventTarget: EventTarget | null,
  presentation: GridPresentation,
): GridCopyTarget | null {
  if (runtime.interaction.mode !== "cell-grid") return null;

  const cursor = cellCursorFromEventTarget(eventTarget);
  if (!cursor) return resolveGridCopyTargetFromActiveCell(runtime, presentation);

  const context = validCursorContext(runtime, cursor, presentation);
  if (!context) return null;

  const existingSelection = selectionTargetForCursor(runtime, context);
  if (existingSelection) return existingSelection;

  if (canHoldCellCursor(context.displayed, cursor.rowId, capabilitiesFor)) {
    cursorManagerFor(runtime).moveCellCursorTo(cursor);
  }
  return singleCellTarget(cursor, presentation);
}

function selectionTargetForCursor(
  runtime: GridRuntime,
  { cursor, presentation, coord, displayed, colOrder }: ValidCursorContext,
): GridCopyTarget | null {
  const selection = safeControllerSelection(runtime, cursor.path);
  if (!selection) return null;
  if (!selectionContainsCoord(selection, coord, displayed, colOrder)) {
    return null;
  }
  return { path: cursor.path, selection, presentation };
}

function singleCellTarget(
  cursor: CellCursor,
  presentation: GridPresentation,
): GridCopyTarget {
  return {
    path: cursor.path,
    selection: makeSelection({ rowId: cursor.rowId, colId: cursor.colId }),
    presentation,
  };
}

function validCursorContext(
  runtime: GridRuntime,
  cursor: CellCursor,
  presentation: GridPresentation,
): ValidCursorContext | null {
  const displayed = safeDisplayedRowsFor(runtime, cursor.path);
  const schemaColumns = safeColumnsFor(runtime, cursor.path);
  if (!displayed || !schemaColumns) return null;
  if (!displayed.rowIndexById.has(cursor.rowId)) return null;
  const columns = presentationColumnOrder(schemaColumns, presentation);
  if (!columns.some((column) => column.id === cursor.colId)) return null;

  return {
    cursor,
    presentation,
    coord: { rowId: cursor.rowId, colId: cursor.colId },
    displayed,
    columns,
    colOrder: columns.map((column) => column.id),
  };
}

function safeDisplayedRowsFor(
  runtime: GridRuntime,
  path: CellCursor["path"],
): DisplayedRows | null {
  try {
    return runtime.level(path).displayedRows();
  } catch {
    return null;
  }
}

function safeColumnsFor(
  runtime: GridRuntime,
  path: CellCursor["path"],
): readonly ColumnSchema[] | null {
  try {
    return runtime.level(path).schema.columns;
  } catch {
    return null;
  }
}

function safeControllerSelection(
  runtime: GridRuntime,
  path: CellCursor["path"],
): CellSelectionState | null {
  try {
    return controllerFor(runtime, path).getState().cellSelection;
  } catch {
    return null;
  }
}
