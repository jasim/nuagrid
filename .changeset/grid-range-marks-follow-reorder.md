---
"@nuagrid/grid": patch
---

The highlighted cells of a cell range now follow the rows when a sort moves
them. A range is its anchor and head cells, and the highlight is the
rectangle between those two rows in the order shown. Before, when an edit or
a paste into a sorted column moved rows, rows whose own values had not changed
kept the highlight they had before the move, so cells could be highlighted
outside the range or left plain inside it, while copy and Delete used the true
range. Each cell now re-reads its status when the
level's row order changes, not only when the cursor or selection changes.
