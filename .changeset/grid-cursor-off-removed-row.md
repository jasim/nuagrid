---
"@nuagrid/grid": minor
---

When a filter or a refetch removes the row the cursor is on, the cursor now
moves to the nearest row that is still shown: the next row in the old order,
else the previous one, in the same column. In a child level with no row left
it can land on, the cursor moves onto the parent row; it is cleared only when
the root level has none, or the parent row cannot hold it. Before, the cursor
stayed on the removed row: no cell showed it and the arrow keys did nothing.

This covers the in-memory client filter, a REST source's server filter and
refetch, any source that publishes new rows, and filters on child levels. The
row cursor in row-list presets follows the same rule. A cursor in a child
level whose parent row is removed moves to the parent row, then on to the
parent's nearest surviving row, whether the source tells the child level or
the parent level first (an in-memory `replaceNodes` tells the child level
first).

Other behaviour changes:

- A cell range with its anchor or head on a removed row is dropped.
- Moving the cursor off a removed row does not move DOM focus, so filtering
  from a search box keeps focus in the box. One case still takes focus: a
  cursor in a child level whose parent row the filter removes.
- A cursor on a draft row that is saved moves to the saved row, wherever the
  source puts it and whatever key it gives it.
- When none of the old rows survive, such as a refetch that returns all new
  rows, the cursor goes to the row now at its old position, or the last row.
