---
title: "GridCore React APIs"
description: "Create, provide, render, and observe a GridRuntime from React."
---

React-owned grids create and dispose the runtime with `useGridRuntimeEffect()`.
The hook creates the runtime after commit, returns `null` until the current
dependencies have a committed runtime, and disposes the old runtime from effect
cleanup.

```tsx
// At module level, so GridLevel receives the same chrome on every render.
const presetChrome = columnPreset.chrome();

// In the component:
const runtime = useGridRuntimeEffect(
  () => createGridRuntime({ schema, dataSource }),
  [schema, dataSource],
);

if (!runtime) return null;

return (
  <GridRuntimeProvider runtime={runtime}>
    <GridCopyContextMenu presentation="tabular">
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridCopyContextMenu>
  </GridRuntimeProvider>
);
```

`GridCopyContextMenu`, from `@nuagrid/grid/column-preset`, adds the
right-click copy menu; see [Copying grid data](/guides/copying-grid-data/).

`GridLevel` takes three props:

```ts
function GridLevel(props: {
  path: GridPath;
  chrome?: GridLevelChrome;
  presentation: GridPresentation; // "tabular" | "cards"
}): ReactNode;
```

`presentation` is required. `"tabular"` renders the level as a table, and
`"cards"` renders each row as a card. `chrome` supplies the level's header,
status, empty state, selection summary, container class, and container style.
Without `chrome`, the level has no header row and no column template.
ColumnPreset columns get all of these from `columnPreset.chrome()`; see
[Preset chrome and column sizing](/reference/column-preset/#preset-chrome-and-column-sizing).

Avoid creating and disposing a runtime inside a memoized render path. React
development mode can replay effects while keeping render-created values, so the
grid runtime should be owned by `useGridRuntimeEffect`.

## React hooks

`GridRuntimeProvider` supplies the runtime to `GridLevel` and the public hooks.
Common hooks include:

```ts
useGridRuntime();
useGridActiveRow(runtime?);
useLevelSnapshot(path);
useDisplayedRowSequence(path);
useDisplayedRow(path, rowId);
useActiveCell();
useActiveCellForPath(path);
useCellSelection(path);
useActiveRow(path);
useSelectedRows(path);
useSelectedRowIds(path);
useRowInteractionSnapshot(path);
```

Use hooks in React components. Use `GridLevelRuntime` subscriptions in non-React
hosts and custom stores.

`useGridActiveRow()` reads the provider runtime. Passing a runtime argument
allows a component outside that provider to observe it. The hook returns
`GridActiveRow | null` and updates for both active identity and displayed-value
changes.

## Tree column

On a
[tree level](/reference/grid-core/schema-rows-and-identity/#tree-levels),
`withTreeColumn()` makes one column the tree column. The column indents each row
by its depth, shows a chevron on rows with children, and keeps a chevron-sized
slot on other rows, so content at the same depth lines up:

```ts
function withTreeColumn(
  column: ColumnSchema,
  options?: TreeColumnOptions,
): ColumnSchema;

type TreeColumnOptions = {
  activation?: CellActivation; // default treeExpansionActivation()
  indentStep?: string; // one level of indentation, such as "18px"
};
```

The wrapped column keeps its own `renderCell` and edit gestures. Its activation
is `treeExpansionActivation({ startsOn? })`, which toggles the row on Space and,
on a cell that cannot be edited, on Enter. A click on the chevron toggles the
row; a click elsewhere in the cell focuses, selects, or edits as usual.

`TreeCellFrame` is the frame `withTreeColumn` draws around the cell content. A
custom renderer can use it directly:

```tsx
renderCell: (props) => (
  <TreeCellFrame activation={props.activation} row={props.row} indentStep="20px">
    <AccountName value={props.value} />
  </TreeCellFrame>
),
```

A custom activation reads and toggles tree rows through `actions.treeExpansion`,
which offers `canToggle({ path, row })`, `isExpanded({ path, rowId })`, and
`toggle({ path, rowId })`. A row can toggle only in a tree level and only while
it has children.

## Row expansion column

On a level that declares `childLevels`, `withRowExpansionColumn()` lets the user
expand a row in a cell grid. The wrapped column draws a caret after the cell
content of each row that has child levels:

```ts
function withRowExpansionColumn(
  column: ColumnSchema,
  options?: RowExpansionColumnOptions,
): ColumnSchema;

type RowExpansionColumnOptions = {
  activation?: CellActivation; // default rowExpansionActivation()
};

function rowExpansionActivation(options?: {
  startsOn?: readonly CellActivationGesture[]; // default ["enter", "space"]
}): CellActivation;
```

```ts
columns: [
  withRowExpansionColumn(identifier({ id: "number", name: "Order" })),
  text({ id: "customer", name: "Customer" }),
],
```

Clicking the caret toggles the row. A click elsewhere in the cell focuses,
selects, or edits as usual. When a cell of the column is active, Space toggles
the row. Enter toggles the row when the cell cannot be edited, and starts the
editor when it can. A row that cannot expand, such as a footer, keeps the
caret's space but shows no caret.

The wrapped column keeps its own `renderCell` and edit gestures.
`ExpandableCellFrame` is the frame it draws around the cell content; a custom
renderer can use it directly with `activation`, `path`, and `rowId`. A custom
activation reads and toggles child-level expansion through
`actions.rowExpansion`, which offers `canToggle({ path, row })`,
`isExpanded({ path, rowId })`, and `toggle({ path, rowId })`.

The column is for cell grids. In a row list, set
`activeRow.keyboard.expansion: "enabled"` instead: Right expands the active row,
Left collapses it, and Space toggles it. `withTreeColumn()` is the equivalent
for a tree level, where the rows nest within one level instead of opening child
levels.

## Related documentation

- [GridRuntime](/reference/grid-core/grid-runtime/)
- [GridLevelRuntime](/reference/grid-core/level-runtime/)
- [Copying grid data](/guides/copying-grid-data/)
