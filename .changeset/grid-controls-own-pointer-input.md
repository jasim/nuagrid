---
"@nuagrid/grid": minor
---

A click on a row's selection checkbox only checks the row, under every
interaction preset. Before, under `CELL_GRID_WITH_ROW_CLICK_ACTIVATION`, the
click also reached the row: it moved the cell cursor and fired `rowActivated`,
and with an editor open it left the editor on one row and the cursor on another.

Controls inside a row or cell that handle their own pointer input — the
selection checkbox, the tree and expand chevrons, `CellFrame` actions and the
`"empty-selectable-cell"` row-header button — are now marked as such, and rows
and cells ignore their presses, clicks and double-clicks in one place. Before, each control stopped the events it knew the
row and cell listened to, and some were missed.

Other behaviour changes:

- A double-click on a tree or expand chevron no longer reaches the cell: it no
  longer starts an edit or runs the cell's or row's double-click action.
- A press on a `CellFrame` action no longer moves the cell cursor or takes DOM
  focus for the grid.
- A double-click on the `"empty-selectable-cell"` row-header button no longer
  reaches the row. Under a cell-grid configuration whose row activation starts
  on double-click, it used to move the cell cursor back onto the row and fire
  `rowActivated`.
- Clicks and presses on these controls now bubble to listeners outside the grid;
  only the grid's own rows and cells ignore them.
