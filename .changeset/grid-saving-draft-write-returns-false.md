---
"@nuagrid/grid": minor
---

`level.writeCell` and `level.drafts.setCell` now return a boolean, `true` for
a write that is made. A write to a draft row whose save is in flight no
longer throws: the draft takes it. Misuse (a row the level does not hold, a
summary row, a readonly source, an unknown draft) still throws.

Code that only calls these methods needs no change. Code that implements the
`GridLevelRuntime` type itself, such as a test double, must return a boolean.

The error `level.drafts.setCell` throws for an unknown draft now reads
`GridRuntime: no draft with rowKey "…" at path "…".`; it began with
`GridRuntime.drafts.setCell:`.
