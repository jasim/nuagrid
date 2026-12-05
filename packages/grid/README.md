# Nuagrid

Nuagrid (`@nuagrid/grid`) is a data grid for React applications. It edits data
the way a spreadsheet does: the arrow keys move a cell cursor, typing starts an
edit, Enter and Tab commit it, and ranges of cells can be selected, copied, and
filled. It also shows hierarchical data: a row can open nested grids of related
rows, called child levels, and a level can show a tree of rows that refer to
each other.

Nuagrid does not assume any particular backend. The grid reads rows from a data
source. The package includes an in-memory source, for data the browser already
holds, and a REST source, which calls functions you write to fetch pages of rows
and to save edited cells. You can also write a source of your own.

The package is aimed at teams who build data-heavy business applications, such
as admin tools, back-office screens, and accounting or inventory software, and
who want keyboard editing that behaves like a spreadsheet without adopting a
particular server or framework.

The package has three layers:

- **GridCore**, in `@nuagrid/grid`, is the grid itself: the runtime that holds
  rows, cursors, selections, edits, and expansion, the data sources, and the
  React components that render a level as plain DOM.
- **Column presets**, in `@nuagrid/grid/column-preset`, are typed column
  constructors (`text`, `number`, `currency`, `percentage`, `date`,
  `timestamp`, `boolean`, `select`, `lookupValue`, `foreignKey`) with their
  formatting, cells, editors, header menus, column sizing, and a copy context
  menu.
- **Lookups**, in `@nuagrid/grid/lookup` and `@nuagrid/grid/lookup/react`, are
  caches for columns whose values refer to records elsewhere, such as a
  customer column that stores a customer id and shows the customer's name.

The full documentation is at [nuagrid.com](https://nuagrid.com).

## Installation

Nuagrid needs React 19 and Zustand 5, which the package lists as peer
dependencies:

```bash
pnpm add @nuagrid/grid react react-dom zustand
```

Import the stylesheet once, from the app's entry module or its main CSS file.
The JavaScript entry points do not import it for you:

```ts
import "@nuagrid/grid/index.css";
```

## Quick start

The example below renders an editable grid of orders from rows held in memory.
It works in a new Vite project created with `pnpm create vite my-app --template
react-ts`; replace `src/main.tsx` with this file.

```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  rootPath,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  columnPreset,
  deviceTimeZone,
  setDisplayTimeZone,
} from "@nuagrid/grid/column-preset";
import "@nuagrid/grid/index.css";

// Date and timestamp columns show times in this zone. Set it once, before the
// first grid renders; a date column throws if no zone is set.
setDisplayTimeZone(deviceTimeZone());

const schema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [
        columnPreset.text({ id: "customer", name: "Customer" }),
        columnPreset.number({ id: "quantity", name: "Quantity" }),
        columnPreset.date({ id: "ordered_on", name: "Ordered on" }),
        columnPreset.select({
          id: "status",
          name: "Status",
          options: ["Draft", "Paid", "Shipped"],
        }),
      ],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const orders: TreeNode[] = [
  {
    rowKey: "1",
    levelName: "orders",
    columns: {
      customer: "Ada Lovelace",
      quantity: 3,
      ordered_on: "2026-11-02",
      status: "Paid",
    },
  },
  {
    rowKey: "2",
    levelName: "orders",
    columns: {
      customer: "Grace Hopper",
      quantity: 1,
      ordered_on: "2026-11-05",
      status: "Draft",
    },
  },
];

const chrome = columnPreset.chrome();

function OrdersGrid() {
  // The hook creates the runtime after the component mounts and disposes of
  // it when the component unmounts, so it returns null on the first render.
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
        dataSource: inMemoryGridDataSource({
          schema,
          tree: orders,
          levels: {
            orders: {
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
        path={rootPath(schema.rootLevel)}
        chrome={chrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersGrid />
  </StrictMode>,
);
```

The schema describes the levels and their columns. Each row is a `TreeNode`
with a `rowKey` that stays the same while the row is sorted, filtered, or
edited. The runtime holds the grid's state, and `GridLevel` renders one level
of it, as a table (`presentation="tabular"`) or as a list of cards
(`"cards"`). `columnPreset.chrome()` adds the column headers, the column
widths, the loading and empty states, and a summary of the selected cells.

A larger version of this example, with a theme switch, is in
[`examples/plain-vite`](https://github.com/jasim/nuagrid/tree/main/examples/plain-vite).

## Data sources

`inMemoryGridDataSource` takes the whole tree of rows. It sorts, filters, and
paginates in the browser, according to each level's `sortMode`, `filterMode`,
and `paginationMode`, and it applies edits to its own copy of the rows.

`restGridDataSource` takes one endpoint factory per level. An endpoint fetches
a page of rows for a query, and saves changes through `commit`, which receives
the cell writes, new rows and deleted rows of one commit and returns one result
per change; `commitEach` builds it from one call per change. A level sends one
commit at a time, merges the changes made meanwhile into the next, and fetches
its rows again once every change is answered. The grid shows the value the user
typed while its write is out, and the server's value after.

A custom source implements `GridDataSource`. The level-source builders
`restLevelSource`, `inMemoryLevelSource`, and `inMemoryReadonlyLevelSource` are
exported, so a custom source can, for example, combine a REST root level with
in-memory child levels.

## Time zones

Date and timestamp columns format their values in one display time zone for
the whole page. Set it with `setDisplayTimeZone` before the first grid renders:
`setDisplayTimeZone(deviceTimeZone())` uses the browser's zone, and
`setDisplayTimeZone(parseTimeZone("America/New_York"))` uses a fixed one. All
three functions come from `@nuagrid/grid/column-preset`. A date or timestamp
cell throws if no zone has been set.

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
        <GridLevel
          path={rootPath(runtime.schema.rootLevel)}
          presentation="tabular"
        />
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
unregisters, or the runtime is disposed or faults, its commands throw and its
subscriptions stop, while its input ports (`handleKey`, `handleCellPointer`,
`handleRowPointer`, and the row selector's) return `false`: an element that
has not unmounted yet can still report an event, such as the rest of a press
that ended the level. Call `controllerFor` again after the path is registered
anew. A write that throws when an edit closes (`commitEdit`, the editor's
Enter, Tab or blur) or when the Delete key clears a cell, such as one the
source refuses, is reported through `onObserverError` and not thrown.

Stop rendering the grid before or as you dispose its runtime: reads on a
disposed runtime throw, and disposal does not re-render the grid. A runtime
that faults (for example, a source that answers an insert with an invalid row
key) throws its fault from the grid's next read, which it makes at once, in
render; wrap `GridRuntimeProvider` in an error boundary to take the grid off
the page without losing the rest of your tree.

To start a grid with draft rows already in place, pass them as
`RuntimeArgs.initialDrafts`, a `Map` from each level's `GridPath` to its draft
rows.

## Entry points

| Import                        | Contents                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `@nuagrid/grid`               | GridCore: the runtime, React components, data sources, cursor and controller commands                          |
| `@nuagrid/grid/column-preset` | Typed column constructors, formatting, cells, editors, header chrome, column sizing, and the copy context menu |
| `@nuagrid/grid/lookup`        | Lookup value and search caches                                                                                 |
| `@nuagrid/grid/lookup/react`  | React hooks for the lookup caches                                                                              |
| `@nuagrid/grid/index.css`     | The compiled stylesheet                                                                                        |

GridCore imports neither the column presets, the lookups, nor a UI library,
and the lookup caches do not import React. An app that writes its own columns
can therefore use GridCore alone. `src/package-boundaries.test.ts` checks these
rules on every test run.

## Licence

MIT
