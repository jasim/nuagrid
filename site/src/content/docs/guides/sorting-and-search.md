---
title: "Sorting and search"
description:
  "Sort and filter rows in the browser or on your server, filter a level from
  a search box, and group rows by a column."
---

The data source sorts and filters each level's rows. An in-memory level does
this in the browser, as its `sortMode` and `filterMode` options say. A REST
level sends the sort and filter in its query to your endpoint, and your server
does the work.

## Search and filter

A search box filters a level by setting the filter value of the level's query.
With `filterMode: "client"`, the in-memory source passes that value to the
level's `compileFilter` function, which returns a test for each row's columns.
When `compileFilter` returns `undefined`, every row shows.

<!-- grid-demo: search -->

The page sets the value with `runtime.root.data.query.filter.set(text)`, and the
same call works on any level runtime. On a tree level, a match can also keep its
parent rows visible. [Filter a tree](/guides/hierarchical-grids/#filter-a-tree)
describes that option.

When a filter or a refetch removes the row the cursor is on, the cursor moves
to the nearest row that is still shown: the next row in the old order, else
the one before it, in the same column. A cell range with an end on a removed
row is dropped. In a child level with no row left for it, the cursor moves
onto the parent row; it is cleared only when the top level has none. Keyboard
focus stays where it was.

A cell range keeps its two end cells when a sort, a filter or an edit moves
rows. The highlighted cells are always the rectangle between those two rows in
the order now shown, so rows that move between them join the range and rows
that move out leave it.

## Server-side sorting

With a REST data source, clicking a header changes the sort in the level's
query. The source then calls the level's `fetchPage` again with the new `sort`,
and the grid shows the rows in the order the server returns them.

<!-- grid-demo: server-sort -->

## Row grouping

A level whose source can group shows its rows under group rows, one per value
of a column. Each group row shows the column's name and the value, the number
of rows in the group, and a summary of every column that sets `aggregate`.
Groups can nest: grouping by Status and then Owner puts an Owner group inside
each Status group.

<!-- grid-demo: row-grouping -->

Turn grouping on in the in-memory source with `groupMode: "client"`, and
start grouped with `initialGroupBy`:

```ts
issues: {
  sortMode: "client",
  filterMode: "client",
  paginationMode: "none",
  groupMode: "client",
  initialGroupBy: ["status"],
},
```

The user groups from a column's header menu, which offers "Group by
{column}", "Stop grouping by {column}" and "Ungroup all". Code uses the same
query capability as sort and filter:

```ts
await runtime.root.data.query?.group?.set(["status", "owner"]);
await runtime.root.data.query?.group?.set(undefined); // or [] to ungroup
```

`set` rejects a column the level does not have, or one whose `groupable` is
false. Column presets turn `groupable` off for number, currency, percentage
and identifier columns; pass `groupable: true` to group by one. A date or
timestamp column groups by day; `date({ ..., groupBy: "month" })` groups by
month, and `"quarter"` and `"year"` work too. A column's `group.key`,
`group.label` and `group.compare` change what a group is, what its row says,
and where it goes.

The source decides the groups. It orders them by the grouped column's
`compare` (or `group.compare`), descending when the level's sort holds that
column descending, and
puts the `(Blank)` group, for empty values, last. Rows inside a group keep the
level's sort, so sorting by another column sorts every group. A filter hides
the groups it empties, and counts and aggregates cover the rows it keeps.

Group aggregates are never on by default, because summing a column such as a
unit price gives a wrong number. Set `aggregate` on the columns that should
have one: `"sum"`, `"avg"`, `"min"`, `"max"`, `"count"` (of non-empty
values), or a function of the group's values. The group row shows the result
with the column's own formatting.

Group rows start expanded. `LevelSchema.grouping.defaultExpanded: false`
starts them collapsed. The caret on a group row expands and collapses it, and
so do Space and Enter on any of its cells. In a row list with
`activeRow.keyboard.expansion: "enabled"`, Right expands a group or moves to
its first row, and Left collapses it or moves to the group row. Code uses
`level.groups`, which reads like `level.tree`: `expand`, `collapse`, `toggle`,
`expandAll`, `collapseAll`, `reveal`, `groupOf` and `rowsOf`. A group keeps
its expanded state through sorts, filters and refreshes. The
`groupExpansionChanged` event reports each change, as `treeExpansionChanged`
does for tree rows.

The cursor stays on displayed rows. Collapsing a group that holds the cursor
moves it to the group row. An edit that moves a row into a collapsed group
opens that group, and the cursor stays on the row. Changing the grouping keeps
the cursor on its row and opens the row's new groups. A group row can hold
the cursor and be part of a copied range, but it cannot be edited or
selected as a row, and a paste passes over it.

A new row the user is typing shows inside the group its grouped values name;
the blank new-entry row stays after all groups. The in-memory source cannot
group a level that pages in the browser (`paginationMode: "client"`) or a tree
level, and throws when asked to.

## Next steps

Continue with [Data sources](/guides/data-sources/).
