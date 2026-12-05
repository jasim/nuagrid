---
"@nuagrid/grid": patch
---

When a refresh moves the cursor's row under a collapsed tree row, the cursor
now moves to that collapsed row, as it does after a collapse. Before, it
stayed on the hidden row: no cell showed it and the arrow keys did nothing.

Moving the cursor to the nearest displayed ancestor no longer moves DOM focus.
A tree collapse made through the API (`tree.collapse`, `tree.collapseAll`)
therefore leaves focus where it is; a collapse from the keyboard or a click
already happens inside the grid.
