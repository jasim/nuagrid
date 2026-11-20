---
title: "GridLevelRuntime"
description:
  "Look up path-local displayed rows, interaction, child-level expansion, tree
  rows, writes, and drafts."
---

Resolve a level once, then use its path-bound reads, subscriptions, and
commands.

```ts
type GridLevelRuntime = {
  readonly path: GridPath;
  readonly schema: LevelSchema;
  readonly data: RuntimeLevelDataSource;

  displayedRows(): DisplayedRows;
  displayedRowSequence(): DisplayedRowSequence;
  displayedRow(rowId: RowId): LevelRow | undefined;
  dataRowTarget(rowId: RowId): RowOperationTarget<"data"> | undefined;
  subscribeDisplayedRows(listener: () => void): () => void;
  subscribeDisplayedRowSequence(listener: () => void): () => void;
  subscribeDisplayedRow(rowId: RowId, listener: () => void): () => void;

  activeRow(): RowCursor | null;
  selectedRows(): RowSelection;
  selectedRowIds(): readonly RowId[];
  rowInteractionSnapshot(): RowInteractionSnapshot;
  subscribeActiveRow(listener: () => void): () => void;
  subscribeSelectedRows(listener: () => void): () => void;
  subscribeSelectedRowIds(listener: () => void): () => void;
  subscribeRowInteractionSnapshot(listener: () => void): () => void;

  selectRow(rowId: RowId): void;
  setRowSelection(selection: RowSelection): void;
  toggleRowSelection(rowId: RowId): void;
  extendRowSelectionTo(rowId: RowId): void;
  clearRowSelection(): void;
  focusRow(rowKey: RowKey, options?: { readonly colId?: ColId }): boolean;

  readonly childLevels: GridLevelChildLevels | null;
  readonly tree: GridLevelTree | null;

  writeCell(coord: Coord, value: unknown): void;
  applyChanges(changes: readonly CellChange[]): void;
  pasteCells(block: readonly (readonly string[])[]): void;
  createRow(node: TreeNode, atIndex?: number): Promise<CreateNodeResult>;
  addSavedRow(node: TreeNode, atIndex?: number): boolean;
  removeRow(rowKey: RowKey): Promise<void>;

  readonly drafts: {
    get(): readonly PhantomRow[];
    subscribe(listener: () => void): () => void;
    add(rowKey: RowKey, columns?: Readonly<Record<ColId, unknown>>): void;
    remove(rowKey: RowKey): void;
    setCell(rowKey: RowKey, colId: ColId, value: unknown): void;
    commit(rowKey: RowKey, atIndex?: number): Promise<CreateNodeResult>;
  };
};
```

Dynamic reads, commands, and subscriptions are guarded by the level's
registration lifetime. Static fields remain readable after unregistration.

```ts
const level = runtime.root;
const rowId = makeRowId(level.path, "project-1");

level.writeCell({ rowId, colId: "status" }, "done");
level.applyChanges([
  { rowKey: "project-1", colId: "status", value: "done" },
  { rowKey: "project-1", colId: "owner", value: "user-7" },
]);

await level.createRow({
  rowKey: "project-2",
  levelName: "projects",
  columns: { name: "New project" },
});
await level.removeRow("project-2");
```

`focusRow(rowKey)` puts the cursor on a loaded data row and scrolls it into
view; on a tree level it opens the branches above the row first. It returns
`false`, and leaves the cursor alone, when the level's loaded rows do not
include the row.

`addSavedRow(node)` adds a row that was saved elsewhere, such as by a form, to
the loaded rows without saving it again. It returns `false` when the source
cannot add rows this way.

## Child levels

`level.childLevels` expands and collapses rows into the nested grids of their
[child levels](/guides/hierarchical-grids/). It is `null` on a level whose
schema declares no `childLevels`:

```ts
type GridLevelChildLevels = {
  isExpanded(rowId: RowId): boolean;
  expand(rowId: RowId): void;
  collapse(rowId: RowId): void;
  toggle(rowId: RowId): void;
  expandAll(): void;
  collapseAll(): void;
  subscribe(listener: () => void): () => void;
};
```

```ts
const orders = runtime.root;
orders.childLevels?.expand(makeRowId(orders.path, "order-42"));
```

