---
"@nuagrid/grid": minor
---

Row grouping. An in-memory level source made with `groupMode: "client"`
can group its rows by one or more columns (`initialGroupBy`, or
`level.data.query.group.set(["status", "owner"])`; `set([])` ungroups). The
grid shows each group as a collapsible group row above its rows, with the
group's label, its row count and the aggregates of columns that set
`aggregate` (`"sum"`, `"avg"`, `"min"`, `"max"`, `"count"` or a function).
Groups follow the grouped column's `compare` (or `group.compare`),
descending when the level's sort holds that column descending, with the
`(Blank)` group last; rows inside a group keep the sort. The source publishes
the grouped columns and the groups as `LevelSnapshot.grouping`
(`{ by, groups }`).

- `level.groups` expands, collapses and reveals group rows, and reads a
  row's group (`groupOf`) and a group's rows (`rowsOf`). Group rows start
  expanded; `LevelSchema.grouping.defaultExpanded` changes that.
  `expandAll` and `collapseAll` also apply to groups that appear later.
- A new runtime event, `groupExpansionChanged` (`{ path, rowId, expanded }`,
  `rowId` `null` for `expandAll` and `collapseAll`), reports each group
  expansion change, as `treeExpansionChanged` does for tree rows, including
  the groups the grid opens to keep the cursor's row displayed.
- `treeExpansionChanged` and `groupExpansionChanged` fire once the grid has
  finished applying the change (rows, cursor, displayed-row subscribers), in
  the order the changes were made. For the rows a tree level expands to
  reveal a new filter's matches, this moves `treeExpansionChanged` earlier
  within the snapshot's handling: it now fires before the child levels of
  newly loaded rows are registered, and before `levelStatusChanged`, as
  before.
- A grouped level renders as a `treegrid`. Space and Enter toggle a group
  row from any of its cells, the caret toggles it, and a row list's Right
  and Left follow the tree rules on group rows.
- An edit that moves a row into a collapsed group, or a new grouping, opens
  the groups the row entered and keeps the cursor on it; a group the row was
  already in stays as the user left it, so collapsing a group while an editor
  on one of its rows holds a changed value commits the edit and keeps the
  group collapsed, with the cursor on the group row. A cursor on a group row
  that a new grouping or an ungrouping removes moves to the first data row
  that group held.
- `ColumnSchema` gains `groupable`, `group` (`key`, `label`, `compare`) and
  `aggregate`. A group key must be a string, number, boolean or bigint; any
  other key throws. A `group.key` of the column's own orders its groups by
  `group.compare`, or by first appearance, never by the column's `compare`.
  Counts and aggregates cover a group's data rows. `isGroupable(column)` says
  whether a level may be grouped by a column, for custom header menus. Column presets set `groupable` by kind (numbers and
  identifiers are off), label groups as the cell writes the value, and group
  date and timestamp columns by day, or by `groupBy: "month" | "quarter" |
  "year"`, whose keys order in calendar order. A preset column given its
  own `group.key` keeps no preset label or order for it. The preset's
  header menu offers "Group by", "Stop grouping by"
  and "Ungroup all" on a level that can group; a custom menu gets
  `level.groupBy` and `commands.setGroupBy`.
- A new row kind, `"group"`, and a new `RowCapabilities.rowCursor`, which
  lets a row list's cursor visit group rows that cannot be selected. The
  row-cursor error message now reads "is not a displayed row that can hold
  the row cursor". A press on a group row in a row list puts the cursor on
  it without selecting it.
- `RowCapabilities.cellValues` (`"own"` or `"summary"`) marks the cells of
  group, subtotal and rollup rows as summaries: they run no column action, so
  a click or double-click on a group row's cell goes on to row activation, and
  the selection summary does not add them.

The in-memory source throws when `groupMode: "client"` is combined with
`paginationMode: "client"` or with a tree level, and for a `"min"` or
`"max"` aggregate on a column without `compare`. The grid runtime throws
when a tree level's source can group.
