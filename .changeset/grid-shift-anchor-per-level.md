---
"@nuagrid/grid": patch
---

Each level now keeps its own Shift anchor for row selection. Before, a tick
in one level replaced the anchor of every other level, so a Shift-click or
Shift-tick back in the first level kept none of its earlier ticks. Now a tick
in a nested level leaves its parent level alone: tick two orders, tick a line
of one of them, then Shift-tick a third order, and the first two orders stay
selected with the run from the last order you ticked. This covers a
Shift-click on a checkbox, `extendRowSelectionTo`, and, in
`ROW_MULTISELECT_LIST`, Shift-click and Shift with the arrow keys.

In `ROW_MULTISELECT_LIST`, a Shift+arrow that moves the cursor from one level
into another now extends from the entered level's own anchor (where the cursor
last stood in that level) instead of selecting only the row it lands on.

A level whose parent row leaves the loaded rows and comes back starts without
a Shift anchor, so a Shift gesture there no longer brings back ticks from
before the row left.
