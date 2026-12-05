---
title: "Interaction configuration and presets"
description:
  "Choose cell-grid or row-list behavior and configure keyboard, cell, and row
  state."
---

Choose the interaction model before customizing individual cells. The normalized
configuration is immutable for the lifetime of the runtime.

## Interaction modes

`cell-grid` uses a cell cursor. Arrow keys move between cells, and Shift+Arrow
and Shift+click extend a rectangular cell range when `selectedCells` is
`"range"`. With `selectedCells: "none"`, Shift+Arrow only moves the cursor and
Shift+click on a data cell acts as a plain click. Editing is available in this
mode.

`row-list` uses a row cursor. Arrow keys move between selectable rows and may
extend row selection. It has no active cell or cell range.

```ts
type GridInteractionConfig =
  CellGridInteractionConfig | RowListInteractionConfig;

type CellGridInteractionConfig = {
  readonly mode: "cell-grid";
  readonly activeCell: {
    readonly kind: "enabled";
    readonly keyboard: ActiveCellKeyboardConfig;
  };
  readonly selectedCells:
    { readonly kind: "none" } | { readonly kind: "range" };
  readonly activeRow:
    | { readonly kind: "none" }
    | {
        readonly kind: "from-active-cell";
        readonly activation?: RowActivationConfig;
      };
  readonly selectedRows: SelectedRowsConfig;
};

type RowListInteractionConfig = {
  readonly mode: "row-list";
  readonly activeCell: { readonly kind: "none" };
  readonly selectedCells: { readonly kind: "none" };
  readonly activeRow: {
    readonly kind: "from-row-cursor";
    readonly keyboard: ActiveRowKeyboardConfig;
    readonly activation?: RowActivationConfig;
  };
  readonly selectedRows: SelectedRowsConfig;
};
```

The keyboard settings differ by mode. In a cell grid they belong to
`activeCell`; in a row list they belong to `activeRow`:

```ts
type ActiveCellKeyboardConfig = {
  readonly arrows: {
    readonly tabular: "grid" | "field-list";
    readonly cards: "grid" | "field-list";
  };
};

type ActiveRowKeyboardConfig = {
  readonly arrows: "move-active-row";
  readonly shiftArrows: "extend-selected-rows" | "move-active-row";
  // "enabled": Right expands, Left collapses, Space toggles expansion.
  readonly expansion: "enabled" | "none";
};
```

`activeCell.keyboard.arrows` has one entry for each `GridLevel` presentation.
`tabular` applies to a level rendered with `presentation="tabular"`, and `cards`
to a level rendered with `presentation="cards"`, where each row is a card that
lists its fields. `"grid"` moves the active cell up, down, left, and right
across rows and columns. `"field-list"` steps through the cells in order, the
way Tab does: Down and Right move to the next field, and Up and Left move to the
previous one. Every cell-grid preset uses
`{ tabular: "grid", cards: "field-list" }`.

A cell grid expands child levels through a column, not through the keyboard
configuration; see
[Row expansion column](/reference/grid-core/react-api/#row-expansion-column).

Pass the configuration during construction:

```ts
const runtime = createGridRuntime({
  schema,
  dataSource,
  interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
});
```

`runtime.interaction` contains the normalized immutable configuration.

## Presets

The exported presets are ordinary `GridInteractionConfig` values:

| Preset                                      | Mode      | Cell selection | Active row                                  | Selected rows      |
| ------------------------------------------- | --------- | -------------- | ------------------------------------------- | ------------------ |
| `CELL_EDITING_GRID`                         | cell-grid | range          | none                                        | none               |
| `CELL_EDITING_NO_SELECTION_GRID`            | cell-grid | none           | none                                        | none               |
| `CELL_GRID_WITH_ACTIVE_ROW`                 | cell-grid | range          | active cell                                 | none               |
| `CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION`  | cell-grid | range          | active cell                                 | independent multi  |
| `CELL_GRID_WITH_ROW_CLICK_ACTIVATION`       | cell-grid | range          | active cell; click activates                | independent multi  |
| `CELL_PRIMARY_WITH_SIDE_PANEL_ROW`          | cell-grid | range          | active cell                                 | follows active row |
| `CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW` | cell-grid | range          | active cell                                 | independent single |
| `ROW_PRIMARY_MASTER_DETAIL`                 | row-list  | none           | row cursor                                  | follows active row |
| `ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION` | row-list  | none           | row cursor; Enter and double-click activate | follows active row |
| `ROW_MULTISELECT_LIST`                      | row-list  | none           | row cursor                                  | independent multi  |

`CELL_GRID_WITH_ROW_CLICK_ACTIVATION` is
`CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION` with
`activeRow.activation: { startsOn: ["click"] }`. A plain click on a cell still
moves the active cell first, and then the runtime emits `rowActivated` for that
row, unless it is a group, subtotal or other structural row, which never
activates. Enter keeps starting the cell editor, so no keyboard gesture activates the
row. Use it when a click should also open something about the row, such as a
detail panel on a touch layout.

Use `satisfies GridInteractionConfig` for custom configurations:

```ts
const interaction = {
  mode: "row-list",
  activeCell: { kind: "none" },
  selectedCells: { kind: "none" },
  activeRow: {
    kind: "from-row-cursor",
    keyboard: {
      arrows: "move-active-row",
      shiftArrows: "extend-selected-rows",
      expansion: "enabled",
    },
  },
  selectedRows: {
    kind: "enabled",
    mode: "range",
    sync: { kind: "independent" },
  },
} satisfies GridInteractionConfig;

const editingInteraction = {
  mode: "cell-grid",
  activeCell: {
    kind: "enabled",
    keyboard: { arrows: { tabular: "grid", cards: "field-list" } },
  },
  selectedCells: { kind: "range" },
  activeRow: { kind: "from-active-cell" },
  selectedRows: { kind: "none" },
} satisfies GridInteractionConfig;
```

## Related documentation

- [Keyboard and selection](/guides/keyboard-and-selection/)
- [Active rows and row activation](/reference/interactions/active-row-and-activation/)
- [Row selection](/reference/interactions/row-selection/)
