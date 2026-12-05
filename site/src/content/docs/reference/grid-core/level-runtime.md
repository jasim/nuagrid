---
title: "GridLevelRuntime"
description:
  "Look up path-local displayed rows, interaction, child-level expansion, tree
  rows, group rows, writes, and drafts."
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
  cellActivation(coord: Coord): CellRenderActivation | null;

  readonly childLevels: GridLevelChildLevels | null;
  readonly tree: GridLevelTree | null;
  readonly groups: GridLevelGroups | null;

  writeCell(coord: Coord, value: unknown): boolean;
  applyChanges(changes: readonly CellChange[]): void;
  pasteCells(
    block: readonly (readonly string[])[],
    presentation: GridPresentation,
  ): void;
  createRow(node: TreeNode): Promise<SavedRow>;
  removeRow(rowKey: RowKey): Promise<void>;

  readonly drafts: {
    get(): readonly PhantomRow[];
    subscribe(listener: () => void): () => void;
    add(rowKey: RowKey, columns?: Readonly<Record<ColId, unknown>>): void;
    remove(rowKey: RowKey): void;
    setCell(rowKey: RowKey, colId: ColId, value: unknown): boolean;
    commit(rowKey: RowKey): Promise<SavedRow>;
  };
};

type SavedRow = { readonly node: TreeNode };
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
view; on a tree level it opens the branches above the row first, and on a
grouped level the groups above it. It returns
`false`, and leaves the cursor alone, when the level's loaded rows do not
include the row. It takes DOM focus for the grid, as a key press does.

