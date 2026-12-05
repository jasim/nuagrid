---
"@nuagrid/grid": patch
---

A virtualized grid no longer re-renders its mounted rows when the viewport is
resized and the same rows and columns stay mounted. Before, a level with
`fill` columns read the new viewport width against its old column widths for
one frame, switched its frozen row-header column off and back on, and
rendered every mounted row twice.

The width `fill` columns share now comes only from the root level's column
scroll element. Before, a nested level inside its own sideways-scrolling
container also wrote its container's width into it, so the two containers
took turns setting the width for every level. A scroll element's frames now
also follow a resize of the element itself (not only a window resize), for
the rows as well as the columns.
