---
"@nuagrid/grid": minor
---

A sort or refetch saves an open edit first, and structural rows never activate.

- `level.data.query.sort.set` and `level.data.query.refetch` now save the open
  edits in that level and below before they reach the source, as
  `query.filter.set` already did. A paged sort or page turn (a refetch) that
  takes the edited row off the page used to cancel the typed text without a
  word. The editor now closes on such a call even when its row would have
  stayed, including an in-memory sort, a sort set to the current sort, and
  an editor on a draft row (its value goes into the draft). Only edits open
  when the call is made are saved: an editor opened while the query's fetch
  is in flight is cancelled if the answer takes its row off the page. A
  refetch called on the source object itself, not on `level.data.query`,
  saves nothing.
- Under a cell-grid configuration with row activation (such as
  `CELL_GRID_WITH_ROW_CLICK_ACTIVATION`), a group, subtotal or other row that
  cannot be row-selected no longer fires `rowActivated`; a click on it still
  moves the cursor. Row-list mode already worked this way. Under a cell-grid
  Enter activation, Enter on a subtotal, opening or closing row now goes
  unhandled instead of activating it.
- The runtime README documents that `removeRow` of a tree parent removes only
  that row, its descendants then showing at top level, and that a boundary
  landing is not cancelled by cursor moves made while the load waits.
