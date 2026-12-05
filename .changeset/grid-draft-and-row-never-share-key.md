---
"@nuagrid/grid": patch
---

A draft and a data row no longer show with the same key in one level.

- `level.createRow` now rejects on a key that a draft of the level holds,
  including the key of a draft's save that is still in flight. It already
  did this for a loaded row's key. Before this change, the row was added and
  the draft beside it was refused on every save.
- `level.drafts.add` and a host `phantomRows.makeRowKey` are refused a key
  whose save is still in flight, as they already were for a loaded row's or
  another draft's key. `makeRowKey` now also receives `isTaken(rowKey)`.
- When a fetch brings a row with the key of a draft the grid has sent, the
  row is taken to be the draft's own. A saving draft hides it until its
  insert is answered, and a failed or `maybeSaved` draft leaves as saved.
  Before, a REST level whose refetch was answered before the insert showed
  the saving draft beside its own row until the insert answered.
- A blank row, or a draft the grid has not sent, whose key a fetch brings
  moves to a fresh key with its values, and a cursor on it follows.
- A refused insert leaves the draft `failed` with the values that were sent
  and the source's reason.

Behaviour changes beyond the fix:

- New event `phantomRowKeyMoved { path, from, to }`. It reports each draft the
  grid moved to a fresh key.
- `level.drafts.remove(rowKey)` now throws when the level has no draft with
  that key, as `drafts.setCell` does. Before, it did nothing.
- A host `makeRowKey` that returns a taken key while the grid moves a draft
  during a fetch faults the runtime. The same was already true for the entry
  row of a level that a fetch emptied.
