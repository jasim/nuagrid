// The cells a level's windows keep mounted wherever the view is scrolled,
// one rule for both axes: the row window keeps their rows, the column
// window their columns (the fixture's `pinnedRowsMounted`
// and `pinnedColumnsMounted` name the same participants).

import type { ControllerState } from "../../types/controller-state";
import type { Coord } from "../../types/identity";

/**
 * The cursor cell, the editing cell, and the selection's anchor and head.
 * The head is usually the cursor; it is listed for the case where it is not.
 */
export function pinnedCells(state: ControllerState): Coord[] {
  const out: Coord[] = [];
  if (state.liveCellFocus) out.push(state.liveCellFocus);
  if (state.editing) out.push(state.editing.coord);
  if (state.cellSelection) {
    out.push(state.cellSelection.anchor);
    out.push(state.cellSelection.head);
  }
  return out;
}
