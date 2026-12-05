---
"@nuagrid/grid": patch
---

Rows displayed before and after a change of a level's rows or height keep
their elements when the page's scroll offset moves while that change is laid
out (in Chromium, scroll anchoring on a page element around the grid, such as
after collapsing the last group at the end of the page and then ungrouping).
A virtualized level keeps the rows it drew mounted through the render after
such a change (with any child levels they show), so it renders once more
after its commit when the change moves rows out of its window.

That covers every change of a level's row offsets or height that is not a
measurement: a sort, a filter, a grouping change, an expand or collapse below
it, a change of a child level's loading or empty band. Also, a level that
unmounts forgets the rows it drew: when it mounts again (a child level
collapsed and expanded again), its first render no longer draws the rows of
its previous mount.
