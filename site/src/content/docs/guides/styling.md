---
title: "Styling"
description:
  "Theme the grid with --nua-* tokens and style its rows, cells, levels, selection, and editing states."
---

This guide shows application styling recipes. The stable selector inventory
lives in the
[Grid DOM state contract](/reference/dom-and-styling-contract/).

Import the package stylesheet once, from the app's entry module or its main
CSS file:

```ts
import "@nuagrid/grid/index.css";
```

The stylesheet is plain CSS. The grid needs no CSS framework and no CSS reset,
and its components carry no utility classes, so an app that uses Tailwind does
not have to scan the package.

Then put the grid inside a container with stable dimensions:

```tsx
const presetChrome = columnPreset.chrome(); // module level

<div className="task-grid-shell">
  <GridRuntimeProvider runtime={runtime}>
    <GridLevel
      path={rootPath("tasks")}
      chrome={presetChrome}
      presentation="tabular"
    />
  </GridRuntimeProvider>
</div>;
```

The preset chrome supplies the header row, the column template, and the preset
styling. Without it, the level renders no header and no column layout.

```css
.task-grid-shell {
  block-size: min(42rem, 80vh);
  border: 1px solid var(--nua-border);
  min-inline-size: 0;
}
```

Stable dimensions matter because focus rings, editors, hover state, and loading
state should not resize the page around the user.

## The `nuagrid` cascade layer

Every rule in the stylesheet sits in a cascade layer named `nuagrid`. Inside
it, `nuagrid.theme` holds the token defaults, `nuagrid.parts` the popovers,
menus, and cell bodies, and `nuagrid.grid` the grid's layout and chrome.

Unlayered CSS always wins over layered CSS. An application's own CSS, which is
usually unlayered, therefore overrides any grid rule, whatever the specificity
of either selector. The recipes on this page rely on that.

CSS in another layer wins only when its layer is declared after `nuagrid`. An
app that uses Tailwind 4 and wants its utility classes to override the grid
declares the layer order before it imports Tailwind:

```css
@layer theme, base, nuagrid, components, utilities;
@import "tailwindcss";
@import "@nuagrid/grid/index.css";
```

This order also keeps Tailwind's reset, in the `base` layer, from overriding
the grid.

## Theme tokens

Colors, type sizes, density, and stacking come from `--nua-*` custom
properties. Each one has a default in `index.css`. Set them on `:root`, or on
any element that contains a grid:

```css
:root {
  --nua-accent: #2563eb; /* focus, edit ring, active-row mark */
  --nua-surface: #ffffff;
  --nua-font-size: 14px;
  --nua-row-height: 36px;
}
```

| Group   | Tokens                                                                                                                                                                                                                        |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Color   | `--nua-surface`, `--nua-fg`, `--nua-fg-muted`, `--nua-fg-subtle`, `--nua-border`, `--nua-border-strong`, `--nua-border-soft`, `--nua-row-hover`, `--nua-cell-hover`, `--nua-selection`, `--nua-accent`, `--nua-focus-ring`, `--nua-link`, `--nua-loading-bar`, `--nua-positive`, `--nua-negative`, `--nua-numeric-negative`, `--nua-tooltip-background`, `--nua-tooltip-color`, `--nua-checkbox-color`, `--nua-checkbox-check-color`, `--nua-shadow-elevated` |
| Type    | `--nua-font-mono`, `--nua-font-size`, `--nua-font-size-data`, `--nua-font-size-menu`, `--nua-font-size-meta`, `--nua-font-size-label`, `--nua-font-size-tiny`, `--nua-header-font-weight`, `--nua-header-letter-spacing`        |
| Density | `--nua-row-height`, `--nua-header-height`, `--nua-cell-padding`, `--nua-header-cell-padding`, `--nua-row-header-column-width`, `--nua-nested-row-header-column-width`, `--nua-nested-cell-min-height`, `--nua-nested-indent`, `--nua-nested-indent-deep`, `--nua-tree-indent` |
| Shape   | `--nua-radius-sm`, `--nua-radius-lg`, `--nua-radius-xl`                                                                                                                                                                       |
| Stacking | `--nua-z-row-indicator`, `--nua-z-cell-focus`, `--nua-z-frozen`, `--nua-z-editor`, `--nua-z-header`, `--nua-z-header-popover`, `--nua-z-popover`                                                                                              |

