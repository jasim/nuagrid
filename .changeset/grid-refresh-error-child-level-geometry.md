---
"@nuagrid/grid": patch
---

A child level whose refetch failed no longer breaks a virtualized grid's
scrolling. Its error band sits above its rows, and the grid measured the band
in place of the level's own table, counting the level's rows twice. The
scroll range then grew by the height of those rows once the level scrolled
out of view, and a key move onto the level's rows could leave the cursor
cell out of view. The grid now measures the level's table, as it does for a
level that loaded without error.
