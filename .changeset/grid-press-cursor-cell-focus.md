---
"@nuagrid/grid": patch
---

A click on the cell that already holds the cursor now puts keyboard focus
back on the grid, as a click on any other cell does. Before, after focus had
moved out of the grid (into a search box, say), a click on the current cell
changed nothing, so the arrow keys kept going to the other control. An
editor open on the clicked cell keeps its focus. In a row list, a click on
the row that holds the row cursor focuses the grid the same way.

The same rule now holds for every cursor command, which changes focus in a
few other cases:

- `cursorManagerFor(runtime)` commands, `level.focusRow` and a keyboard move
  that loads more rows focus the grid even when the cursor is already on the
  target, as their documentation says a user move does.
- A keyboard move whose target is the cell it started from focuses the
  grid, for example when focus was on a control inside that cell.
- A click that reaches a cell without a mouse press placing the cursor first
  (Enter or Space on a control inside the cell, an assistive-technology
  click) places the cursor without taking focus. A row activation
  (`rowActivated`) never takes focus, so a handler that focuses a detail
  panel keeps it.
