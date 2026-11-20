---
title: "In-memory and REST data sources"
description:
  "Configure the built-in local and remote data-source factories and query
  ownership."
---

Use the in-memory source for browser-owned rows, examples, and tests. Use the
REST helpers when application endpoints own remote rows and persistence.

## In-memory source

```ts
const dataSource = inMemoryGridDataSource({
  schema,
  tree: [
    {
      rowKey: "project-1",
      levelName: "projects",
      columns: { name: "Migration" },
    },
  ],
  levels: {
    projects: {
      sortMode: "client",
      filterMode: "none",
      paginationMode: "none",
    },
  },
});
```

The in-memory source is not an authorization boundary.

A level's `aggregator` option computes summary rows from the level's rows. The
source calls it with the rows it is about to publish, after the client sort,
filter, and page window, and with the level's columns. It calls it again after
every change to those rows, including each edit, insert, and removal, so the
totals follow the user's edits:

```ts
type InMemoryAggregator = (
  nodes: readonly TreeNode[],
  columns: readonly ColumnSchema[],
) => {
  perRowRollup: Map<RowKey, Record<ColId, unknown>>;
  footerRows: FooterRow[];
};

const levels = {
  lines: {
    sortMode: "client",
    filterMode: "none",
    paginationMode: "none",
    aggregator: (nodes) => ({
      perRowRollup: new Map(),
      footerRows: [
        {
          rowKey: "total",
          columns: {
            description: "Total",
            amount: nodes.reduce(
              (sum, n) => sum + Number(n.columns.amount ?? 0),
              0,
            ),
          },
        },
      ],
    }),
  },
};
```

`footerRows` are added after any `footerRows` the level was given. Each entry in
`perRowRollup` is merged into the `rollup` of the row with that key; see
[Summary rows and footers](/guides/advanced-rows/summary-rows-and-footers/).
Because the aggregator sees only the published rows, a filtered or paged level
totals the rows the user can see, not every row.

On a tree level, a client filter (`filterMode: "client"` with `compileFilter`)
keeps each match's ancestors and, by default, its descendants, and publishes the
ancestors that do not match as `treeContextRowKeys`. The level option
`treeMatchContext: "ancestors"` keeps only the ancestors. A client sort orders
the siblings at every depth.

`filterTreeSourceNodes()` applies the same rule for a custom source:

```ts
const { nodes, contextRowKeys, matchCount } = filterTreeSourceNodes(
  allNodes,
  (columns) => String(columns.name).includes("Tax"),
  { parentKeyField: "parent_id", matchContext: "ancestors" },
);
```

It returns `TreeFilterResult`: the kept nodes in input order, the context row
keys, and the number of rows that match themselves. A parent key that names no
row, or a parent loop, ends the walk. `TreeMatchContext` is
`"ancestors" | "ancestors-and-descendants"`.

## REST sources

`restLevelSource()` and `restGridDataSource()` separate mutable query state from
request construction:

- `rowQuery` stores mutable page, page-size, sort, and filter values.
- `buildRowsRequest` adds fixed filters, parent-row constraints, or transport
  defaults before a fetch runs.
- `fetchPage` returns
  `{ nodes, totalCount?, footerRows?, treeContextRowKeys? }`. A tree level's
  endpoint sets `treeContextRowKeys` when it returns a filtered tree.
- `sourceOwnedRowQuery(initial)` keeps query state inside a level source.
- `hostBackedRowQuery(state)` adapts application query state to the same source
  command contract.

Use source-owned query state for embedded levels and child levels without
visible controls. Use host-backed query state when toolbar controls, URL state,
exports, and row loading must read the same query store.

Remote endpoints remain responsible for authorization, validation, persistence,
and conflict handling.

## REST write endpoints

