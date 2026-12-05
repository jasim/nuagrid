---
"@nuagrid/grid": patch
---

A cell grid with `selectedCells: "none"` (such as
`CELL_EDITING_NO_SELECTION_GRID`) now never stores a cell range:

- Shift+click on a data cell acts as a plain click: it moves the cell cursor
  and makes no cell range, as Shift+Arrow already did. Before, it made a range
  the preset does not allow. Shift+click on a row header, and Shift+click row
  ranges in row lists, are unchanged.
- `cursorManagerFor(runtime).extendCellSelectionTo` moves the cell cursor as
  `moveCellCursorTo` does instead of storing a cell range.
- `cursorManagerFor(runtime).setCellRange` throws, as the grid has no cell
  range to set.
