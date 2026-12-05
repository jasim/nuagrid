---
title: "Grid DOM state contract"
description:
  "Look up stable row, cell, and level attributes and visual precedence."
---

## Identity

`@nuagrid/grid/index.css` and public DOM state attributes. GridCore renders
grid mechanics and stable DOM state. Style rows, cells, nested levels, and
editing state with `data-grid-part`, `data-row-*`, and `data-cell-*` selectors,
and set colors, type, and density with the `--nua-*` theme tokens.

The stylesheet is plain CSS and needs no CSS framework. Every rule sits in the
`nuagrid` cascade layer, with `nuagrid.theme`, `nuagrid.parts`, and
`nuagrid.grid` inside it. An application's unlayered CSS therefore overrides
any grid rule, whatever the specificity of the selectors.

This page enumerates the stable DOM attributes application CSS may target. For
complete selectors and styling recipes, use the
[Styling guide](/guides/styling/).

## Styling Contract

### Row Attributes

```html
<div
  data-grid-part="row"
  data-row-kind="data"
  data-row-active="true"
  data-row-selected="true"
  data-row-interaction-status="cursor-selected"
  data-row-selectable="true"
  aria-selected="true"
/>
```

| Attribute                     | Meaning                                              |
| ----------------------------- | ---------------------------------------------------- |
| `data-grid-part="row"`        | Identifies a body row.                               |
| `data-row-kind`               | Row kind, such as `data` or `phantom`.               |
| `data-row-phantom-state`      | A draft row's state: `editing`, `saving`, `failed` or `maybeSaved`. |
| `data-row-active="true"`      | This row is the current row.                         |
| `data-row-selected="true"`    | This row is in the effective row selection.          |
| `data-row-interaction-status` | Combined row cursor and row selection status.        |
| `data-row-selectable`         | Whether row-operation selection can target this row. |
| `aria-selected="true"`        | Present when the row is selected.                    |

