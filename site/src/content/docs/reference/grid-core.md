---
title: "GridCore reference"
description: "Choose the schema, runtime, React, or cursor and controller API reference."
---

GridCore runtime and React primitives, and the cursor and controller commands,
are exported from `@nuagrid/grid`. Column builders are exported from
`@nuagrid/grid/column-preset`.

Choose the reference that matches the coding task:

- [Schema, rows, paths, and identity](/reference/grid-core/schema-rows-and-identity/)
  for `GridSchema`, `LevelSchema`, `TreeNode`, paths, row keys, and row ids.
- [GridRuntime](/reference/grid-core/grid-runtime/) for grid-wide state,
  construction, events, registered levels, and cross-path row operations.
- [GridLevelRuntime](/reference/grid-core/level-runtime/) for displayed
  rows, path-local state, expansion, writes, and drafts.
- [GridCore React APIs](/reference/grid-core/react-api/) for runtime
  lifecycle, providers, rendered levels, and hooks.
- [Cursor and controller commands](/reference/grid-core/cursor-and-controller-commands/)
  for `cursorManagerFor`, `controllerFor`, and `createPhantomChannel`.

Related API families:

- [Data sources](/reference/data-sources/)
- [Interactions](/reference/interactions/)
- [ColumnPreset](/reference/column-preset/)
- [Grid DOM state contract](/reference/dom-and-styling-contract/)
