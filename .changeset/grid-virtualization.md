---
"@nuagrid/grid": minor
---

**Behaviour change for every grid: the grid now virtualizes by default.** A
tabular grid renders only the rows and columns near the viewport, so
100,000 rows or 1,000 columns by 10,000 rows open and scroll at full frame
rate. Nothing needs to change in your code to get it, but three things
change for every grid that does not opt out:

- **Only the drawn rows and columns are in the DOM.** The browser's
  find-in-page, printing, CSS that counts elements (`:nth-child`,
  `:last-child`) and tests or scripts that read the grid's DOM see only the
  rows and columns near the viewport. Read rows from the runtime instead
  (`level.displayedRows()` has all of them). Test DOMs without layout
  (jsdom, happy-dom) have a viewport 0 px wide, so a virtualized grid there
  mounts its rows but no scrolling data columns: render such tests with
  `virtualization={false}`.
- **Column widths are pixel widths computed from data.** Every column has a
  width in pixels before any of its cells is drawn. Fixed widths and
  resized columns are used as is; `fill` shares the width left in the
  viewport and is at least as wide as its header; content-sized columns
  (`compact`, `content`, `enum`, and GridCore columns without the preset
  chrome) are measured from the column's values and header label, not from
  the rows on screen, so widths do not change while scrolling. A width given
  as a CSS grid track falls back to 160 px.
- **The grid follows a scroll element for its rows and one for its
  columns, chosen by a rule.** Both are the element named by
  `virtualization.scrollElement` (an element, or a function that returns
  one; the function is called again after each commit), except that a
  wrapper between the grid and that element that scrolls sideways scrolls
  the columns. Without a name, the rows follow the nearest ancestor whose
  `overflow-y` is `auto`, `scroll` or `overlay` and whose content overflows
  it (a bounded height), and the window when there is none; the columns
  follow the nearest ancestor whose `overflow-x` is one of those, and the
  window when there is none. So a table wrapped in an `overflow-x: auto`
  div with no height, in a page that scrolls, scrolls its columns with the
  wrapper and its rows with the page. A bounded box the grid does not fill
  yet is checked again whenever the grid's height changes, and taken once
  the grid overflows it. A named function that returns nothing yet gives
  the window for the first commit; if it still returns nothing after
  mount, the grid warns once and follows the rule above. A named element is used as given: it
  needs a bounded height, or the grid draws every row.

**To opt out**, pass `virtualization={false}` to the root `GridLevel`. The
grid then renders every row and column of every shown level, as before.
Do that when the app relies on find-in-page or printing the whole grid.

```tsx
// Default: virtualized, following the nearest ancestors that scroll.
<GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />

// Name the scroll element, or tune the window.
<GridLevel
  path={runtime.root.path}
  chrome={presetChrome}
  presentation="tabular"
  virtualization={{ scrollElement: () => scroller.current }}
/>

// Opt out: every row and column in the DOM.
<GridLevel
  path={runtime.root.path}
  chrome={presetChrome}
  presentation="tabular"
  virtualization={false}
/>
```

The option is set on the root level and covers nested levels. It takes
`false` or `{ scrollElement?, rowHeight?, overscanRowsPx?,
overscanColumnsPx? }`, all optional; leaving it out is the same as `{}`.
Levels shown as cards are not virtualized. With virtualization on:

- The cursor, the editing cell and the selection anchor stay mounted, and
  copy and paste cover rows that are not drawn.
- The grid sets `aria-rowcount`, `aria-colcount`, `aria-rowindex` and
  `aria-colindex`.
- Rows that expand, collapse, load or are removed above the view keep the
  first visible row in place. A sort or a filter keeps the scroll offset.
- With no `frozenColumns`, the row-header column is frozen once the level is
  wider than the viewport.

New `LevelSchema.frozenColumns`: the number of columns, after the row-header
column, that stay in place while the rest of the level scrolls sideways. It
works with and without virtualization. Frozen cells carry `data-frozen` and
`data-frozen-edge`, and their offsets come from `--nua-grid-frozen-left-<n>`.
`GridLevelChrome` gains an optional `levelColumnWidths` hook that gives a
level's pixel widths under virtualization; `columnPreset.chrome()`
implements it from each column's `width`.

Fixes that apply to every grid, with or without virtualization:

- The header part sticks to the top of the scroll element. Before, the
  header row's sticky position had no room to work, because its parent was
  exactly as tall as the row.
- An open editor stays on its cell after a sort moves the row. Before, the
  overlay stayed where the row had been.
- A row's hidden checkbox no longer gives every row its own compositor
  layer. A grid of 10,000 rows had 10,006 layers, and scrolling it spent
  seconds a frame on layering.
- Unsubscribing from a grid's observer list no longer costs time in
  proportion to the number of observers.
