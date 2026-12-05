---
"@nuagrid/grid": patch
---

A draft whose insert the data source saved is reported saved even when its
level went away while the insert was pending, for example when a root filter
hid the parent row: `drafts.commit` resolves and `saved` fires. Before, the
commit rejected with "no source has been resolved for path …" and the draft
was reported failed for a row the source had saved. The saved row shows when
the level loads again. A level that comes back before the insert answers
shows the saving draft, and its key stays taken until the answer.

When the source answers an insert with a row of another level, the answer is
reported through `onObserverError` and `drafts.commit` resolves, as
`createRow` does, instead of rejecting with "GridRuntime has faulted".
