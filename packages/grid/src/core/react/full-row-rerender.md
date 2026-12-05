# The full-row re-render performance bug: approaches

Status: **not fixed, deliberately.** The owner will pursue it separately
(decision, 2026-11-26). This file records what causes it, what has been
considered, and the recommended fix, so that work can start from here.

Repro: [../repros/08-vertical-move-renders-two-rows](../repros/08-vertical-move-renders-two-rows).
The property that guards it is `perfArrowKeyRenders`
(`examples/property-fixture/spec/properties/performance.ts`). It is a known
failure with virtualization off.

## The bug

A vertical arrow move should re-render at most 3 cells: the cell that loses
the cursor, the cell that gains it, and perhaps a range mark. Instead it
re-renders **every cell of two rows**: the old cursor row and the new one.
The overnight run measured ArrowDown re-rendering 14 cells at the fixture's
default width, and 120 at 60 columns.

## What causes it

Line numbers are on branch `virtualization`.

1. `DisplayedRowsBody` (`core/react/GridLevel.tsx:370` and `:447`)
   subscribes to the level's row-interaction snapshot and passes each row
   a `rowInteractionStatus` prop, from `rowInteractionStatusFor(...)` (`:393`
   and `:530`). The status is cursor, selected, cursor-selected or none.
2. A cursor move changes that prop for two rows. `GridRow` is `memo`'d
   (`core/react/cells/GridRow.tsx:66`), so only those two rows re-render, but
   they do re-render.
3. `GridRow` turns the status into row attributes:
   - `data-row-active`
   - `data-row-selected`
   - `data-row-interaction-status` (`:115`)
   - `aria-selected`

   It also provides the status through a context,
   `RowInteractionStatusProvider` (`:180`).
4. With virtualization off, `GridRow` renders `GridDataCell`, which is not
   memoized, so every cell in the row re-renders with it.
5. The one reader of the context is the row-selection cell
   (`column-preset/row-selection.tsx:46`, `useCurrentRowInteractionStatus`).
   Any fix has to keep it informed.

The per-cell focus state is **not** the problem. Each cell subscribes to its
own focus status (`GridDataCell`), so only the 2 cells whose focus changed
would need to render.

## What the active-row highlight is today

In the column preset (`column-preset/column-preset.module.css`):

- The active row's background is `--nua-grid-row-active-background`, which
  defaults to `transparent` (`:46`, `:183`).
- An active and selected row uses `--nua-grid-row-active-selected-background`
  (`:47`, `:192`).
- What the user actually sees is a **2 px accent bar**, drawn by a `::before`
  on `[data-row-active="true"]` (`:785`).

## The public contract that constrains any fix

`site/src/content/docs/reference/dom-and-styling-contract.md` documents
`data-row-active`, `data-row-selected`, `data-row-interaction-status` and
`aria-selected` on the row element. It tells apps to "prefer
`data-row-active` and `data-row-selected` for styling". So a fix that stops
putting `data-row-active` on the row is a breaking change to the styling
contract. The package is pre-1.0 (0.10.x), so a changeset could carry one,
but it would break apps that follow the docs.

## Approaches considered

### A. Memoize cells (rejected by the owner)

Wrap `GridDataCell` in `memo`, so a row re-render skips cells whose props
didn't change.

- For: a small change. The virtualization branch already does it, but only
  under a column window (`WindowedGridDataCell`, `GridRow.tsx:216`), so a
  sideways window shift doesn't re-render cells that stay mounted.
- Against (owner, 2026-11-26): it "adds complexity and fragility". Every
  input a cell depends on has to arrive as a stable prop or a subscription.
  A missed one shows up as a stale cell, and custom cell renderers make that
  hard to guarantee. It also gives one component two render policies (memo
  with the column window, none without), which the review flagged.

### B. An overlay band moved by `transform` (owner's idea)

Stop rendering the cursor status into rows. Draw the active-row highlight
as one absolutely positioned element per level (like the editor overlay,
`CellEditorOverlay`), and move it with `transform: translateY(...)` when the
cursor moves.

- For: a cursor move costs no React work and no style recalculation on rows.
  Moving it is compositor-only.
- Against:
  - **The contract.** Rows would no longer carry `data-row-active`, or
    `data-row-interaction-status` values that include the cursor. Apps that
    style the active row through the attribute break.
  - **Frozen columns.** Frozen cells are `position: sticky` with opaque
    backgrounds (they must hide the cells scrolling under them). A band
    behind the cells is hidden by the frozen part. A band above the cells
    needs a translucent colour or `mix-blend-mode`, and it tints the text.
    Today's 2 px bar sits on the row's start edge, which is inside the
    frozen part, so the bar itself would need to be sticky or live inside
    the frozen part.
  - **Position and height.** With virtualization, the band's offset comes
    from the geometry model's row offset. Rows that grow with content need
    the row's measured height, through the model or a `ResizeObserver`, as
    the editor overlay does.
  - **Nested levels** each need their own band, kept inside their own level
    root.
  - **The row-selection cell** still needs the cursor status from somewhere
    other than the row's context.

### C. Toggle the attribute outside React (recommended)

Keep the attributes. Stop *rendering* the cursor part of the status.

- On a cursor move, set `data-row-active` and `data-row-interaction-status`
  directly on the old and new row elements, outside React. Use the effect
  runner's queue (`core/react/EffectRunner.tsx`) or a small subscriber per
  level.
- A row that mounts later (scrolling in under virtualization, expanding,
  paging) reads the current cursor once, without subscribing, when it
  renders, so it mounts with the right attribute.
- Row **selection** stays a React prop: `aria-selected` belongs on the row,
  and selection changes much less often than the cursor.
- The row-selection cell subscribes to "is my row the cursor row" itself, by
  row id, instead of reading the row's context.

For:

- No contract change.
- No memo.
- The preset's CSS, including the accent bar, keeps working.
- A cursor move costs two attribute writes and a style recalculation on two
  rows.

Against:

- It is imperative DOM writing. The virtualization review already flagged
  imperative `aria-rowindex` writes as a legibility cost, so keep it to one
  place with one owner.
- It has to agree with React when a row re-renders for another reason: the
  row must not render a stale attribute over the imperative one. The row's
  render reads the cursor without subscribing, so a re-render writes the
  same value.

### D. Smaller variants, not pursued

- **The row subscribes to "am I the cursor row" itself, instead of getting a
  prop.** That still re-renders the row, and so all its cells. The
  attribute lives on the row element, so it can't be moved into a child.
- **Split the row into a wrapper that carries the attributes and an inner
  part that renders the cells.** With CSS subgrid rows the wrapper is the
  row, so this changes the DOM structure and the styling contract.

## Interactions with virtualization

- Virtualization is on by default (owner, 2026-11-26), so a fix has to work
  under row and column windows. Rows mount and unmount on scroll, so the
  "read on mount" part of C matters.
- The column-window memo (`WindowedGridDataCell`) serves a different purpose:
  shifting the column window sideways without re-rendering cells that stay.
  It is not a fix for this bug. Whether to keep it is a separate question,
  tied to the script time per scroll frame that the browser bench
  (`examples/browser-bench`) measures.

## What a fix must show

- `perfArrowKeyRenders` and `perfArrowKeyRendersOnlyChangedCells` pass with
  virtualization on and off, across the shape matrix.
- The repro in `../repros/08-vertical-move-renders-two-rows` exits 0.
- The styling contract is unchanged (for C), or a changeset records the break
  (for B).
- The row-selection cell still shows the cursor state correctly.
