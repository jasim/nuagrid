---
"@nuagrid/grid": patch
---

A draft can no longer take the key of a row its level has loaded.
`level.drafts.add` with such a key now throws and adds no draft, and so does
the grid when a host `phantomRows.makeRowKey` returns one for a new blank row
or a `tree.addChild` draft, as both already did for a key another draft holds.
Before, the draft was shown beside the loaded row of the same key and refused
only when saved, as a duplicate key, on every retry.
