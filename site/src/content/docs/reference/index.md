---
title: "Grid reference"
description: "Look up the standalone @nuagrid/grid public surface."
---

## Identity

`@nuagrid/grid` publishes five entry points:

| Import                        | Contents                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `@nuagrid/grid`               | GridCore: the runtime, React components, data sources, cursor and controller commands                          |
| `@nuagrid/grid/column-preset` | Typed column constructors, formatting, cells, editors, header chrome, column sizing, and the copy context menu |
| `@nuagrid/grid/lookup`        | Lookup value and search caches                                                                                 |
| `@nuagrid/grid/lookup/react`  | React hooks for the lookup caches                                                                              |
| `@nuagrid/grid/index.css`     | The stylesheet                                                                                                 |

## Reference groups

- [GridCore](/reference/grid-core/) — schema and identity, grid and level
  runtimes, React APIs, row operations, drafts, and cursor and controller
  commands.
- [ColumnPreset](/reference/column-preset/) — typed column constructors, editors, formatting, copy, and sizing.
- [Data sources](/reference/data-sources/) — custom contracts, runtime
  access, writes, reconciliation, and built-in adapters.
- [Interactions](/reference/interactions/) — configuration, active rows,
  activation, and row selection.
- [Grid DOM state contract](/reference/dom-and-styling-contract/).

Behavioral guides own the complete
[copying](/guides/copying-grid-data/) and
[styling](/guides/styling/) workflows. The
[Clipboard API](/reference/clipboard/) and
[REST data-source helpers](/reference/rest-helpers/) pages preserve the
older reference URLs and route to those canonical pages.
