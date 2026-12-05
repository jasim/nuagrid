---
"@nuagrid/grid": patch
---

Copied text now ends every row with a line break, as Excel does, for keyboard
copy and the copy menu alike (`serializeGridCopyTargetToTsv` and
`serializeGridCopyTargetToCsv`). Paste still ignores one trailing line break,
so a copied range whose last row is empty now pastes back with that row; before,
two rows `xy` and an empty one copied as `"xy\n"` and pasted as one row. Text
from other apps that does not end its last row pastes as before.
