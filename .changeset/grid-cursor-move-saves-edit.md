---
"@nuagrid/grid": minor
---

A cell cursor move off an open edit now saves it, whichever route moved the
cursor: a press, a key, a host `CursorManager` command, `level.focusRow`, a row
activation or `clearCellCursor`. The grid commits the value the editor last
reported through `setValue`, or cancels the edit when it reported none. Before,
the edit was saved only when the move took DOM focus and the editor's blur
committed it, so a move that kept focus, or a runtime with no React mounted,
left the editor open on one cell with the cursor on another. Under
`CELL_GRID_WITH_ROW_CLICK_ACTIVATION`, a host `handleRowPointer` call did that;
a host `handleCellPointer` double-click on another cell replaced the open edit
and lost its typed value.

Other behaviour changes:

- The save happens inside the cursor move, before the move clears a cell range
  and before focus moves.
- The select, lookup and foreign-key editors, when the user presses another cell
  with an option highlighted by typing or the arrow keys, now commit that option.
  Before, their blur cancelled the edit. A click outside the grid still cancels.
- A custom editor that commits on blur without reporting its value through
  `setValue` now loses the edit when the user presses another cell. Report the
  value with `setValue`, as the contract already asks for the grid's own closes.
- An edit opened inside a single-column cell range and closed by pressing another
  cell now fills the whole range, as committing it by Enter or a click outside
  the grid already did. A Shift-click away fills the range as it was before the
  click. Before, the press wrote one cell.
- `clearCellCursor` saves an open edit.
- Deleting a row cancels an edit open on it, or in a child level under it, before
  the cursor moves off the row. A host activation whose save filters out the
  activated row no longer throws: the cursor moves to a neighbouring row and no
  `rowActivated` fires.
