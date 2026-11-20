---
"@nuagrid/grid": minor
---

When `patchCells` answers a change with `{ kind: "reload" }`, the REST source
now settles the edit after the refetch instead of emitting `agreed` at once.
The typed
value stays on screen until the next fetch is published; the event is then
`agreed` if the refetched value equals it, or `diverged` if the server stored
another value. In TGrid, this affects columns whose `saveCellValue` returns
`reload`.
