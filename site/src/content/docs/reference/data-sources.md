---
title: "Data-source reference"
description: "Choose the narrow source contract, runtime access, write, or built-in adapter reference."
---

Data-source types and factories are exported from `@nuagrid/grid`. A grid
source resolves one level source for every materialized path. The runtime then
uses that source for display state, optional queries, and optional writes. The
built-in sources, and any custom one, are a sync engine over an adapter: the
code that fetches rows and commits writes.

Choose the reference that matches the coding task:

- [Data-source contracts and state](/reference/data-sources/contracts-and-state/)
  for `GridDataSource`, `LevelDataSource`, snapshots, loading and error state,
  query capabilities, adapters, and source lifecycle.
- [Runtime data access](/reference/data-sources/runtime-data-access/) for
  `GridLevelRuntime.data`, query calls, subscriptions, and React observation.
- [Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
  for level write methods, the order of writes, outcomes, the refresh after a
  write, and the `saved` and `failed` events.
- [In-memory and REST data sources](/reference/data-sources/in-memory-and-rest-sources/)
  for the built-in local and remote source factories and query-state ownership.

Start with the [Data sources guide](/guides/data-sources/) when choosing
between local, remote, and custom ownership.
