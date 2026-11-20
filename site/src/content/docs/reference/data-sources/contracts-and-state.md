---
title: "Data-source contracts and state"
description:
  "Look up GridDataSource, LevelDataSource, snapshots, query capabilities, and
  lifecycle."
---

Use these contracts when implementing a custom source or adapting an application
store to GridCore.

## GridDataSource

A `GridDataSource` acquires the root source and resolves one source for each
materialized child path.

```ts
type GridDataSource = {
  rootSource(): LevelDataSource;
  resolveChild(
    parentPath: GridPath,
    parentRowKey: RowKey,
    childLevelName: string,
  ): LevelDataSource;
  dispose(): void;
};
```

The runtime calls `rootSource()` during construction. It calls `resolveChild()`
the first time a row expands. Collapse retains the resolved source for reuse.
`runtime.dispose()` disposes every level source and then the grid source.

## Source state

```ts
type LevelSnapshot = {
  readonly nodes: readonly TreeNode[];
  readonly footerRows?: readonly FooterRow[];
  readonly treeContextRowKeys?: readonly RowKey[];
  readonly cellWrites?: ReadonlyMap<RowKey, ReadonlyMap<ColId, CellWriteState>>;
};

type CellWriteState =
  | { readonly kind: "pending" }
  | { readonly kind: "rejected"; readonly reason: string };

type LevelSourceState =
  | { status: "initialLoading"; snapshot: LevelSnapshot }
  | { status: "ready"; snapshot: LevelSnapshot }
  | {
      status: "refreshing";
      snapshot: LevelSnapshot;
      previous: LevelSnapshot;
    }
  | { status: "initialError"; snapshot: LevelSnapshot; error: Error }
  | {
      status: "refreshError";
      snapshot: LevelSnapshot;
      previous: LevelSnapshot;
      error: Error;
    };
```

Snapshots contain display-ready rows. Every `TreeNode` includes its own stable
`rowKey`. The runtime renders source order and does not apply a second sort,
filter, or page stage.

On a [tree level](/guides/hierarchical-grids/#tree-data), `nodes` is the
flat list the grid builds the tree from. A filtered tree keeps each match's
ancestors so the match shows in place. `treeContextRowKeys` names the ancestors
that are present only because a descendant matched. The grid marks those rows as
context and, when a filtered result holds a different set of rows than the one
before it, expands them. A REST source returns the same field from `fetchPage`.

### Cell write state

`cellWrites` lists the cells whose last write is still being saved or was
refused, keyed by row key and then by column id. A cell that is not in the map
has no write in progress and no refused write.

- `{ kind: "pending" }` lasts from the edit until the source settles the write.
- `{ kind: "rejected", reason }` lasts from the refusal until the cell is edited
  again, so the user can see which cell was not saved and why.

The grid shows each entry on the cell as `data-cell-write="pending"` or
`data-cell-write="rejected"`; see the
[Grid DOM state contract](/reference/dom-and-styling-contract/#cell-write-state).
`restLevelSource()` fills the map. The in-memory source saves each write
synchronously and leaves the field out. A custom source that saves
asynchronously may publish the field. It builds a new map whenever an entry
changes, because the grid compares the map by identity. `CellWriteState` is
exported from `@nuagrid/grid`.

## LevelDataSource

```ts
type LevelDataSource = {
  state(): LevelSourceState;
  subscribe(listener: () => void): () => void;
  dispose(): void;
  query?: LevelQueryCapabilities;
  write?: WriteCapability;
};
```

A source without `write` is readonly. Query capabilities are optional and
awaitable:

```ts
type LevelQueryCapabilities = {
  sort?: {
    current(): readonly SortDescriptor[] | undefined;
    set(sort: readonly SortDescriptor[] | undefined): Promise<SourceLoadResult>;
  };
  filter?: {
    current(): unknown;
    set(filter: unknown): Promise<SourceLoadResult>;
  };
  refetch?: () => Promise<SourceLoadResult>;
};

type SourceLoadResult =
  | { kind: "ready"; state: Extract<LevelSourceState, { status: "ready" }> }
  | {
      kind: "error";
      state: Extract<
        LevelSourceState,
        { status: "initialError" | "refreshError" }
      >;
    }
  | { kind: "unchanged"; state: LevelSourceState }
  | { kind: "superseded" }
  | { kind: "disposed" };
```

The promise resolves after the source publishes its resulting state. Pagination
remains a source or host concern.

## Related documentation

- [Schema, rows, paths, and identity](/reference/grid-core/schema-rows-and-identity/)
- [Runtime data access](/reference/data-sources/runtime-data-access/)
- [Hierarchical grids](/guides/hierarchical-grids/)
