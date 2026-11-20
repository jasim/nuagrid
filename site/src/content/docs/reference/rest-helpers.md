---
title: "REST data-source helpers"
description: "Find the canonical in-memory and REST data-source reference."
---

## Identity

REST data-source helpers are exported from `@nuagrid/grid`.

The canonical reference is
[In-memory and REST data sources](/reference/data-sources/in-memory-and-rest-sources/).
It covers `restLevelSource()`, `restGridDataSource()`, request construction,
source-owned query state, host-backed query state, the write endpoints, and the
`ancestor()` lookup for nested levels.

The write endpoints of a REST level are optional and build on each other:

- `patchCells` alone makes the level writable for cell edits. It receives a
  batch of `PatchCellRequest` values and returns one `PromiseSettledResult` per
  request, in request order.
- `insertNode` and `removeNode` each require `patchCells`. Without `insertNode`,
  adding a row rejects with an error; without `removeNode`, removing a row
  rejects with an error.
- `canAppendRow` requires `insertNode`.

`ancestor(ancestors, levelName)` returns the row key of one ancestor inside a
`restGridDataSource()` endpoint factory, and throws when the chain has no such
level. `ancestor`, `AncestorEntry`, and `AncestorChain` are exported from
`@nuagrid/grid`.

Use
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
for remote persistence and authoritative results.
