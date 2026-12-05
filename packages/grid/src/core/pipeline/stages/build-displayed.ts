import type { DisplayedRows, LevelRow } from "../../types/level-row";
import type { RowId } from "../../types/identity";

// Build the lookup table that the keyboard handler, range bounds, and scroll
// routing need in O(1). Throws on a duplicate row id: the one check that the
// displayed rows (data rows, drafts, footers and group rows together) each
// have their own id. A derivation that reuses the previous table keeps the
// same ids, already checked.
export function buildDisplayed(rows: readonly LevelRow[]): DisplayedRows {
  const rowIndexById = new Map<RowId, number>();
  for (let i = 0; i < rows.length; i++) {
    const id = rows[i].id;
    if (rowIndexById.has(id)) {
      throw new Error(`Displayed rows: duplicate displayed RowId "${id}"`);
    }
    rowIndexById.set(id, i);
  }
  return { rows, rowIndexById };
}

export const EMPTY_DISPLAYED: DisplayedRows = buildDisplayed([]);
