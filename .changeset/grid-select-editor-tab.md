---
"@nuagrid/grid": minor
---

Tab and Shift+Tab in an open editor are now handled by the grid itself: it
commits the value the editor reported through `setValue`, or cancels the edit
when the editor reported none, then moves to the next or previous cell. Focus
stays in the grid. Before, each editor handled Tab, and the select, lookup and
foreign-key editors did not: focus left the grid, to `<body>` or the next
control on the page, and the edit was cancelled.

`CellEditorProps` gains `clearValue()`, which withdraws a value reported with
`setValue`. A custom editor that commits its own value on Tab without reporting
it through `setValue` now loses that value on Tab; report it with `setValue` (as
the contract already asked for the grid's own closes). An editor that needs Tab
for itself sets `handlesTab = true` on the editor component.

In the select, lookup and foreign-key editors, a hover is never a choice: the
pointer resting on an option no longer highlights it (it gets a lighter hover
look instead), so the highlight comes only from typing or the arrow keys. Enter
or a click commits an option; Tab commits the highlighted option, or keeps the
current value when none is highlighted. Before, Enter committed a hovered
option. Pressing the pointer elsewhere and releasing it on an option no longer
chooses that option.

The select and lookup editors now report the highlighted option as the edit's
pending value, so when the grid closes the edit on its own (the row is collapsed
or filtered out of view) it commits that option instead of cancelling.
