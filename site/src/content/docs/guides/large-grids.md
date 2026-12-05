---
title: "Large grids and frozen columns"
description:
  "The grid virtualizes by default, so a grid with 100,000 rows or 1,000
  columns mounts only what is near the viewport. Turn it off for
  find-in-page or printing, and freeze columns at the start of a level."
---

A tabular grid renders only the rows and columns near the viewport. A flat
grid of 100,000 rows opens in under half a second and scrolls at the
display's frame rate, and a grid of 1,000 columns by 10,000 rows scrolls the
same way on both axes. This is the default: a grid virtualizes without any
option.

The rest of the rows and columns are not in the page, so the browser's
find-in-page and printing see only the drawn part. When an app needs those,
it can turn virtualization off and render every row and column; see
[Turn it off](#turn-it-off).

## The default

Without a `virtualization` option, the root `GridLevel` virtualizes every
level of the grid, nested levels included. Its rows follow the nearest
ancestor that scrolls vertically within a bounded height, else the page,
and its columns the nearest ancestor that scrolls sideways (see
[Choose the scroll element](#choose-the-scroll-element)). A box with a
bounded height:

```tsx
const presetChrome = columnPreset.chrome(); // module level

function OrdersGrid({ runtime }: { runtime: GridRuntime }) {
  return (
    <div className="orders-scroller">
      <GridRuntimeProvider runtime={runtime}>
        <GridLevel
          path={runtime.root.path}
          chrome={presetChrome}
          presentation="tabular"
        />
      </GridRuntimeProvider>
    </div>
  );
}
```

```css
.orders-scroller {
  block-size: min(42rem, 80vh);
  overflow: auto;
}
```

To name the scroll element or tune the window, pass an options object to
the root `GridLevel`. Every field is optional, and leaving the option out is
the same as `virtualization={{}}`:

```tsx
<GridLevel
  path={runtime.root.path}
  chrome={presetChrome}
  presentation="tabular"
  virtualization={{ scrollElement: () => scroller.current }}
/>
```

```ts
type GridVirtualization = {
  scrollElement?: HTMLElement | (() => HTMLElement | null);
  rowHeight?: number; // px, default 33
  overscanRowsPx?: number; // px, default 480
  overscanColumnsPx?: number; // px, default 240
};
```

- `scrollElement` is the element that scrolls the grid. See the next section.
- `rowHeight` is the height the grid assumes for a row it has not drawn yet.
  Rows are measured when they are drawn, so rows of different heights work;
  a close estimate keeps the scrollbar steady while new rows are measured.
- `overscanRowsPx` is how much more than the visible height is drawn above
  and below the visible rows. `overscanColumnsPx` is the same for columns, on
  each side. The drawn rows move once the view comes within half of that
  distance of their edge. More overscan means fewer, larger updates while
  scrolling; less means fewer elements on the page.

Virtualization works with `presentation="tabular"`. A level shown as cards
renders every row.

## Turn it off

Pass `virtualization={false}` to the root `GridLevel`. The grid then renders
every row and every column of every shown level:

```tsx
<GridLevel
  path={runtime.root.path}
  chrome={presetChrome}
  presentation="tabular"
  virtualization={false}
/>
```

Turn it off when:

- users rely on the browser's **find in page** to search the grid, and the
  grid's own filter does not serve;
- the app **prints** the whole grid from the page;
- tests or scripts read rows from the DOM and cannot read them from the
  runtime instead. Test DOMs without layout, such as jsdom and happy-dom,
  have a viewport 0 px wide, so a virtualized grid there draws its rows but
  none of its scrolling columns.

A grid rendered in full is fast enough for a few thousand cells. Past that,
opening, scrolling and every key press slow down with the size of the grid.

## Choose the scroll element

The grid listens to the scroll position and size of the element that
scrolls its rows and of the one that scrolls its columns, and draws the rows
and columns that fall inside them. Usually they are the same element. Name
it with `scrollElement`, either directly or as a function. The function form
suits a React ref: the grid calls it again after the commit, once React has
attached the ref.

Without `scrollElement`, the grid finds each one on its own:

- **Rows:** the nearest ancestor that scrolls vertically (`overflow-y` set
  to `auto`, `scroll` or `overlay`) and has a bounded height, so the grid's
  content overflows it. The window when there is none.
- **Columns:** the nearest ancestor that scrolls sideways (`overflow-x` set
  to `auto`, `scroll` or `overlay`). The window when there is none.

So the common layout of a table in an `overflow-x: auto` wrapper with no
height, in a page that scrolls, works without a name: the columns follow
the wrapper and the rows follow the page. (CSS computes `overflow-y: auto`
for that wrapper too, but its height is its content's, so it never scrolls
vertically and the grid passes it over.) A box with a bounded height that
the grid does not fill yet, such as a `max-height` box with a few rows, is
passed over too while the grid fits in it. The grid checks it again whenever
its height changes and follows the box once the grid overflows it.

A sticky header needs the vertical scroller to be its nearest scroll
container, so give the wrapper a height or let the wrapper scroll both ways;
in an unbounded `overflow-x: auto` wrapper the header scrolls away with the
page, and the grid keeps no room for it.

A named element is used for the rows as given, so it needs a bounded
height: one that grows with its content never scrolls, and the grid would
draw every row. A wrapper between the grid and the named element that
scrolls sideways still scrolls the columns.

A `scrollElement` function that returns nothing yet gives the window for the
grid's first commit. When it still returns nothing after the grid has
mounted, the grid logs a warning once and finds its scroll elements as if
none were named.

## Column widths

With virtualization, every column has a width in pixels before any of its
cells is drawn. The grid needs it to place the columns it does not draw, and
it never takes the width from the cells on screen, so a column does not
change width while you scroll.

ColumnPreset columns keep their `width` setting, and the grid turns it into
pixels:

- A fixed width, such as `{ ideal: 120 }` or a column resized by the user, is
  used as is.
- `width: "fill"` shares the width left over in the viewport. It is at least
  as wide as its header.
- A content-sized width, such as `compact`, `content` or `enum`, is measured
  from the column's data, not from the rows on screen. The grid formats every
  value of the column, measures the widest few texts and the header label in
  the cells' font, adds the cell padding, and keeps the result within the
  column's limits. A sort never changes the width. An edit or a new page of
  rows can, when it brings a wider value.
- A width given as a CSS grid track falls back to 160 px.

GridCore columns without the preset chrome are all content-sized this way,
between 48 px (or their header's width) and 480 px.

Measuring every value costs time when the grid opens: in a grid of 1,000
content-sized columns and 10,000 rows, it is most of the grid's own opening
time. Give wide grids fixed widths where you can.

## Frozen columns

A level can keep its first columns in place while the rest scroll sideways.
Set `frozenColumns` on the level's schema, counted from the start, after the
row-header column:

```ts
const orders: LevelSchema = {
  name: "orders",
  rowHeaderColumn: "empty-selectable-cell",
  frozenColumns: 2, // the row header, then "number" and "customer"
  columns: [numberColumn, customerColumn, totalColumn, statusColumn],
  options: {},
  childLevels: ["lines"],
};
```

<!-- grid-demo: frozen-columns -->

`frozenColumns` works with virtualization on and off. Each level sets its
own; a nested level does not inherit its parent's.

- The row-header column is always frozen with the frozen columns. When the
  row header is a data column, every column before it is frozen too.
- Frozen header and body cells are `position: sticky` with an opaque
  background, inside the element that scrolls the columns. They carry `data-frozen="true"`,
  and the last one carries `data-frozen-edge="true"`, for a divider in your
  own styles. Their left offsets come from the
  `--nua-grid-frozen-left-<n>` custom properties the grid sets on the level.
- The keyboard moves across the frozen edge like any other column edge, a
  range can span it, and a cell scrolled into view stops clear of the frozen
  part.

With virtualization on and no `frozenColumns`, the row-header column is
frozen once the level is wider than the viewport.

## What changes with virtualization

This is what the default changes, compared with `virtualization={false}`.

Rows and columns outside the drawn part are not in the page. That has some
visible effects:

- **Find in page** finds only the rows and columns that are drawn. Use the
  grid's own filter to search the data.
- **Printing** prints only the drawn rows. Export the data instead, for
  example by copying a range.
- **CSS that counts elements**, such as `:nth-child` zebra stripes or
  `:last-child` borders, counts the drawn rows and cells, and the grid adds
  spacer elements around them. Style rows by their data attributes instead.
- **Code that reads the DOM** finds only the drawn rows. Read rows from the
  runtime: `level.displayedRows()` has all of them.

What stays the same:

- Copy and paste work on the whole range, also on rows that are not drawn.
- The cursor row and column, the row being edited and the selection's anchor
  are always drawn, so focus and an open editor survive any scroll.
- Screen readers get the full size of the grid: the grid sets
  `aria-rowcount`, `aria-colcount`, `aria-rowindex` and `aria-colindex`.
- When rows above the view expand, collapse, load or are removed, the first
  row in view stays where it is on screen. A sort or a filter keeps the
  scroll position, as with virtualization off, and shows the new rows there.
- PageUp and PageDown move by one viewport.

## Many columns

Keep a level to about 1,000 columns. The grid lays out a level as one CSS
grid with one track per column, and the browser's cost of laying out that
track list grows with the number of columns, whether or not they are drawn.
Past about 1,000 columns per level, scrolling and resizing slow down. For a
wider dataset, split the columns over child levels, or let the user choose
the columns to show.

## Next steps

Continue with [Styling](/guides/styling/) for the frozen-column hooks in
your own styles, or the [Grid DOM state contract](/reference/dom-and-styling-contract/)
for every attribute the grid sets.
