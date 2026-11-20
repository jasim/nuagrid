# @nuagrid/grid

`@nuagrid/grid` provides the grid runtime, React grid components,
column presets, and lookup cache primitives. GridCore renders plain DOM and
uses no UI library; the column presets build their menus, popovers, tooltips,
checkboxes, and comboboxes on `@base-ui/react`. Application routes and server
contracts remain in the host application.

## Styling

Import the stylesheet once, from the app's CSS or its entry module:

```css
@import "@nuagrid/grid/index.css";
```

The grid needs no CSS framework and no CSS reset. Its rules sit in a cascade
layer named `nuagrid`, so the app's own CSS overrides any of them whatever the
selector's specificity, as long as that CSS is not itself in a layer declared
after `nuagrid`. An app that uses Tailwind and wants its utility classes to
override the grid declares the layer order before importing Tailwind:

```css
@layer theme, base, nuagrid, components, utilities;
@import "tailwindcss";
@import "@nuagrid/grid/index.css";
```

Colors, type sizes, and density come from `--nua-*` custom properties. Set
them on `:root`, or on an element that contains a grid:

```css
:root {
  --nua-accent: #2563eb; /* focus, edit ring, active-row mark */
  --nua-surface: #ffffff;
  --nua-font-size: 14px;
  --nua-row-height: 36px;
}
```

The full list, with the default values, is at the top of
`@nuagrid/grid/index.css`. The colors follow the operating system's dark mode.
Set `data-theme="dark"` or `class="dark"` on an element to use the dark
colors inside it, and `data-theme="light"` or `class="light"` to use the light
ones.

To style one grid, or one nested level, pass a class through the column
preset's chrome and set the level's `--nua-grid-*` variables on it:

```tsx
import { columnPreset } from "@nuagrid/grid/column-preset";

const levelChrome = columnPreset.chrome({ levelClassName: "orders-grid" });
```

```css
.orders-grid {
  --nua-grid-header-background: #f8fafc;
}
```

## Runtime

`GridRuntime` contains grid-wide schema, interaction, events, registered
levels, and row operations. `GridLevelRuntime` binds rows, subscriptions,
interaction, expansion, writes, and drafts to one `GridPath`.

Every `TreeNode` carries a required `rowKey`. The grid uses that key across
sorting, filtering, insertion, and removal. `makeRowId` creates a tagged data
row identity from a level path and row key.

```ts
import {
  childPath,
  createGridRuntime,
  inMemoryGridDataSource,
  makeRowId,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";

const schema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [
        {
          id: "status",
          name: "Status",
          renderCell: ({ value }) => String(value ?? ""),
        },
      ],
      options: {},
      childLevels: ["lines"],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [
        {
          id: "quantity",
          name: "Quantity",
          renderCell: ({ value }) => String(value ?? ""),
        },
      ],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const tree = [
  {
    rowKey: "order-42",
    levelName: "orders",
    columns: { status: "open" },
    children: {
      lines: [
        {
          rowKey: "line-1",
          levelName: "lines",
          columns: { quantity: 1 },
        },
      ],
    },
  },
] satisfies TreeNode[];

const localLevel = {
  sortMode: "none",
  filterMode: "none",
  paginationMode: "none",
} as const;

const runtime = createGridRuntime({
  schema,
  dataSource: inMemoryGridDataSource({
    schema,
    tree,
    levels: { orders: localLevel, lines: localLevel },
  }),
});

const root = runtime.root;
const orderId = makeRowId(root.path, "order-42");
root.childLevels!.expand(orderId);

const lines = runtime.level(childPath(root.path, "order-42", "lines"));
const lineId = makeRowId(lines.path, "line-1");
lines.writeCell({ rowId: lineId, colId: "quantity" }, 2);
```

`runtime.registeredLevels()` returns every registered level, including retained
collapsed levels. `runtime.subscribeLevels()` reports changes to that set.

`level.childLevels` expands and collapses rows into their child levels; it is
`null` on a level without child levels. To open every row when the grid loads,
set `defaultExpanded: true` on the parent level. Rows that load later, after a
refetch or a page change, open as well, and `root.childLevels!.expandAll()` /
`collapseAll()` change the default at run time. Each expanded row registers its child levels, so a lazy child level sends
one fetch per parent row on each page.

A row expands only when its data source says one of its child levels can hold
rows (`GridDataSource.canHaveChildRows`). The in-memory source says so when the
child level has children or footer rows for the row, or is writable, so a
read-only row without children shows no expand control. The REST source cannot
know before it fetches, so every row can expand.

## Tree levels

A tree level shows rows of one level that refer to each other, such as
accounts with a `parent_id` column. All rows share one header and one set of
columns. The hierarchy is shown only in the tree column: each row is indented
by its depth, and a row with children has a chevron that expands or collapses
it. This is different from `childLevels`, where an expanded row opens a nested
grid of another level with its own header.

A level becomes a tree level when it declares `tree`. `parentKeyField` names
the field of `TreeNode.columns` that holds the parent's row key. A `null`,
`undefined`, or `""` value marks a top-level row. `withTreeColumn` makes a
column the tree column: it adds the indentation and the chevron.

