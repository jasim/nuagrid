---
title: "Hierarchical grids"
description:
  "Render nested levels with stable identity and local or lazy child data, and
  same-level rows as a tree."
---

Hierarchical grids use multiple levels. The root level renders first. Child
levels render under expanded parent rows.

```ts
const schema: GridSchema = {
  rootLevel: "projects",
  levels: {
    projects: {
      name: "projects",
      rowHeaderColumn: "none",
      childLevels: ["tasks"],
      columns: [text({ id: "name", name: "Project", edit: "default" })],
      options: {},
    },
    tasks: {
      name: "tasks",
      rowHeaderColumn: "none",
      childLevels: [],
      columns: [text({ id: "title", name: "Task", edit: "default" })],
      options: {},
    },
  },
};
```

In memory, nested rows live under `children`:

```ts
const tree: TreeNode[] = [
  {
    rowKey: "p1",
    levelName: "projects",
    columns: { name: "Launch" },
    children: {
      tasks: [
        {
          rowKey: "t1",
          levelName: "tasks",
          columns: { title: "Draft checklist" },
        },
      ],
    },
  },
];
```

Use hierarchy when the user needs to work with related rows in place. If the
screen is only showing totals, subtotals, or drill links, a readonly result
surface may be a better fit than an editable grid.

## Render a local tree

Use `inMemoryGridDataSource()` when the full tree is already available in
browser state:

```tsx
import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  withRowExpansionColumn,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "projects",
  levels: {
    projects: {
      name: "projects",
      rowHeaderColumn: "none",
      columns: [
        // The caret in this column opens and closes the project's tasks.
        withRowExpansionColumn(
          text({ id: "name", name: "Project", edit: "default" }),
        ),
      ],
      childLevels: ["tasks"],
      options: {},
    },
    tasks: {
      name: "tasks",
      rowHeaderColumn: "none",
      columns: [text({ id: "title", name: "Task", edit: "default" })],
      childLevels: [],
      options: {},
    },
  },
};

const tree: TreeNode[] = [
  {
    rowKey: "project-1",
    levelName: "projects",
    columns: { name: "Launch" },
    children: {
      tasks: [
        {
          rowKey: "task-1",
          levelName: "tasks",
          columns: { title: "Review plan" },
        },
      ],
    },
  },
];

const presetChrome = columnPreset.chrome();

export function ProjectGrid() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            projects: {
              sortMode: "client",
              filterMode: "none",
              paginationMode: "none",
            },
            tasks: {
              sortMode: "client",
              filterMode: "none",
              paginationMode: "none",
            },
          },
        }),
      }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
```

`GridLevel` renders the child levels of expanded rows itself, so the example
renders only the root level.

## Let the user expand a row

Declaring `childLevels` and nested `children` makes rows expandable, but it does
not give the user a control that expands them. How the user expands a row
depends on the interaction mode.

For records that have line items, such as orders, each row can expand into a
child level with its own columns. Keyboard navigation and editing work across
both levels. The demo uses an expansion column.

<!-- grid-demo: master-detail -->

In a cell grid (`mode: "cell-grid"`, the default), wrap one column of the parent
level with `withRowExpansionColumn()`. The wrapped column draws a caret on each
row that has child levels. Clicking the caret expands or collapses the row. When
a cell of that column is active, Space toggles the row, and Enter toggles it
when the cell cannot be edited; on an editable cell, Enter starts editing. The
column's own content, editor, and copy behavior are unchanged.

In a row list (`mode: "row-list"`), set `activeRow.keyboard.expansion` to
`"enabled"` in the interaction configuration. Right expands the active row, Left
collapses it, and Space toggles it. `ROW_PRIMARY_MASTER_DETAIL` enables this. A
row list needs no expansion column.

Code can expand a row in either mode with
`runtime.level(path).childLevels?.expand(rowId)`. `childLevels` also has
`collapse`, `toggle`, `isExpanded`, `expandAll`, and `collapseAll`; it is `null`
on a level without child levels.

Collapsing a row moves a cursor inside its child levels onto the row. When the
collapse removes the child level that has keyboard focus, focus moves to the
level that holds the cursor, or to the collapsed row's level when no level
holds it, so the arrow keys keep working. The same happens when a filter
removes the parent row. Likewise, when a level hides a row that has
keyboard focus on one of its controls (a tree collapse hides the row's
descendants, a filter takes it out), focus moves to that row's level. Focus
outside the grid stays where it is, so a collapse or filter run from a
toolbar button or a search box does not take focus.

To open every row when the grid loads, set `defaultExpanded: true` on the
parent level. Rows that load later, after a refetch or a page change, open as
well. Each expanded row registers its child levels, so a lazy child level sends
one fetch per parent row on each page.

A row shows an expand control only when its data source says that at least one
of its child levels can hold rows (`GridDataSource.canHaveChildRows`). The
in-memory source says so when the child level has children or footer rows for
the row, or is writable, so a read-only row without children shows no expand
control. The REST source cannot know before it fetches, so every row can
expand.

Path-like level ids such as `projects.tasks` can make a larger hierarchy easier
to read, but they are still grid level ids. They do not have to match route
paths, database names, or backend resource names.

