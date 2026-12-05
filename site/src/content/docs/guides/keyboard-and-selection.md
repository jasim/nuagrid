---
title: "Keyboard and selection"
description:
  "Choose cell-grid or row-list interactions and configure focus, ranges, and
  row selection."
---

Nuagrid treats keyboard behavior as runtime configuration. Choose the
interaction model that matches the surface before you customize individual
cells.

Common presets include:

| Preset                                      | Use it for                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| `CELL_EDITING_GRID`                         | Editable spreadsheet behavior with cell focus and range selection.         |
| `CELL_EDITING_NO_SELECTION_GRID`            | Editable cells without range selection.                                    |
| `CELL_GRID_WITH_ACTIVE_ROW`                 | Editable cells with active-row highlighting.                               |
| `CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`  | Editable cells with independent bulk row selection.                        |
| `CELL_PRIMARY_WITH_SIDE_PANEL_ROW`          | Editable cells with a detail panel following the cursor row.               |
| `CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW` | Editable cells with an independently pinned detail row.                    |
| `ROW_PRIMARY_MASTER_DETAIL`                 | Row-first master/detail lists.                                             |
| `ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION` | Row-first master/detail lists where Enter and double-click run one action. |
| `ROW_MULTISELECT_LIST`                      | Multi-select row lists.                                                    |

Add a selection column when row selection is part of the workflow:

```ts
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "@nuagrid/grid";
import { rowSelectionColumn, text } from "@nuagrid/grid/column-preset";

const schema = {
  rootLevel: "tasks",
  levels: {
    tasks: {
      name: "tasks",
      rowHeaderColumn: { column: "__row_selection" },
      childLevels: [],
      columns: [
        rowSelectionColumn(),
        text({ id: "title", name: "Title", edit: "default" }),
      ],
      options: {},
    },
  },
};

const runtime = createGridRuntime({
  schema,
  dataSource,
  interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
});
```

## Tab and Shift+Tab

In a cell grid, Tab moves the cursor to the next cell and Shift+Tab to the
previous one. With an editor open, Tab and Shift+Tab commit the edit and then
move, so focus stays in the grid. A custom editor can take these keys for
itself; see [Tab in an open editor](/guides/editing-and-saving/#tab-in-an-open-editor).

## Selection modes

The demo runs one schema and one set of rows under four interaction presets.
Each preset sets what a click, an arrow key, Shift and Enter do.

<!-- grid-demo: selection-modes -->

Let the preset own focus, active row, and selection rules. Custom cells should
use the runtime state instead of creating a second keyboard model in component
state.

A click on a cell, or on a row in a row list, puts keyboard focus on the
grid, as a click on any page control would. This holds for the cell or row
that already has the cursor too: after the user types in a search box, a
click on the current cell sends the arrow keys to the grid again. An editor
open on the clicked cell keeps its focus.

Cell selection and row selection are separate concepts. A cell range is a
rectangular selection inside one rendered level. Row selection identifies rows
for commands such as delete, export, bulk edit, or opening a side panel. Choose
the preset first, then add columns or toolbar actions that use the selected row
state.

## Row cursor and activation

In a list such as an inbox, the arrow keys move a cursor over whole rows, and
other parts of the page can read which row the cursor is on. Pressing Enter or
double-clicking a row fires a `rowActivated` event.

<!-- grid-demo: row-activation -->

Active-row state is separate from both selection types. It identifies one
current row for a preview or related-record surface. Read the grid-wide value
with `useGridActiveRow()` or `runtime.activeRow()`. Use a configured
`rowActivated` event for repeatable actions such as opening an edit route.

In a row list, `activeRow.keyboard.expansion: "enabled"` makes Space toggle the
active row's expansion, Right expand it, and Left collapse it.
`ROW_PRIMARY_MASTER_DETAIL` enables expansion and leaves Enter unassigned.
`ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION` also assigns Enter and double-click
to row activation. Shift+Space is reserved for row selection.

## Checkbox selection and bulk actions

Users can tick the checkboxes of several rows to act on them at once. Checkbox
selection is separate from the cell cursor, so buttons outside the grid can act
on all the ticked rows.

<!-- grid-demo: row-selection -->

`ROW_MULTISELECT_LIST` keeps an independent multi-row selection. Shift+Space
toggles the active row and Shift+Up or Shift+Down extends the selection. With
the mouse, a click moves the row cursor, Shift-click selects the range from the
row cursor to the clicked row, and Cmd-click or Ctrl-click adds or removes one
row. See
[Row selection](/reference/interactions/row-selection/#pointer-gestures)
for the rules in other configurations.

## Keys on tree rows

On a [tree level](/guides/hierarchical-grids/#tree-data) the same keys
follow the tree. Right expands a collapsed row or moves to its first child. Left
collapses an expanded row or moves to its parent. Space toggles, and a row
without children ignores Right and Space. In a cell grid, Space on the tree
column toggles the row, and Enter toggles it when the tree cell is not editable.

## Clearing cells

A plain Delete or Backspace clears the focused editable cell: it writes `null`,
and it does the same for the other selected cells of that column. Clearing is an
edit, so it applies only where an editor could open. A column can refuse it with
`disableBackspaceCellClear: true`. Set it on a required column, so a required
cell cannot be emptied with a keystroke while a nullable one can.

## Clipboard keys

Grid copy uses the active cell or cell range. It does not read row selection.
Keep row selection for row operations such as delete, export, bulk edit, or
side-panel workflows.

In a cell grid, the clipboard keys act while the grid has focus:

| Key             | Effect                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Cmd+C or Ctrl+C | Copies the selected range, or the active cell, as tab-separated text without headers.                                                   |
| Cmd+V or Ctrl+V | Pastes tab-separated text starting at the top-left of the selected range, or at the active cell, and skips cells that cannot be edited. |

While a cell editor is open, both keys copy and paste text inside the editor.
See
[Keyboard copy and paste](/guides/copying-grid-data/#keyboard-copy-and-paste)
for how pasted values are parsed and how a paste fills a larger selected range.

## Next steps

Continue with
[Interaction configuration and presets](/reference/interactions/configuration-and-presets/).
