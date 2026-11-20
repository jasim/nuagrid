---
"@nuagrid/grid": patch
---

`level.childLevels.expand`, `collapse` and `toggle` now throw for a row that is
not loaded on the level, or whose kind cannot expand, such as a draft row.
Before, they registered child levels for that row. The expand key likewise
ignores a draft row instead of registering child levels for it.