A data row also carries one `data-app-<key>` attribute for each fact that the
level's `rowAttributes` returns for it; see
[Style rows by their data](#style-rows-by-their-data).

Prefer `data-row-active` and `data-row-selected` for styling. Use
`data-row-interaction-status` only when one combined status value is genuinely
more convenient.

Rows of a [tree level](/guides/hierarchical-grids/#tree-data), and the group,
data and new-entry rows of a [grouped level](/guides/sorting-and-search/#row-grouping),
carry their position in the tree; a grouped level's group rows are the
parents of the rows they hold:

| Attribute                  | Meaning                                                                   |
| -------------------------- | ------------------------------------------------------------------------- |
| `data-tree-depth`          | Depth in the tree, with top-level rows at `0`.                            |
| `data-tree-context="true"` | The row is present only because a descendant matched the source's filter. |
| `aria-level`               | Depth plus one.                                                           |
| `aria-expanded`            | Whether the row is expanded; present only on rows with children.          |
| `aria-setsize`             | Number of siblings, including the row.                                    |
| `aria-posinset`            | One-based position among its siblings.                                    |

### Cell Attributes

```html
<div
  role="gridcell"
  data-grid-part="cell"
  data-cell-status="focus"
  data-col-id="name"
/>
```

| Attribute                         | Meaning                       |
| --------------------------------- | ----------------------------- |
| `data-grid-part="cell"`           | Identifies a body cell.       |
| `data-cell-status="focus"`        | The active cell.              |
| `data-cell-status="in-selection"` | A cell in the selected range. |
| `data-cell-status="editing"`      | A cell with an open editor.   |
| `data-col-id`                     | Column id.                    |

### Read-only cells

| Attribute              | Meaning                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------- |
| `aria-readonly="true"` | The cell can never be edited: its column has no `edit`, or its row is a footer, subtotal, rollup, opening, closing or group row. |

The attribute follows the schema, not the moment. While a level's source
cannot write, its editable cells still have no `aria-readonly`. Style
read-only cells with this attribute, for example
`[role="gridcell"][aria-readonly="true"]`.

### Cell write state

```html
<div
  role="gridcell"
  data-grid-part="cell"
  data-cell-write="rejected"
  aria-invalid="true"
  title="Not saved: Stock cannot be negative"
/>
```

| Attribute                    | Meaning                                                          |
| ---------------------------- | ---------------------------------------------------------------- |
| `data-cell-write="pending"`  | The cell's last write is still being saved.                      |
| `data-cell-write="rejected"` | The source refused the cell's last write.                        |
| `data-cell-write="unconfirmed"` | The grid couldn't confirm the cell's last write: its answer was lost, and the last fetch shows another value. |
| `aria-invalid="true"`        | Present on a rejected cell.                                      |
| `title`                      | On a rejected cell, `Not saved: <reason>`, shown as its tooltip. |

A data cell carries these attributes when its level's snapshot lists it in
[`cellWrites`](/reference/data-sources/contracts-and-state/#cell-write-state).
A cell without a write in progress or a marked write has no `data-cell-write`
attribute. The rejected state stays until the cell is edited again. The
unconfirmed state goes when a later fetch shows the user's value or the cell
is edited again. The in-memory source saves in the call that makes the write,
so its cells never carry these attributes.

The ColumnPreset stylesheet styles the pending and rejected states with two
CSS variables, and leaves the unconfirmed state unstyled:

| Variable                              | Default          | Effect                                                               |
| ------------------------------------- | ---------------- | -------------------------------------------------------------------- |
| `--nua-grid-cell-pending-opacity`     | `0.6`            | Opacity of a pending cell's `cell-content`.                          |
| `--nua-grid-cell-rejected-mark-color` | `--nua-negative` | Colour of the triangular mark in a rejected cell's top-right corner. |

```css
.inventoryGrid {
  --nua-grid-cell-pending-opacity: 0.4;
  --nua-grid-cell-rejected-mark-color: #b42318;
}
```

The rejected mark is a `background-image` on the cell, so an application rule
that sets the cell's `background` shorthand also removes the mark.

### Level Attributes

```html
<div
  data-grid-part="root"
  data-grid-path="projects"
  data-grid-depth="0"
  data-grid-interaction="cell-grid"
  data-active="true"
/>
```

| Attribute                       | Meaning                                                       |
| ------------------------------- | ------------------------------------------------------------- |
| `data-grid-part="root"`         | Identifies a grid level root.                                 |
| `data-grid-path`                | Stable logical path for this level.                           |
| `data-grid-depth`               | Nesting depth, with root at `0`.                              |
| `data-grid-interaction`         | The grid's interaction mode: `cell-grid` or `row-list`.       |
| `data-active`                   | Whether this level owns the active cursor.                    |
| `data-grid-status="refreshing"` | The level's source is reloading; set with `aria-busy="true"`. |

While a level refreshes, root or nested, its grid stays mounted and keeps
showing the rows it had. The default stylesheet dims that level's own rows
after a short delay so a fast refresh does not flash; nested levels inside it
are not dimmed unless they refresh too. If the refresh fails, the rows stay and
the level's `level-status` band shows the error with a Retry button. Retry
removes the band while the fetch runs, so it moves keyboard focus to that
level's grid; a nested level that has not loaded yet has no grid, and focus
moves to its parent row's level. A level that loaded with no rows keeps its
`level-empty` band through a refresh. A nested level shows only its status
band until its first load succeeds.

The level's container element carries the class that
`columnPreset.chrome({ levelClassName })` passes, and the level's
`--nua-grid-*` variables, such as `--nua-grid-background`,
`--nua-grid-row-background`, `--nua-grid-header-background`, and
`--nua-grid-template-columns`. The chrome sets them from the theme tokens; set
them on the level class to change one grid or one nested level.

### Style rows by their data

`LevelSchema.rowAttributes` receives each data row and returns facts about it.
The row element carries each fact as a `data-app-<key>` attribute:

```ts
rowAttributes: (row) => ({ status: String(row.columns.status) }),
```

```css
[data-grid-part="row"][data-app-status="overdue"] {
  color: var(--nua-negative);
}
```

Footer, subtotal, and draft rows are not passed, and a fact whose value is
`undefined` renders no attribute. A key uses lowercase letters, digits, and
hyphens; any other key throws while the row renders.

### Part Hooks

Inside cells and levels, `data-grid-part` names the parts application CSS can
target:

| Part                                                 | Element                                                                                               |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `expand-cell`                                        | A cell that holds a child-level expansion control.                                                    |
| `expand-chevron`                                     | The expand or collapse button of a row that can expand.                                               |
| `expand-placeholder`                                 | The chevron's space on a row that cannot expand, such as a footer, subtotal, opening, or closing row. |
| `expand-content`                                     | The cell content beside the chevron or placeholder.                                                   |
| `tree-cell`                                          | The tree column's frame, indented by the row's depth.                                                 |
| `tree-chevron`                                       | The expand or collapse button of a tree row with children.                                            |
| `tree-placeholder`                                   | The chevron's space on a tree row without children.                                                   |
| `tree-content`                                       | The cell content beside the chevron or placeholder.                                                   |
| `group-label`, `group-count`                         | A group row's `{Column name}: {label}` and its row count, in the level's first column's `tree-cell`.  |
| `header-menu-item`                                   | An item of the column preset's default header menu, such as "Group by Status".                        |
| `text-cell`                                          | The value of a ColumnPreset text cell.                                                                |
| `selection-summary`                                  | The row that shows a sum under each selected numeric column.                                          |
| `selection-summary-content`                          | One column's summary.                                                                                 |
| `selection-summary-label`, `selection-summary-value` | The summary's label (`Sum`) and its value.                                                            |
| `level-status`, `level-status-text`                  | A level's loading, load error, or refresh error band and its message.                                 |
| `level-empty`                                        | The empty state of a level with no rows.                                                              |

`expand-placeholder` keeps the chevron's width, so cell content lines up across
rows that can and cannot expand. `tree-placeholder` does the same in a tree
column. `tree-cell` also carries `data-tree-depth`, and on a row that can expand
`data-expandable="true"` and `data-expanded`. In a grouped level the grid draws
`tree-cell` in the level's first column (after a row-header column) itself:
around each group row's label, and around the content of every other row,
indented one step past its group. The group label's weight and the count's
spacing and opacity read `--nua-grid-group-label-weight`,
`--nua-grid-group-count-gap` and `--nua-grid-group-count-opacity`; the
label spills over the empty cells after it rather than being cut off. The
column preset shades group rows (`data-row-kind="group"`) with
`--nua-grid-group-row-background`.

## Precedence

When multiple rules can apply, order application CSS from broad to specific:

1. base row and phantom row
2. hover row
3. selected row
4. active row
5. active + selected row
6. hovered cell (cell grids)
7. cell range
8. active cell
9. editing cell

The default stylesheet, `@nuagrid/grid/index.css`, follows the same visual
order. Its rules sit in the `nuagrid` cascade layer, so unlayered application
selectors such as
`.projectGrid [data-grid-part="row"][data-row-active="true"]` override it
whatever their specificity.

## Related documentation

- [Styling](/guides/styling/)
- [Interaction configuration and presets](/reference/interactions/configuration-and-presets/)
- [Grid reference overview](/reference/)