## Loading children on demand

For remote data, a child request should include the parent path and row key. The
server can then load only the children for that parent. A child level can have
its own endpoint, which the grid calls when the user expands a row. The grid
shows the loading state and any errors inside that row.

<!-- grid-demo: lazy-children -->

## Tree data

Some rows refer to other rows of the same kind. For example, an account can have
a parent account through a `parent_id` column. A tree level shows such rows as
one list under one header. The hierarchy is shown in one column: each row is
indented by its depth, and a row with children has a chevron that expands or
collapses it. The other columns stay aligned across all depths.

<!-- grid-demo: tree-data -->

A tree level differs from `childLevels`. An expanded row with child levels opens
a nested grid of another level, with its own header and columns. A tree level
declares no `childLevels`, so a row's chevron has one meaning.

Declare `tree` on the level. `parentKeyField` names the field of
`TreeNode.columns` that holds the parent's row key; `null`, `undefined`, or `""`
marks a top-level row. The tree column is the column wrapped with
`withTreeColumn`, which draws the indentation and the chevron:

```tsx
import {
  inMemoryGridDataSource,
  withTreeColumn,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      rowHeaderColumn: "none",
      childLevels: [],
      tree: { parentKeyField: "parent_id" },
      columns: [
        withTreeColumn(text({ id: "name", name: "Account", edit: "default" })),
        text({ id: "description", name: "Description" }),
      ],
      options: {},
    },
  },
};

// A flat list: the grid builds the tree from parent_id.
const tree: TreeNode[] = accounts.map((account) => ({
  rowKey: String(account.id),
  levelName: "accounts",
  columns: account,
}));

const dataSource = inMemoryGridDataSource({
  schema,
  tree,
  levels: {
    accounts: {
      sortMode: "client",
      filterMode: "none",
      paginationMode: "none",
    },
  },
});
```

The source delivers a flat list that is already sorted and filtered. The grid
keeps the source order among siblings, so a sort orders the siblings at every
depth. Rows start expanded unless the level's `defaultExpanded` is `false`.

A row whose parent is not in the list, for example because it was filtered out,
is shown at the top level. A loop of parent keys is cut at its first row in
source order: that row is shown at the top level, and the loop is reported
through `onObserverError`.

`createGridRuntime()` checks the tree declaration. A host that builds level
schemas can call `validateLevelTree(levelName, level)` to report a missing
`parentKeyField` or a tree level with `childLevels` where the level is declared.

### Expand, collapse, and add children

`level.tree` expands and collapses rows and reads the structure. It is `null` on
a level without `tree`:

```ts
const accounts = runtime.root.tree!;
accounts.collapse(expensesId);
accounts.reveal(federalId); // expands every ancestor
accounts.expandAll();
accounts.parentOf(federalId);
accounts.childrenOf(expensesId);
```

`addChild(parentRowId, columns?)` adds a draft row under a data row, expands the
parent and its ancestors, and returns the draft's row id. The draft's parent-key
field holds the parent's row key, so committing the draft creates the row under
its parent. `columns` supplies other starting values. A child draft that nobody
typed into is removed when the cursor leaves it.

The row key is a string. When the parent-key field holds a typed key, such as an
integer id, set `tree.parentKeyValue` so a draft child stores the same value as
the rows the source delivers:

```ts
tree: {
  parentKeyField: "parent_id",
  parentKeyValue: (parent) => parent.columns.id,
},
```

`String()` of the returned value must equal the parent's row key; `addChild`
throws otherwise.

Collapsing a row moves the cursor out of the hidden rows, and hidden rows leave
the row selection. The `treeExpansionChanged` event reports every expansion
change, for a host that remembers expansion.

In a row list with `activeRow.keyboard.expansion: "enabled"`, Right expands a
row or moves to its first child, Left collapses a row or moves to its parent,
and Space toggles. In a cell grid, Space on the tree column toggles, and Enter
toggles when the tree cell is not editable.

### Filter a tree

A filtered tree stays connected, so a match deep in the tree is shown under its
ancestors. With `filterMode: "client"`, the in-memory source keeps each match's
ancestors and each match's descendants. Set `treeMatchContext: "ancestors"` in
the level's source options to keep only the ancestors.

A custom adapter lists the ancestors that do not match themselves in
`treeContextRowKeys` on its fetch answer, as a REST `fetchPage` response
does. `filterTreeSourceNodes()` takes a flat list, a row
predicate, and `{ parentKeyField, matchContext }`, and returns the kept `nodes`,
their `contextRowKeys`, and the `matchCount`. The grid marks context rows with
`row.tree.context` and `data-tree-context`, so they can be styled as context.
When the source's filter changes, the grid expands every context row of the new
result, so each match is visible even if its ancestor was collapsed. An edit,
a new sort, or a refetch under the same filter keeps the rows the user
collapsed, even when an edited row becomes a context row.

## Next steps

Continue with
[Schema, rows, paths, and identity](/reference/grid-core/schema-rows-and-identity/)
and
[Data-source contracts and state](/reference/data-sources/contracts-and-state/).
