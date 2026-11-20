---
title: "Choose a grid layer"
description: "Choose raw GridCore columns or ColumnPreset."
---

Grid exposes two layers from one package.

| Requirement | Layer | Import boundary |
| --- | --- | --- |
| Full control over schema, runtime, sources, and raw columns | GridCore | `@nuagrid/grid` |
| Typed column constructors and editors | GridCore + ColumnPreset | `@nuagrid/grid` and `@nuagrid/grid/column-preset` |

## Decision rules

- Start with ColumnPreset for normal text, number, date, boolean, select, lookup, and selection columns.
- Use raw GridCore columns for a custom renderer or editor that ColumnPreset does not model.
- When only one part of a cell is specific to your product, keep the preset and replace that part, such as its `renderCell`.

Then continue with [Columns and editors](/guides/columns-and-editors/),
[ColumnPreset Reference](/reference/column-preset/), or
[GridCore Reference](/reference/grid-core/).
