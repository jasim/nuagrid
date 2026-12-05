---
title: "Runtime data access"
description:
  "Read source state and invoke optional query capabilities through
  GridLevelRuntime."
---

`GridLevelRuntime.data` exposes source reads and queries. It does not expose
writes: those go through the level runtime, and their outcomes arrive as the
runtime's `saved` and `failed` events.

```ts
type RuntimeLevelDataSource = {
  state(): LevelSourceState;
  subscribe(listener: () => void): () => void;
  readonly query?: LevelQueryCapabilities;
  readonly canWrite: boolean;
};

const level = runtime.root;
const state = level.data.state();

await level.data.query?.sort?.set([{ colId: "dueDate", direction: "asc" }]);
await level.data.query?.filter?.set({ status: "open" });
await level.data.query?.group?.set(["status"]);
await level.data.query?.refetch?.();
```

React components can adapt the facade with `useSyncExternalStore()`:

```tsx
const level = useGridRuntime().level(path);
const state = useSyncExternalStore(
  level.data.subscribe,
  level.data.state,
  level.data.state,
);
```

Use `level.data.subscribe()` directly in non-React hosts.

## Grouping

`query.group` is present when the source can group the level's rows, as an
in-memory source with `groupMode: "client"` can. The REST source has no group
capability yet.

```ts
type GroupQueryCapability = {
  current(): readonly ColId[] | undefined;
  set(by: readonly ColId[] | undefined): Promise<SourceLoadResult>;
};

await level.data.query?.group?.set(["status", "owner"]); // two levels
await level.data.query?.group?.set(undefined); // ungroup; [] does the same
```

- Columns are listed outermost first. `current()` is `undefined` while the
  level is not grouped.
- `set()` rejects, and keeps the current grouping, for a column the level does
  not have, a column whose `groupable` is `false`, or a column named twice.
- While grouped, the source publishes `snapshot.grouping`: the grouped
  columns (`by`), and the groups (`groups`) with each group's key, label,
  data row count and aggregates, and its inner groups or the keys of its
  rows. A group at depth `d` groups by `by[d]`. The grid shows each group as a group row and does not recompute
  any of it. `level.groups` controls which group rows are expanded; see
  [Group rows](/reference/grid-core/level-runtime/#group-rows).

## Related documentation

- [Data-source contracts and state](/reference/data-sources/contracts-and-state/)
- [Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
- [GridLevelRuntime](/reference/grid-core/level-runtime/)
