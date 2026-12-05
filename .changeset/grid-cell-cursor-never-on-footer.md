---
"@nuagrid/grid": minor
---

The cell cursor never lands on a footer row, whichever route asks for it.

- The cursor commands from `cursorManagerFor(runtime)` (`moveCellCursorTo`,
  `extendCellSelectionTo`, `setCellRange`) now throw when the cursor cell is in
  a footer row or in a row the level does not display, as the row-cursor
  commands already do for rows that cannot be selected. They used to put the
  cursor there.
- Copy from the context menu (`prepareGridCopyTarget`) on a footer cell copies
  that cell and leaves the cursor where it was. It used to move the cursor
  onto the footer.
