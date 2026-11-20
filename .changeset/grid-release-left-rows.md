---
"@nuagrid/grid": minor
---

A row that leaves a level's loaded rows, for example on a page change, is now
collapsed and its child levels are released. Before, an expanded row's child
levels stayed registered after the row left. If the row comes back, its child
levels are fetched again, and it opens only when the level's
`defaultExpanded` opens it.

Rows that leave in one snapshot notify expansion subscribers once.