In a cell grid, `--nua-cell-hover` is drawn over the hovered cell's row color,
app tints and marks, so give it a translucent color such as
`rgb(0 0 0 / 0.04)`. An opaque color hides what is under it.

The grid sets no font family for its text, so its cells use the page's font.
Identifiers and figures that the column presets show in a monospace font use
`--nua-font-mono`.

### Dark mode

The color tokens have a light set and a dark set. By default the grid follows
the operating system: the dark set applies under
`prefers-color-scheme: dark`. An application with its own theme switch sets an
attribute or a class on `<html>`, or on any element that contains a grid:

| Marker                                 | Colors inside the element |
| -------------------------------------- | ------------------------- |
| `data-theme="dark"` or `class="dark"`   | The dark set              |
| `data-theme="light"` or `class="light"` | The light set             |

```ts
document.documentElement.dataset.theme = "dark";
```

An application that sets its own colors for dark mode overrides the color
tokens under the same markers:

```css
[data-theme="dark"] {
  --nua-accent: #60a5fa;
}
```

## Choose the states your Grid uses

Styling follows the interaction config. If the grid does not enable active rows,
row selection, or cell range selection, GridCore will not render those states.

```ts
createGridRuntime({
  schema,
  dataSource,
  interaction: CELL_GRID_WITH_ACTIVE_ROW,
});
```

Common choices:

| Goal                                        | Interaction shape                         |
| ------------------------------------------- | ----------------------------------------- |
| Spreadsheet focus and editing               | Active cell                               |
| Spreadsheet range selection                 | Active cell + cell selection              |
| Highlight the row under the active cell     | Active cell + active row                  |
| Bulk actions on checked rows                | Active cell or row cursor + row selection |
| Master-detail panel that follows navigation | Active row + selected rows that follow it |

See
[Interaction configuration and presets](/reference/interactions/configuration-and-presets/)
for the available interaction models and keyboard behavior.

## Put a class on the Grid

For a direct GridCore composition, put the class on a wrapper element:

```tsx
<div className="projectGrid">
  <GridRuntimeProvider runtime={runtime}>
    <GridLevel
      path={rootPath("projects")}
      chrome={presetChrome}
      presentation="tabular"
    />
  </GridRuntimeProvider>
</div>
```

With the column presets, `columnPreset.chrome({ levelClassName })` adds a class
to every level element the chrome renders, nested levels included. That
element is where the level's `--nua-grid-*` variables are set:

```ts
const presetChrome = columnPreset.chrome({ levelClassName: "projectGrid" });
```

```css
.projectGrid {
  --nua-grid-header-background: #f8fafc;
}
```

## Highlight the current row

GridCore marks the current row with `data-row-active="true"`:

```css
.projectGrid [data-grid-part="row"][data-row-active="true"] {
  background: #eef4ff;
}

.projectGrid [data-grid-part="row"][data-row-active="true"]::before {
  background: #2563eb;
  content: "";
  inset-block: 0;
  inset-inline-start: 0;
  pointer-events: none;
  position: absolute;
  width: 2px;
}
```

## Style selected rows

GridCore marks selected rows with `data-row-selected="true"`:

```css
.projectGrid [data-grid-part="row"][data-row-selected="true"] {
  background: #eef4ff;
}

.projectGrid
  [data-grid-part="row"][data-row-active="true"][data-row-selected="true"] {
  background: #dbeafe;
}
```

Use `aria-selected="true"` for accessibility-aware selectors when that is more
appropriate, but prefer `data-row-selected` for visual chrome.

## Style the active cell

GridCore marks the active cell with `data-cell-status="focus"`:

```css
.projectGrid [data-grid-part="cell"][data-cell-status="focus"] {
  background: white;
  box-shadow: inset 0 0 0 2px #2563eb;
  z-index: 3;
}
```

## Style cell range selection

Cells in the selected range are marked with `data-cell-status="in-selection"`:

```css
.projectGrid [data-grid-part="cell"][data-cell-status="in-selection"] {
  background: #eaf1ff;
}
```

When focus moves to another nested level, the inactive level root has
`data-active="false"`. Use that root state when inactive cell chrome should look
different:

```css
.projectGrid
  [data-grid-part="root"][data-active="false"]
  [data-grid-part="cell"][data-cell-status="focus"] {
  background: #f3f4f6;
  box-shadow: inset 0 0 0 1px #9ca3af;
}
```

