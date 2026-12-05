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
// The selected row ids. `null` means nothing is selected; an empty set is
// never stored.
type RowSelection = ReadonlySet<RowId> | null;
```

The selection holds row ids, never positions, so sorting does not change which
rows are selected. `selectedRowIds()` returns them in displayed order.

In `"multi"` mode any set of rows can be selected. In `"range"` mode a toggle
selects only the toggled row, or clears the selection when that row was
selected, and a Shift gesture selects only the rows in its range. Each gesture
therefore leaves one run of rows, but the grid does not keep it one: sorting
or filtering can split the run, and `setRowSelection` stores any set you pass.
In `"single"` mode at most one row is selected, and a Shift gesture selects
only the pressed row.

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
| Shift-click             | Selects the range from the anchor to the clicked row, when `activeRow.keyboard.shiftArrows` is `"extend-selected-rows"`. See [Shift gestures](#shift-gestures).                                                                                                              |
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
- A Shift-press on a checkbox selects the range from the anchor to the pressed
  row and keeps the rows that were selected before. It does not move the row
  cursor either. See [Shift gestures](#shift-gestures).

For example, under `CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`, ticking rows 2
and 5 selects both rows. A Shift-press on row 8 then selects rows 5 to 8, and
row 2 stays selected. This applies also when the selection column is the
level's row header: a press on the checkbox toggles the row, while the
row-header rule above applies to the other row-header cells.

A press on any other cell of a cell grid starts cell interaction. It clears the
stored row selection on every path of the grid, and then moves the active cell
to the pressed cell. For example, under
`CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`, a user who ticks three rows and then
clicks a data cell to edit it has no selected rows afterwards. Keyboard movement
between cells does not clear the selection.

## Shift gestures

Shift-click, a Shift-press on a checkbox, and Shift+arrow all extend from an
anchor row. The anchor is set by the last gesture that was not a Shift
gesture:

- a click on a row or row header, a tick, a Cmd-click or Ctrl-click, or
  Shift+Space sets the anchor to that row;
- in a row list, moving the row cursor without Shift sets the anchor to the
  cursor's new row.

Each Shift gesture selects the rows from the anchor to the pressed row, or to
the cursor for Shift+arrow, plus the rows that were selected when the anchor
was set. The anchor stays put, so a later Shift gesture in the other direction
shrinks the range instead of growing it from the far end. For example, with the
row cursor on row 10, Shift+Up three times selects rows 7 to 10, and Shift+Down
then selects rows 8 to 10.

Because the rows selected before the anchor are kept, ticks and ranges combine:
ticking rows 3 and 7 and then Shift-pressing row 10 selects row 3 and rows 7 to
10. A plain click on a row header replaces the selection first, so a Shift-click
after it selects only the range.

Clearing the selection, setting it with `setRowSelection`, or hiding the anchor
row ends the gesture. The next Shift gesture then starts its range at the row
cursor's previous row for Shift+arrow, or at the pressed row for a click.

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
