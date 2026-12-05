import type { DisplayedRows, LevelRow } from "../../types/level-row";
import type { RowId } from "../../types/identity";

// Build the lookup table that the keyboard handler, range bounds, and scroll
// routing need in O(1).
export function buildDisplayed(rows: readonly LevelRow[]): DisplayedRows {
  const rowIndexById = new Map<RowId, number>();
  for (let i = 0; i < rows.length; i++) rowIndexById.set(rows[i].id, i);
  return { rows, rowIndexById };
}

export const EMPTY_DISPLAYED: DisplayedRows = buildDisplayed([]);
