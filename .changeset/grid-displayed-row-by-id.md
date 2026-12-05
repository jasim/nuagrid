---
"@nuagrid/grid": minor
---

`DisplayedRows.rowById` is removed (breaking). Look a displayed row up with
the new `displayedRowById(displayed, rowId)`, which returns the row or
`undefined`; `displayed.rowIndexById.has(rowId)` answers whether a row is
displayed. A cell write no longer copies an id-to-row map for the whole level.
