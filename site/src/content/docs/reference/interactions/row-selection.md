---
title: "Row selection"
description:
  "Configure and observe path-local row-operation targets and selection chrome."
---

Row selection identifies rows for operations such as delete, export, bulk edit,
or a pinned side panel. It is separate from active-row context and rectangular
cell selection.

## Configuration and value

```ts
type SelectedRowsConfig =
  | { readonly kind: "none" }
  | {
      readonly kind: "enabled";
      readonly mode: "single" | "range" | "multi";
      readonly sync:
        | { readonly kind: "follows-active-row" }
        | { readonly kind: "independent" };
    };
```

Shift+Space toggles the active row in an independent selection. It has no
configuration of its own.

`follows-active-row` derives the effective selection from the active row. It is
a read-only projection. `independent` stores a path-local row selection that can
differ from the active row.

```ts
type RowSelection =
  | { readonly kind: "single"; readonly rowId: RowId }
  | {
      readonly kind: "range";
      readonly anchor: RowId;
      readonly head: RowId;
    }
  | { readonly kind: "set"; readonly rowIds: ReadonlySet<RowId> }
  | null;
```

Read and change row state through a `GridLevelRuntime`:

```ts
const level = runtime.root;
const rowId = makeRowId(level.path, "task-1");

level.activeRow();
level.selectedRows();
level.selectedRowIds();
level.rowInteractionSnapshot();

level.selectRow(rowId);
level.toggleRowSelection(rowId);
level.extendRowSelectionTo(rowId);
level.clearRowSelection();
```

Selection commands normalize row ids against the current displayed rows and the
configured selection mode. Non-selectable and stale rows are removed.

## Pointer gestures

In a row list (`mode: "row-list"`), every mouse press on a selectable row moves
the row cursor to that row. The modifier keys decide what else happens to an
independent selection:

| Gesture                 | Effect on the selection                                                                                                                                                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Click                   | None. The click only moves the row cursor.                                                                                                                                                                                                                                   |
| Shift-click             | Selects the range from the previous row cursor to the clicked row, when `activeRow.keyboard.shiftArrows` is `"extend-selected-rows"`.                                                                                                                                        |
| Cmd-click or Ctrl-click | Toggles the clicked row, the same way Shift+Space toggles the active row. A `"multi"` selection adds or removes the row and keeps the other selected rows. A `"single"` selection selects the row, or clears it when it is already selected. Adding Shift is still a toggle. |

When the configuration does not allow a gesture, the press only moves the row
cursor. For example, a selection that follows the active row has no stored
selection to toggle, and Shift-click does not extend when `shiftArrows` is
`"move-active-row"`. Because a toggle moves the row cursor, a following
Shift-click selects the range that starts at the toggled row.
`ROW_MULTISELECT_LIST` enables all three gestures.

In a cell grid, the same gestures apply to row-header cells. There, a plain
click replaces the selection with the clicked row.

The checkboxes of `rowSelectionColumn()` behave differently in a cell grid, so
that ticking several rows one after another keeps each of them selected:

- A press on a checkbox toggles that row only. It keeps the other selected rows,
  and it does not move the active cell or the row cursor.
- A Shift-press on a checkbox replaces the selection with the range from the row
  most recently ticked on that level to the pressed row. When no row has been
  ticked on the level, the range starts at the row cursor. A second Shift-press
  keeps the starting row of the range the first one made.

For example, under `CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`, ticking rows 2
and 5 selects both rows. A Shift-press on row 8 then selects rows 5 to 8, and
row 2 is no longer selected. This applies also when the selection column is the
level's row header: a press on the checkbox toggles the row, while the
row-header rule above applies to the other row-header cells.

A press on any other cell of a cell grid starts cell interaction. It clears the
stored row selection on every path of the grid, and then moves the active cell
to the pressed cell. For example, under
`CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`, a user who ticks three rows and then
clicks a data cell to edit it has no selected rows afterwards. Keyboard movement
between cells does not clear the selection.

## Subscriptions

Level subscriptions correspond to distinct read models:

```ts
level.subscribeActiveRow(() => {
  renderInspector(level.activeRow());
});

level.subscribeSelectedRows(() => {
  persistSelection(level.selectedRows());
});

level.subscribeSelectedRowIds(() => {
  updateCount(level.selectedRowIds().length);
});

level.subscribeRowInteractionSnapshot(() => {
  updateRowChrome(level.rowInteractionSnapshot());
});
```

`subscribeSelectedRows()` observes the configured selection value.
`subscribeSelectedRowIds()` also observes displayed-order changes that alter the
projected ids. `subscribeRowInteractionSnapshot()` is designed for row
decoration.

React components use the corresponding hooks:

```ts
useActiveRow(path);
useSelectedRows(path);
useSelectedRowIds(path);
useRowInteractionSnapshot(path);
```

## Row selection chrome

`rowSelectionColumn()` creates a normal `ColumnSchema` that reads path-local row
status and invokes the level selection commands.

```ts
import { rowSelectionColumn, text } from "@nuagrid/grid/column-preset";

const columns = [
  rowSelectionColumn(),
  text({ id: "title", name: "Title", edit: "default" }),
];
```

Set the level's `rowHeaderColumn` to `{ column: selectorColumnId }` when
row-header behavior should be attached to that column. Use
`"empty-selectable-cell"` for a separate row header or `"none"` when the level
has no row header.

## Cross-path operations

Stored selection remains path-local. Use
[`runtime.rowOperations`](/reference/grid-core/grid-runtime/#cross-path-row-operations)
when one command intentionally spans the expanded hierarchy.

## Related documentation

- [Active rows and row activation](/reference/interactions/active-row-and-activation/)
- [ColumnPreset](/reference/column-preset/#row-selection-column)
- [Grid DOM state contract](/reference/dom-and-styling-contract/)
