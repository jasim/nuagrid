---
title: "GridRuntime"
description:
  "Look up grid-wide state, construction, events, lifecycle, and row operations."
---

`createGridRuntime()` returns a `GridRuntime`. The runtime contains grid-wide
state. Each registered path has a `GridLevelRuntime` for path-local state and
commands.

## Runtime structure

```ts
type GridRuntime = {
  readonly schema: GridSchema;
  readonly interaction: GridInteractionConfig;
  readonly root: GridLevelRuntime;

  level(path: GridPath): GridLevelRuntime;
  registeredLevels(): readonly GridLevelRuntime[];
  subscribeLevels(listener: () => void): () => void;
  activeRow(): GridActiveRow | null;
  subscribeActiveRow(listener: () => void): () => void;
  schemaAt(path: GridPath): LevelSchema;

  readonly rowOperations: GridRowOperations;
  hasUnsavedWork(): boolean;
  on<E extends keyof GridEvents>(
    event: E,
    listener: (payload: GridEvents[E]) => void,
  ): () => void;
  dispose(): void;
  isDisposed(): boolean;
};
```

`runtime.root` is registered during construction. `runtime.level(path)` returns
the current registration for an expanded or retained child path. It throws when
the path is not registered. Collapsing a row hides its child levels and retains
their resources. `runtime.registeredLevels()` therefore includes retained
collapsed levels.

Schema and interaction values are immutable snapshots. Create a new runtime when
either configuration changes.

`activeRow()` resolves the one global cursor to its current live level and
displayed row. `GridActiveRow` contains `{ row, level }`. Its snapshot identity
remains stable across unchanged reads. `subscribeActiveRow()` wakes when the
cursor changes, the active row disappears, or its displayed values change.

Row activation is a runtime event rather than a state snapshot:

```ts
runtime.on("rowActivated", ({ activeRow, trigger }) => {
  if (activeRow.row.kind === "data") {
    openRecord(activeRow.row.columns.id, trigger);
  }
});
```

The interaction configuration chooses the Enter, click, or double-click gestures
that can emit this event. See
[Active rows and row activation](/reference/interactions/active-row-and-activation/)
for precedence and validation rules.

`treeExpansionChanged` reports each expansion change on a
[tree level](/reference/grid-core/level-runtime/#tree-rows), for a host
that remembers expansion:

```ts
runtime.on("treeExpansionChanged", ({ path, rowId, expanded }) => {
  // rowId is null when expandAll() or collapseAll() changed every row.
  saveTreeExpansion(path, rowId, expanded);
});
```

`groupExpansionChanged` reports each expansion change of a
[group row](/reference/grid-core/level-runtime/#group-rows) the same way. It
also reports the groups the grid opens so that the cursor's row stays
displayed:

```ts
runtime.on("groupExpansionChanged", ({ path, rowId, expanded }) => {
  // rowId is null when expandAll() or collapseAll() changed every group.
  saveGroupExpansion(path, rowId, expanded);
});
```

Both events fire once the grid has finished applying the change: the
displayed rows show it, the cursor has moved off any row it hid, and
displayed-row subscribers have been told. Changes are reported in the order
they were made.

Every event and subscription listener hears of a change once the grid has
finished handling it. A command a listener calls, such as a write from
`saved`, runs after the change that told it, once the grid is idle again:
it returns at once (`writeCell` returns `true`, a promise settles once the
command has run).

## Construction and lifecycle

```ts
type RuntimeArgs = {
  readonly schema: GridSchema;
  readonly dataSource: GridDataSource;
  readonly interaction?: GridInteractionConfig;
  readonly initialDrafts?: ReadonlyMap<GridPath, readonly PhantomRow[]>;
  readonly phantomRows?: PhantomRowsConfig;
  readonly onLoadedRowsBoundary?: (
    event: LoadedRowsBoundaryEvent,
  ) => Promise<SourceLoadResult> | false;
  readonly on?: {
    readonly [E in keyof GridEvents]?: (payload: GridEvents[E]) => void;
  };
  readonly onObserverError?: (error: unknown) => void;
};

function createGridRuntime(args: RuntimeArgs): GridRuntime;
```

`runtime.on("saved")` and `runtime.on("failed")` report what became of each
write; see
[Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/#events).

Disposing the runtime drops the writes it hasn't sent, and every unsettled
write promise rejects with `DataSourceClosedError`. `hasUnsavedWork()` says
whether disposing now would drop a write, a draft, or a mark the user can
still act on; a screen that can't lose edits asks it before it unmounts the
grid.

Outside React, call `runtime.dispose()` from the owner's cleanup path. Repeated
calls are safe. Every other read throws once the runtime is disposed, except
`isDisposed()`: a renderer's observer that runs late, such as a cleanup or a
frame scheduled before the dispose, checks it before it reads anything else. React screens should use
[`useGridRuntimeEffect()`](/reference/grid-core/react-api/) instead.

## Cross-path row operations

Stored selection remains path-local. Commands that intentionally span the
expanded hierarchy use `runtime.rowOperations`. Explicit row selection wins per
path. Cell-selected rows provide the fallback for `targets()`.

```ts
type GridRowOperations = {
  targets(): readonly RowOperationTarget[];
  selectedDataTargets(): readonly RowOperationTarget<"data">[];
  remove(
    targets: readonly RowOperationTarget<"data">[],
  ): Promise<RowRemovalResult>;
};

const result = await runtime.rowOperations.remove(
  runtime.rowOperations.selectedDataTargets(),
);

if (result.kind === "partial") {
  console.error(result.failed, result.error);
}
```

`runtime.rowOperations.targets()` returns current operation targets in
registered-level order. Deletion runs child-first and preserves a valid cursor
landing. The rows leave at once; the promise settles once every remove is
answered. Rows are removed one level at a time, the deepest first. A partial
result lists the removed targets and the `refused` ones with their reasons;
`failed` and `error` name the first refused row and its reason.

## Related documentation

- [GridLevelRuntime](/reference/grid-core/level-runtime/)
- [Row selection](/reference/interactions/row-selection/)
- [GridCore React APIs](/reference/grid-core/react-api/)
