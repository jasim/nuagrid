---
"@nuagrid/grid": minor
---

A row selection is now a set of row ids: `RowSelection` is
`ReadonlySet<RowId> | null`. The `single`, `range` and `set` kinds are gone.
Pass a `Set` to `setRowSelection`, for example
`level.setRowSelection(new Set([rowId]))`, and read `selectedRows()` with
`has` or `size`.

Shift gestures now extend from an anchor that is stored apart from the
selection:

- A range extended upward keeps its anchor, and Shift+Up selects more than two
  rows. Before, the grid rebuilt the range top to bottom, so the next Shift
  gesture grew from the wrong end.
- Shift-click, Shift-tick and Shift+arrow keep the rows selected before the
  gesture began. Ticking rows 3 and 7 and then Shift-ticking row 10 selects
  row 3 and rows 7 to 10; before, row 3 was dropped.
- Sorting no longer changes which rows are selected. Before, a range was read
  against the new order, so delete or export could act on rows the user never
  selected.
- In a row list, moving the row cursor without Shift moves the anchor to the
  cursor's row.
- In `"range"` mode a toggle selects only the toggled row; before, two toggles
  selected every row between them.
- In `"range"` mode the grid no longer fills gaps in a selection. Before, a
  host selection such as rows 1 and 5 was stored as rows 1 to 5; now it is
  stored as passed, and a sort or filter can split a Shift range into
  separate runs.
- Hiding the anchor row ends the Shift gesture, even if the row is shown again
  before the next one. A selected row that a filter hid stays unselected when
  the filter is cleared, including through a later Shift gesture.
- With `shiftArrows: "move-active-row"`, a Shift-click in a row list moves the
  anchor to the clicked row, the same as a plain click.
- `setRowSelection` copies the set it is given. Changing that set afterwards no
  longer changes the grid's selection.
