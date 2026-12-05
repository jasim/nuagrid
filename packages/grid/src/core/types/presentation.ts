import type { ColumnSchema, RowHeaderColumn } from "./schema";
import type { GridInteractionConfig } from "./interaction";

// Presentation is render state — the runtime never stores it. The render
// layer passes it at each call boundary that needs it, the way an event
// carries its modifier keys. This module owns the column order a
// presentation imposes, so render and navigation can never disagree.
export type GridPresentation = "tabular" | "cards";

// Schema producers stamp `meta.cardRole: "title"` on the column that renders
// as the card's heading.
export function cardRoleOf(column: ColumnSchema): string | undefined {
  if (typeof column.meta !== "object" || column.meta === null) return undefined;
  const value = (column.meta as Record<string, unknown>).cardRole;
  return typeof value === "string" ? value : undefined;
}

// Tabular renders schema order; cards hoist the title column first. The rows
// draw their fields in this order, and keyboard traversal, paste, copy and
// a cell range's columns all read it, so each walks what the user sees.
export function presentationColumnOrder(
  columns: readonly ColumnSchema[],
  presentation: GridPresentation,
): readonly ColumnSchema[] {
  if (presentation !== "cards") return columns;
  const titleIndex = columns.findIndex(
    (column) => cardRoleOf(column) === "title",
  );
  if (titleIndex <= 0) return columns;
  return [
    columns[titleIndex],
    ...columns.slice(0, titleIndex),
    ...columns.slice(titleIndex + 1),
  ];
}

// Whether each row of the level has a selector control (the structural
// gutter): a cell grid whose level declares `"empty-selectable-cell"`. The
// gutter keeps its meaning in every presentation, so this needs none, and
// `presentedRowHeaderColumn` keeps it. The controller's selector verbs accept
// input only where the control exists.
export function hasRowSelector(
  interactionMode: GridInteractionConfig["mode"],
  rowHeaderColumn: RowHeaderColumn,
): boolean {
  return (
    interactionMode === "cell-grid" &&
    rowHeaderColumn === "empty-selectable-cell"
  );
}

// The row header a level shows in a presentation. Only a cell grid has one,
// since row headers select rows from a cell grid. In cards a data-backed row
// header demotes to a plain field: its tinted cell would read as a
// full-width selected band. Render draws this header and pointer input reads
// it to tell a row-header press from a cell press.
export function presentedRowHeaderColumn(
  interactionMode: GridInteractionConfig["mode"],
  rowHeaderColumn: RowHeaderColumn,
  presentation: GridPresentation,
): RowHeaderColumn {
  if (hasRowSelector(interactionMode, rowHeaderColumn)) return rowHeaderColumn;
  if (interactionMode !== "cell-grid") return "none";
  if (presentation === "cards" && typeof rowHeaderColumn === "object") {
    return "none";
  }
  return rowHeaderColumn;
}