```ts
type RestLevelSourceOpts<F = unknown> = {
  fetchPage: (req: FetchPageRequest<F>) => Promise<FetchPageResponse>;
  patchCells?: (
    requests: readonly PatchCellRequest[],
  ) => Promise<readonly PromiseSettledResult<PatchCellResponse>[]>;
  insertNode?: (req: InsertNodeRequest) => Promise<TreeNode>;
  removeNode?: (req: RemoveNodeRequest) => Promise<void>;
  rowQuery: RowQueryState<F>;
  buildRowsRequest?: BuildRowsRequest<F>;
  canAppendRow?: (ctx: {
    request: FetchPageRequest<F>;
    visibleCount: number;
    totalCount: number | undefined;
  }) => boolean;
  onObserverError?: (error: unknown) => void;
};

type PatchCellRequest = {
  rowKey: RowKey;
  colId: ColId;
  value: unknown;
  row: Readonly<Record<ColId, unknown>>;
};

type PatchCellResponse =
  | { kind: "value"; value: unknown }
  | { kind: "patch"; patch: Readonly<Record<ColId, unknown>> }
  | { kind: "row"; node: TreeNode }
  | { kind: "reload" };
```

The write endpoints are optional, and each one builds on the one before it:

| Option         | Requires     | Without it                                           |
| -------------- | ------------ | ---------------------------------------------------- |
| `patchCells`   | —            | The level is read-only.                              |
| `insertNode`   | `patchCells` | Adding a row rejects with an error.                  |
| `removeNode`   | `patchCells` | Removing a row rejects with an error.                |
| `canAppendRow` | `insertNode` | The grid shows no draft row at the end of the level. |

`restLevelSource()` throws at construction when `insertNode` or `removeNode` is
given without `patchCells`, or when `canAppendRow` is given without
`insertNode`. A level with `patchCells` alone is writable for cell edits only.

`patchCells` receives one batch of cell changes, such as the cells of one paste
or one `level.applyChanges()` call. It returns one `PromiseSettledResult` per
request, in the same order as the requests. A fulfilled result carries the
server's `PatchCellResponse` for that cell; a rejected result rejects that cell
alone, and its error message becomes the rejection reason. An endpoint that
saves each cell separately settles the requests one by one:

```ts
patchCells: (requests) => Promise.allSettled(requests.map(patchCell)),
```

Here `patchCell` is the application's own function that sends one request and
returns a `PatchCellResponse`. An endpoint that saves the whole batch in one
server transaction returns one result per request when the transaction succeeds,
and rejects the whole promise when the transaction fails. Every change in the
batch is then rejected.

## Nested REST levels

`restGridDataSource()` builds one `restLevelSource()` per level from an endpoint
factory. A child level's factory receives `ancestors`, the row keys of the rows
above it, from the root down to the parent row. Read one ancestor's row key with
`ancestor(ancestors, levelName)`:

```ts
import {
  ancestor,
  restGridDataSource,
  sourceOwnedRowQuery,
} from "@nuagrid/grid";

const dataSource = restGridDataSource({
  schema,
  endpoints: {
    customers: () => ({
      rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
      fetchPage: (request) => api.listCustomers(request),
    }),
    invoices: ({ ancestors }) => {
      const customerId = ancestor(ancestors, "customers");
      return {
        rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
        fetchPage: (request) => api.listInvoices(customerId, request),
        patchCells: (requests) =>
          Promise.allSettled(
            requests.map((request) => api.patchInvoice(customerId, request)),
          ),
      };
    },
  },
});
```

`ancestor()` throws when the chain has no entry for the level name, and the
error message lists the chain, for example
`No ancestor at level 'customer' — chain is [customers→c-17]`. A misspelled or
renamed level therefore fails where the endpoint is built. The root level's
factory receives an empty chain.

```ts
type AncestorEntry = { levelName: string; rowKey: RowKey };
type AncestorChain = ReadonlyArray<AncestorEntry>;

function ancestor(chain: AncestorChain, levelName: string): RowKey;
```

`ancestor`, `AncestorEntry`, and `AncestorChain` are exported from
`@nuagrid/grid`.

## Cell write state

`restLevelSource()` publishes the state of each cell write in
`LevelSnapshot.cellWrites`. A cell is `pending` from the edit until its
`patchCells` result arrives, and `rejected` after a rejected result until the
user edits the cell again. On a rejection the cell shows the last value the
server reported. See
[Data-source contracts and state](/reference/data-sources/contracts-and-state/#cell-write-state).

## Related documentation

- [Data sources guide](/guides/data-sources/)
- [Data-source contracts and state](/reference/data-sources/contracts-and-state/)
- [Data-source writes and reconciliation](/reference/data-sources/writes-and-reconciliation/)
