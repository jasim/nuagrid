---
"@nuagrid/grid": patch
---

A change in a level now wakes only the cells it concerns. Before, every mounted
cell observed its level's controller, row order and source itself, so a cursor
move, a range change, a sort or any source notification, a cell write included,
woke every cell on screen. On a 10,000-row level showing 40 rows by 15 columns,
a focus move now wakes 39 subscribers instead of 1,059, a range change 62
instead of 2,113, and a cell write 2 instead of 1,052. What each cell shows is
unchanged. A source that rebuilds its `cellWrites` maps on every snapshot wakes
only the rows whose write states changed.

A cell write no longer recomputes `level.childLevels.shown()` or wakes its
`subscribeShown` listeners, and the virtualized grid no longer scans every row
of the level to place rows that kept their places. A row component keeps its
row subscription across renders instead of taking it again on each one.
Removing a row, `level.createRow`, `level.focusRow` and `level.tree.addChild`
find the row by its key without scanning the level's rows.

`level.displayedRows().rowIndexById` now keeps its identity whenever the
displayed rows keep their order, including when a level is derived in full
(a grouped level, a REST refresh, a write to a source that is not this
package's). Before, only a cell write patched in place kept it.