## Style editing

When an editor is open, the cell is marked with `data-cell-status="editing"`:

```css
.projectGrid [data-grid-part="cell"][data-cell-status="editing"] {
  background: white;
  box-shadow: inset 0 0 0 2px #16a34a;
  z-index: 3;
}
```

Editing state should usually take precedence over range selection for the same
cell.

## Style hover and phantom rows

Hover is for discoverability. Keep it lower priority than active or selected row
states:

```css
.projectGrid
  [data-grid-part="row"]:not([data-row-selected="true"]):not(
    [data-row-active="true"]
  ):hover {
  background: #f7f7f7;
}
```

Phantom rows are rows created by insertion flows before they are saved:

```css
.projectGrid [data-grid-part="row"][data-row-kind="phantom"] {
  background: #fff7ed;
}
```

Do not recreate focus, selection, or active-row state in CSS classes managed
outside the runtime. The DOM data attributes already follow the configured
interaction preset.

## Tune the preset's spacing

The density tokens set the spacing of every grid on the page. Set them once on
`:root` or on any ancestor of the grid:

```css
:root {
  --nua-cell-padding: 0 14px;
  --nua-header-cell-padding: 0 14px;
  --nua-header-font-weight: 600;
  --nua-row-header-column-width: 48px;
  --nua-nested-row-header-column-width: 36px;
  --nua-nested-cell-min-height: 44px;
}
```

| Token                                  | Default  | Sets                                  |
| -------------------------------------- | -------- | ------------------------------------- |
| `--nua-row-height`                     | `32px`   | Row height on the root level          |
| `--nua-header-height`                  | `29px`   | Header height on the root level       |
| `--nua-cell-padding`                   | `0 10px` | Body cell padding                     |
| `--nua-header-cell-padding`            | `0 10px` | Header cell padding                   |
| `--nua-header-font-weight`             | `760`    | Header text weight                    |
| `--nua-header-letter-spacing`          | `0.06em` | Header letter spacing                 |
| `--nua-row-header-column-width`        | `40px`   | Row header column on the root level   |
| `--nua-nested-row-header-column-width` | `30px`   | Row header column on nested levels    |
| `--nua-nested-cell-min-height`         | `31px`   | Minimum cell height on nested levels  |
| `--nua-nested-indent`                  | `58px`   | Indent of the first nested level      |
| `--nua-nested-indent-deep`             | `46px`   | Indent of every level below that      |
| `--nua-tree-indent`                    | `18px`   | Indent of each depth in a tree column |

Font sizes come from the type tokens, such as `--nua-font-size` for cell text
and `--nua-font-size-label` for column headers. Column widths come from
`columnSizing.minWidths` on the chrome; see
[ColumnPreset](/reference/column-preset/#preset-chrome-and-column-sizing).

Each level element also carries `--nua-grid-*` variables, such as
`--nua-grid-background` and `--nua-grid-template-columns`. The chrome sets them
from the tokens. To change one grid or one level, set them on the class passed
through `levelClassName`.

The selection summary under a cell range shows sums in the column's own track.
At the default `numeric` track, `minmax(80px, 112px)`, a currency sum with five
or more digits before the decimal point, such as `12,345.67`, can be cut off
with an ellipsis. Raise the numeric floor on the chrome when the grid sums such
values:

```ts
const presetChrome = columnPreset.chrome({
  columnSizing: { minWidths: { numeric: 128 } },
});
```

A [tree column](/guides/hierarchical-grids/#tree-data) reads three more
values, which inherit from any ancestor of the grid: `--nua-grid-tree-gap`
(`2px`) between the chevron and the content, `--nua-grid-tree-chevron-size`
(`20px`) for the chevron and its placeholder, and
`--nua-grid-tree-context-color` for rows present only as the ancestor of a
filter match. The preset draws those rows in `var(--nua-fg-muted)`:

```css
.accountsGrid {
  --nua-tree-indent: 24px;
  --nua-grid-tree-context-color: var(--nua-fg-subtle);
}

.accountsGrid [data-grid-part="row"][data-tree-depth="0"] {
  font-weight: 600;
}
```

`withTreeColumn(column, { indentStep: "24px" })` sets the indent of one column.

## Next steps

Continue with the
[Grid DOM state contract](/reference/dom-and-styling-contract/).
