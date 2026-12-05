---
"@nuagrid/grid": patch
---

Fixes to where the cursor and the cell range land around pending work.

A loaded-rows boundary load lands the cursor only once its own load has
answered ready, on the first stable ready state of the level after that.
Before, any ready snapshot published while it waited, such as the answer to a
host write or a filter, moved the cursor to the edge of the rows still shown.
The load's own rows, published ahead of its promise, no longer land it early
either.

A Shift+click on a column whose activation starts on a click extends the cell
range, as on any other column. Before, the click collapsed the range to the
clicked cell. The activation still runs.

When a removal starts, a cell range with an end on a row it removes is
dropped at once, and a cursor move off such a row drops the range with it, on
every source. Before, on a source that answers later, the range stayed on the
removed rows until the answer, so the selected cells and the cursor cell were
not a rectangle. If such a removal then fails, the range does not come back.

`clearCellCursor` now also drops the cell range of the level the cursor
leaves, as any other cursor move does. Before, the range stayed with no
cursor cell; this applies to the host's `cursorManagerFor(runtime)
.clearCellCursor()` and to a removal that leaves no row for the cursor.
