---
"@nuagrid/grid": minor
---

`GridDataSource` has a new required method,
`canHaveChildRows(parentPath, node, childLevelName)` (breaking for custom data
sources). It says whether one child level of a row can hold rows, and a row
expands into its child levels only when its kind can expand and at least one
of those levels can. Answer from `node` and the source's configuration only;
the grid asks again when a snapshot of the level replaces the node. A custom
source that cannot tell should return true.

`inMemoryGridDataSource` answers true when the child level has children for
the row, has footer rows (the row's `childFooterRows` or the level's configured
`footerRows`), or is writable. `restGridDataSource` always answers true.

A row that cannot expand, such as a read-only row without children, shows no
expand control, cannot be expanded by the keyboard, and `expand`, `collapse`
and `toggle` on it throw. It reads as collapsed in `childLevels.isExpanded` and
in the cell action API's `rowExpansion.isExpanded`, even on a level that starts
expanded; both now give the same answer. `childLevels.isExpanded` also reads
false for a row id that is not displayed (filtered out, on another page, or not
yet loaded); before, it returned the stored expansion.

When a snapshot replaces a row's node and the source's answer changes, the
grid follows it: a row that can no longer expand releases its child levels and
moves a cursor out of them, and a row that can expand again registers them.
The row's expansion toggle is kept.

`LevelRow.hasChildren` is removed (breaking); it was false for every REST row.
`RowCapabilities.canExpand` is removed (breaking); `rowCanExpand(row)` is the
type guard for the kinds that can expand into child levels.

The report grid now opens rows through `LevelSchema.defaultExpanded` instead of
walking the dataset after the first render. Its rows without children lose the
expand control, and a level below a `defaultCollapsed` level now follows its
own default when it is opened; before, it stayed collapsed. A report row with
only `childFooterRows` now starts expanded, and a row whose `children` holds
only empty lists no longer expands.
