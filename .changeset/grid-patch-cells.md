---
"@nuagrid/grid": minor
---

`restLevelSource` saves cells through one endpoint, `patchCells`, which
replaces `patchCell` (breaking). It receives every change of a batch, such as
for one server transaction, and returns one settled result per request, in
request order; rejecting the whole promise rejects every change. A host that
saves one cell per request passes
`(requests) => Promise.allSettled(requests.map(patchCell))`.

`WriteCapability.setCell` is removed (breaking). A custom `LevelDataSource`
implements `applyChanges` only; the runtime's `writeCell` sends it one change.

A batch write no longer restores every cell when one of them fails. Each cell
shows what the server saved: accepted cells emit `agreed` or `diverged`, and
only the failed cells emit `rejected`. A column fill can therefore save some
rows and not others.