`cellActivation(coord)` returns the `activation` that `column.renderCell`
receives for a cell: the label and availability of the column's `activation`
for that row, and a `run()` that activates the cell as a click does. It is
`null` when the column has no `activation`, when the cell is a summary
(`capabilitiesFor(kind).cellValues` is `"summary"`; see the
[row kinds table](/guides/advanced-rows/summary-rows-and-footers/#row-kinds)), or when the level does not display the row, and it throws for a
row of another level. A renderer of its own passes it
to `renderCell` as the grid does.

Every write is shown at once and goes to the server in the order it was made.
The commands return before the server answers; the runtime's `saved` and
`failed` events report the outcome (see
[Editing and saving](/guides/editing-and-saving/#telling-the-application)).

`writeCell(coord, value)` and `drafts.setCell(rowKey, colId, value)` return
`true` when the write is made. A [draft row](/guides/advanced-rows/phantom-rows-and-inserts/)
whose save is out takes the edit too: it is sent to the saved row after the
insert is answered. Misuse, such as a row the level does not hold, a summary
row or a readonly source, throws. An edit to a row the level no longer shows
is still sent.

`createRow(node)` adds a new row and saves it, in the order of the other
writes. It resolves with the saved row, under the key the server saved it
with, once its insert is answered. It rejects, sending nothing, when a loaded
row or a [draft](/guides/advanced-rows/phantom-rows-and-inserts/) of the level
holds the row's key, and rejects when the server refuses the row.

`removeRow(rowKey)` takes the row out of view at once and settles once the
remove is answered. It rejects when the server refuses the remove; the row
then shows again, marked in the snapshot's `rowWrites`. On a draft that was
never sent, it discards the draft.

`drafts.remove(rowKey)` discards a draft, sending nothing. It throws when the
level has no draft with `rowKey`.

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
  shown(): ReadonlyMap<RowId, readonly GridLevelRuntime[]>;
  subscribeShown(listener: () => void): () => void;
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
- `shown()` maps each displayed row that is expanded and has registered child
  levels to those levels, in schema order: the levels the grid mounts under
  the row. The map keeps its identity while its contents stay the same.
- `subscribeShown()` observes `shown()`, whatever changed it: an expand or a
  collapse, rows that came or left, or child levels that registered or were
  released. With `shown()` it is a store snapshot and its subscription.

Same-level tree rows use `level.tree`.

## Pasting cells

`pasteCells(block, presentation)` writes a block of text into the level, the
same way Cmd/Ctrl+V does in a cell grid. Each inner array of `block` is one
grid row. `presentation` is the one the level is drawn in (`"tabular"` or
`"cards"`, as passed to `GridLevel`):

```ts
const level = runtime.root;
level.pasteCells([["12", "4"]], "tabular"); // the active cell and the cell to its right
level.pasteCells(parseClipboardTable(text), presentation); // text copied from a spreadsheet
```

- The block starts at the top-left cell of the selected range, or at the active
  cell when no range is selected. Without an active cell on this level, nothing
  is written.
- The block's fields go across the columns in the order the presentation draws
  them, the order Tab walks. In `"cards"` the title field comes first, so a
  block pasted on the title goes on into the field drawn after it.
- Each string is converted by the column's `edit.parseText`; without it, the
  string is stored unchanged. A cell whose string `parseText` returns
  `{ ok: false }` is skipped.
- Cells that cannot be edited are skipped without shifting the rest of the
  block.
- When the selected range is a whole multiple of the block in both directions,
  the block repeats to fill the range.
- Data-row values are one write to the source, as `applyChanges()` makes, so a
  REST level sends them in one `commit`. Draft-row values are written to the
  draft cells.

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

## Group rows

`level.groups` is `null` unless the level's source can group (it has a
[`query.group`](/reference/data-sources/runtime-data-access/#grouping)
capability, as an in-memory source with `groupMode: "client"` does). It reads
the same way as `level.tree`, with group rows as the parents:

```ts
type GridLevelGroups = {
  isExpanded(rowId: RowId): boolean;
  expand(rowId: RowId): void;
  collapse(rowId: RowId): void;
  toggle(rowId: RowId): void;
  expandAll(): void;
  collapseAll(): void;
  reveal(rowId: RowId): void;
  groupOf(rowId: RowId): RowId | null;
  rowsOf(groupRowId: RowId): readonly RowId[];
  subscribe(listener: () => void): () => void;
};
```

- While the level is not grouped, every read is empty and every command does
  nothing.
- Group rows start expanded; `LevelSchema.grouping.defaultExpanded: false`
  starts them collapsed. `expandAll()` and `collapseAll()` also apply to
  groups that appear later.
- `isExpanded()` reads `false` for a row that is not a group row, and
  `expand()`, `collapse()` and `toggle()` leave such a row unchanged.
- `collapse()` hides a group's rows and moves a cursor in them to the group
  row. Hidden rows leave the row selection.
- `reveal()` expands the groups above a row so that the row is displayed.
- `groupOf()` returns the innermost group row above a row (for a group row,
  the group it sits in), or `null`. `rowsOf()` returns the data rows inside a
  group, nested groups included, in display order, hidden ones included.
- `subscribe()` observes group expansion changes on this level. The
  runtime-wide `groupExpansionChanged` event reports the same changes with
  their path, including the groups the grid opens so that the cursor's row
  stays displayed, such as after an edit moves it into a collapsed group.

A group row's id is made from the level path and the chain of group keys
from the top group down, so the same group keeps its id, and its expanded
state, across refreshes, sorts, filters and edits:

```ts
const groups = runtime.root.groups;
const activeRowId = runtime.root.activeRow()?.rowId;
if (groups && activeRowId) {
  const group = groups.groupOf(activeRowId);
  if (group) groups.collapse(group);
}
```

## Data access

`level.data` is the read and query facade for the level source. Runtime writes
remain on `GridLevelRuntime` so validation, cursor handling, and host events use
one boundary.

Use [Runtime data access](/reference/data-sources/runtime-data-access/) for
the facade and query APIs. Use
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
for the source-side write contract.

## Related documentation

- [Row selection](/reference/interactions/row-selection/)
- [Phantom rows and inserts](/guides/advanced-rows/phantom-rows-and-inserts/)
- [GridRuntime](/reference/grid-core/grid-runtime/)
