---
"@nuagrid/grid": patch
---

A press on a footer cell, or on a footer's row-header cell, no longer puts the
cell cursor on the footer row.
Footer rows cannot hold the cursor: keys already skipped them, but a mouse
press placed the cursor there, and End, Home and Tab then moved it along the
footer. Now the press leaves the cursor, any cell range and the row selection
as they were, and focuses the grid (unless an editor is open anywhere in the
grid, which keeps the keyboard). A press that names a row the level does not
display is ignored the same way. While a level shows only its footer, for
example after a filter that matches nothing, no key creates a cursor; once a
data row is shown, keys create it as before.