- `expand()` registers the row's child levels, which starts their fetches, and
  then shows them. Expanding a row that is already expanded does nothing.
- `collapse()` hides the child levels but keeps them registered, so expanding
  the row again does not fetch them again. A row that leaves the loaded rows,
  for example on a page change, is collapsed and its child levels are
  released; they are fetched again if the row comes back.
- `expand()`, `collapse()`, and `toggle()` throw for a row that is not loaded
  on the level, or that cannot expand: a draft, footer, or subtotal row, or a
  row for which the data source reports that none of its child levels can hold
  rows (`GridDataSource.canHaveChildRows`).
- `isExpanded()` reads `false` for a row that cannot expand and for a row id
  that is not displayed.
- `expandAll()` and `collapseAll()` apply to every row, including rows that
  load later. `LevelSchema.defaultExpanded` sets the starting state.
- `subscribe()` observes expansion changes on this level only.

Same-level tree rows use `level.tree`.

## Pasting cells

`pasteCells(block)` writes a block of text into the level, the same way
Cmd/Ctrl+V does in a cell grid. Each inner array of `block` is one grid row:

```ts
const level = runtime.root;
level.pasteCells([["12", "4"]]); // the active cell and the cell to its right
level.pasteCells(parseClipboardTable(text)); // text copied from a spreadsheet
```

- The block starts at the top-left cell of the selected range, or at the active
  cell when no range is selected. Without an active cell on this level, nothing
  is written.
- Each string is converted by the column's `edit.parseText`; without it, the
  string is stored unchanged.
- Cells that cannot be edited are skipped without shifting the rest of the
  block.
- When the selected range is a whole multiple of the block in both directions,
  the block repeats to fill the range.
- Data-row values are sent as one `applyChanges()` batch. Draft-row values are
  written to the draft cells.

`pasteCells()` does nothing in a row list or on a level whose source is
read-only.

## Tree rows

`level.tree` is `null` unless the level declares
[`tree`](/reference/grid-core/schema-rows-and-identity/#tree-levels):

```ts
type GridLevelTree = {
  isExpanded(rowId: RowId): boolean;
  expand(rowId: RowId): void;
  collapse(rowId: RowId): void;
  toggle(rowId: RowId): void;
  expandAll(): void;
  collapseAll(): void;
  reveal(rowId: RowId): void;
  parentOf(rowId: RowId): RowId | null;
  childrenOf(rowId: RowId): readonly RowId[];
  addChild(
    parentRowId: RowId,
    columns?: Readonly<Record<ColId, unknown>>,
  ): RowId;
  subscribe(listener: () => void): () => void;
};
```

- `isExpanded()` reads `false` for a row without children, and `expand()` leaves
  such a row unchanged.
- `collapse()` hides a row's descendants and moves a cursor out of them. Hidden
  rows leave the row selection.
- `expandAll()` and `collapseAll()` also apply to rows that load later.
- `reveal()` expands every ancestor of a row so that the row is displayed.
- `parentOf()` returns `null` for a top-level row. `childrenOf()` returns
  children in display order, including hidden ones.
- `addChild()` adds a draft row under a data row, reveals it, and returns its
  row id. The draft's parent-key field holds the value from
  `tree.parentKeyValue`, or the parent's row key, unless `columns` supplies one.
  A child draft left blank is removed when the cursor leaves it.
- `subscribe()` observes expansion changes on this level. The runtime-wide
  `treeExpansionChanged` event reports the same changes with their path.

```ts
const accounts = runtime.root.tree;
if (accounts) {
  accounts.reveal(federalId);
  const draftId = accounts.addChild(taxesId, { name: "State" });
}
```

## Data access

`level.data` is the read and query facade for the level source. Runtime writes
remain on `GridLevelRuntime` so validation, reconciliation, and host events use
one boundary.

Use [Runtime data access](/reference/data-sources/runtime-data-access/) for
the facade and query APIs. Use
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
for the source-side write contract.

## Related documentation

- [Row selection](/reference/interactions/row-selection/)
- [Phantom rows and inserts](/guides/advanced-rows/phantom-rows-and-inserts/)
- [GridRuntime](/reference/grid-core/grid-runtime/)
