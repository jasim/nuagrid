---
title: "REST data-source helpers"
description: "Find the canonical in-memory and REST data-source reference."
---

## Identity

REST data-source helpers are exported from `@nuagrid/grid`.

The canonical reference is
[In-memory and REST data sources](/reference/data-sources/in-memory-and-rest-sources/).
It covers `restLevelSource()`, `restGridDataSource()`, request construction,
source-owned query state, host-backed query state, the write endpoint and its
sync rules, and the
`ancestor()` lookup for nested levels.

A REST level saves every change through one endpoint, `commit`, which makes
the level writable:

- `commit(ops)` receives the cell writes (`set`), new rows (`insert`) and
  deleted rows (`remove`) of one commit and returns one `CommitResult` per op,
  in op order: `fulfilled`, `rejected` (refused) or `unknown`. The grid sends
  one commit at a time and queues the changes made meanwhile for the next.
- `commitEach({ patchCell, insertNode?, removeNode? })` builds `commit` from
  one endpoint per op. Each returns its answer, `refused(reason)` or
  `unknown(reason)`; a thrown error is a refusal. Without `insertNode`, adding
  a row is refused; without `removeNode`, removing a row is refused.
- `fetchPage(request, signal)` receives an `AbortSignal` that aborts when a
  newer fetch replaces it.
- `restLevelAdapter(opts)` and `restGridAdapter(opts)` are the adapters under
  `restLevelSource()` and `restGridDataSource()`, for a host that wraps or
  mixes adapters and builds the data source with `syncGridDataSource()`.

`ancestor(ancestors, levelName)` returns the row key of one ancestor inside a
`restGridDataSource()` endpoint factory, and throws when the chain has no such
level. `ancestor`, `AncestorEntry`, and `AncestorChain` are exported from
`@nuagrid/grid`.

Use
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
for the order of writes, outcomes, the refresh after a write, and the `saved`
and `failed` events.