```ts
import { withTreeColumn, type GridSchema } from "@nuagrid/grid";

const schema = {
  rootLevel: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      rowHeaderColumn: "none",
      columns: [
        withTreeColumn({
          id: "name",
          name: "Account",
          renderCell: ({ value }) => String(value ?? ""),
        }),
      ],
      options: {},
      childLevels: [],
      tree: { parentKeyField: "parent_id" },
    },
  },
} satisfies GridSchema;
```

The source still delivers a flat list, already sorted and filtered. The grid
builds the tree from that list, so a sort orders the siblings at every depth.
Rows start expanded unless the level's `defaultExpanded` is `false`. A row whose
parent is not in the list is shown at top level, and a parent loop is cut and
reported through `onObserverError`.

`level.tree` expands and collapses rows, reads parents and children, and adds
a draft child under a row with `addChild`. The draft's parent-key field is
filled in, so committing the draft creates the row under that parent.
Collapsing a row moves the cursor out of the hidden rows, and hidden rows
leave the row selection. The `treeExpansionChanged` event reports each
expansion change.

`addChild` fills the parent-key field with the parent's row key, which is a
string. When the field holds a typed key, such as a number, set
`tree.parentKeyValue` to read that value from the parent row:

```ts
tree: {
  parentKeyField: "parent_id",
  parentKeyValue: (parent) => parent.columns.id,
},
```

A tree level declares no `childLevels`. Call `validateLevelTree` to check a
level's tree declaration before you create a runtime.

In a row list with `activeRow.keyboard.expansion: "enabled"`, Right expands a
row or moves to its first child, Left collapses a row or moves to its parent,
and Space toggles. In a cell grid, Space on the tree column toggles.

A filtered tree must stay connected. The in-memory source keeps each match's
ancestors, and by default each match's descendants
(`treeMatchContext: "ancestors"` keeps only the ancestors). A custom source
lists ancestors that do not match themselves in
`LevelSnapshot.treeContextRowKeys`. Those rows are marked with
`data-tree-context` and `row.tree.context`, so they can be styled as context.

## State and events

The runtime exposes identity-stable snapshots with matching invalidation
subscriptions. `runtime.activeRow()` returns the current grid-wide active row.
`runtime.subscribeActiveRow()` observes row identity, disappearance, and
displayed-value changes.

`useGridActiveRow(runtime)` adapts that state for a component that owns the
provider. Provider descendants can call `useGridActiveRow()` without an
argument.

```tsx
import {
  GridLevel,
  GridRuntimeProvider,
  rootPath,
  useGridActiveRow,
  type GridRuntime,
} from "@nuagrid/grid";

function OrdersGrid({ runtime }: { runtime: GridRuntime }) {
  const activeRow = useGridActiveRow(runtime);

  return (
    <section>
      <GridRuntimeProvider runtime={runtime}>
        <GridLevel path={rootPath(runtime.schema.rootLevel)} />
      </GridRuntimeProvider>
      <output>{String(activeRow?.row.columns.status ?? "")}</output>
    </section>
  );
}
```

`RuntimeArgs.on` installs listeners before root-source acquisition.
`runtime.on(event, listener)` installs listeners during the runtime lifetime.
Events report discrete commands, outcomes, and defined transitions.
`rowActivated` reports every successful configured row activation. Stored cell
and row selection events remain separate from derived selection snapshots.

## Cursor and controller commands

`cursorManagerFor(runtime)` returns the runtime's cursor commands: move or
clear the cell and row cursors, and set or clear cell ranges and row
selections on any registered path. `controllerFor(runtime, path)` returns the
controller of one registered level: its focus, selection, and editing state,
and the commands that start and commit edits, dispatch keys and pointer
events, and reveal cells. Use them to drive the grid from a custom renderer,
a toolbar, or host code; they run the same commands as the grid's own
keyboard and pointer handling.

```ts
import { controllerFor, cursorManagerFor } from "@nuagrid/grid";

const cursors = cursorManagerFor(runtime);
cursors.moveCellCursorTo({
  path: lines.path,
  rowId: lineId,
  colId: "quantity",
});

const controller = controllerFor(runtime, lines.path);
controller.startEdit({ rowId: lineId, colId: "quantity" }, "enter");
controller.cancelEdit();

runtime.dispose();
```

Both are stable public API. Repeated calls return the same object. After
`runtime.dispose()`, every cursor command throws. A controller belongs to one
level registration: collapsing the parent row keeps it, but once the level
unregisters, its commands throw and its subscriptions stop. Call
`controllerFor` again after the path is registered anew.

To start a grid with draft rows already in place, create the draft channel
with `createPhantomChannel(initialDraftsByPath)` and pass it as
`RuntimeArgs.phantoms`.

## Entry points

| Import                        | Contents                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `@nuagrid/grid`               | GridCore: the runtime, React components, data sources, cursor and controller commands; imports the stylesheet  |
| `@nuagrid/grid/column-preset` | Typed column constructors, formatting, cells, editors, header chrome, column sizing, and the copy context menu |
| `@nuagrid/grid/lookup`        | Lookup value and search caches                                                                                 |
| `@nuagrid/grid/lookup/react`  | React hooks for the lookup caches                                                                              |
| `@nuagrid/grid/index.css`     | The compiled stylesheet                                                                                        |

The package imports no `@sapporta/*` package and nothing outside its own
directory. GridCore imports neither ColumnPreset, lookup, nor a UI library,
and the lookup caches do not import React. `src/package-boundaries.test.ts`
checks these rules on every test run.
