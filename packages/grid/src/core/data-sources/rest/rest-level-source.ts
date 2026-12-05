// The REST adapter's level: the host's endpoints for one level path. The
// server owns the data. What the level shows, and when it sends and
// fetches, is the kernel's (`../../sync`): this file is the row query state,
// the request a fetch sends (`buildRowsRequest`), and `commitEach`.
//
// The endpoint owns shaping for REST rows. Sort and filter query setters
// update the row query state, and the grid fetches; the rows the endpoint
// returns are shown without local sort, filter, or window stages.
//
// Errors from `fetchPage` are shown verbatim (project policy: never
// interpret backend errors).

import { assertIntegerAtLeast } from "../integer-at-least";
import type { TreeNode } from "../../types/level-row";
import type { SortDescriptor } from "../../pipeline/types";
import { rootPath, type GridPath } from "../../types/identity";
import { syncGridDataSource } from "../../sync/level";
import type {
  AdapterLevel,
  CommitEndpoint,
  CommitOp,
  CommitResult,
  FetchPageRequest,
  FetchPageResponse,
  LevelDataSource,
  WriteAnswer,
} from "../types";

export type RowQuery<F = unknown> = {
  page: number;
  pageSize: number;
  sort?: readonly SortDescriptor[];
  filter?: F;
};

export type RowQueryChange = "changed" | "unchanged";

export type RowQueryState<F = unknown> = {
  // `current()` is sampled at command time. Hosts that keep query values in
  // route state, Zustand, or another app store should return a fresh value
  // that reflects the state a user sees in controls and export links.
  current(): RowQuery<F>;
  // Setters mutate query storage only. They do not fetch rows, push URLs, or
  // move focus. The REST source owns the command sequence: mutate query state,
  // decide whether server-managed data must reload, then publish the result.
  setSortState(sort: readonly SortDescriptor[] | undefined): RowQueryChange;
  setFilterState(filter: F | undefined): RowQueryChange;
  setPageState(page: number, pageSize: number): RowQueryChange;
};

export type BuildRowsRequest<F = unknown> = (
  query: RowQuery<F>,
) => FetchPageRequest<F>;

// Source-owned query storage is the small in-source state container used by
// embedded grids and child levels that do not expose table controls. It stores
// only mutable user query values. Constraints that are fixed for the level,
// such as a parent-row filter, belong to the endpoint: in `buildRowsRequest`
// or in the `fetchPage` closure.
export function sourceOwnedRowQuery<F = unknown>(
  initial: RowQuery<F>,
): RowQueryState<F> {
  assertPageWindow(initial.page, initial.pageSize);
  let query: RowQuery<F> = { ...initial };
  return {
    current() {
      return { ...query };
    },
    setSortState(sort) {
      if (query.sort === sort) return "unchanged";
      query = { ...query, sort: sort ? [...sort] : undefined };
      return "changed";
    },
    setFilterState(filter) {
      if (Object.is(query.filter, filter)) return "unchanged";
      query = { ...query, filter };
      return "changed";
    },
    setPageState(page, pageSize) {
      assertPageWindow(page, pageSize);
      if (query.page === page && query.pageSize === pageSize) {
        return "unchanged";
      }
      query = { ...query, page, pageSize };
      return "changed";
    },
  };
}

export function hostBackedRowQuery<F = unknown>(
  state: RowQueryState<F>,
): RowQueryState<F> {
  // Host-backed query storage keeps the same command contract while the values
  // live in application state. The returned object is deliberately transparent:
  // the source still calls the same `current` and setter methods in the same
  // order as it does for source-owned storage.
  return state;
}

export type RestLevelSourceOpts<F = unknown> = {
  // Reads one page of rows. `signal` aborts when a newer fetch replaces this
  // one or the source is disposed; the source ignores an aborted fetch's
  // answer either way.
  fetchPage: (
    req: FetchPageRequest<F>,
    signal: AbortSignal,
  ) => Promise<FetchPageResponse>;
  // Saves the changes of one commit (see `CommitEndpoint`). A host that saves
  // one call per change builds it with `commitEach`.
  commit?: CommitEndpoint;

  rowQuery: RowQueryState<F>;
  buildRowsRequest?: BuildRowsRequest<F>;

  canAppendRow?: (ctx: {
    request: FetchPageRequest<F>;
    visibleCount: number;
    totalCount: number | undefined;
  }) => boolean;
  // A write below this level changes values its rows show, such as a total
  // of its child rows (default true): the level fetches again after one.
  refetchOnChildWrite?: boolean;
  // A tree level's parent-key column.
  parentKeyField?: string;
  onObserverError?: (error: unknown) => void;
};

const STANDALONE_PATH: GridPath = rootPath("level");

// A level source on its own: the kernel over one REST adapter level. Inside
// `restGridDataSource` every level shares one data source, with one log and
// one commit in flight.
export function restLevelSource<F = unknown>(
  opts: RestLevelSourceOpts<F> & {
    refreshDelay?: number;
    refreshMaxWait?: number;
  },
): LevelDataSource {
  const level = restLevelAdapter(opts);
  const data = syncGridDataSource(
    {
      rootPath: STANDALONE_PATH,
      level: () => level,
      canHaveChildRows: () => false,
      ...(opts.refreshDelay !== undefined ? { refreshDelay: opts.refreshDelay } : {}),
      ...(opts.refreshMaxWait !== undefined ? { refreshMaxWait: opts.refreshMaxWait } : {}),
    },
    { ...(opts.onObserverError ? { onObserverError: opts.onObserverError } : {}) },
  );
  const source = data.rootSource();
  return {
    ...source,
    dispose() {
      data.dispose();
      source.dispose();
    },
  };
}

// The adapter level of a REST level: a fetch of the current request, the
// commit endpoint, and the query setters over the row query state.
export function restLevelAdapter<F = unknown>(opts: RestLevelSourceOpts<F>): AdapterLevel {
  const buildRowsRequest = opts.buildRowsRequest ?? identityRowsRequest<F>;
  const request = (): FetchPageRequest<F> => buildRowsRequest(opts.rowQuery.current());
  return {
    fetch(signal) {
      const req = request();
      let answer: Promise<FetchPageResponse>;
      try {
        answer = opts.fetchPage(req, signal);
      } catch (error) {
        answer = Promise.reject(error);
      }
      return { request: req, ...(req.sort ? { sort: req.sort } : {}), answer };
    },
    request,
    ...(opts.commit ? { commit: opts.commit } : {}),
    query: {
      sort: {
        current: () => opts.rowQuery.current().sort,
        set: (sort) => opts.rowQuery.setSortState(sort ? [...sort] : undefined),
      },
      filter: {
        current: () => opts.rowQuery.current().filter,
        set: (filter) => opts.rowQuery.setFilterState(filter as F | undefined),
      },
    },
    canAppendRow: (ctx) =>
      opts.canAppendRow?.({
        request: (ctx.request as FetchPageRequest<F> | undefined) ?? request(),
        visibleCount: ctx.visibleCount,
        totalCount: ctx.totalCount,
      }) ?? false,
    ...(opts.refetchOnChildWrite !== undefined ? { refetchOnChildWrite: opts.refetchOnChildWrite } : {}),
    ...(opts.parentKeyField !== undefined ? { parentKeyField: opts.parentKeyField } : {}),
  };
}

const REFUSED = Symbol("nuagrid.refused");
const UNKNOWN = Symbol("nuagrid.unknown");

// What a host function of `commitEach` returns to say the server said no.
export type Refused = { readonly [REFUSED]: true; readonly reason: unknown };
// What it returns to say it can't tell whether the server applied the op:
// a timeout, a network error, a 502 or 504.
export type Unknown = { readonly [UNKNOWN]: true; readonly reason: unknown };

export function refused(reason: unknown): Refused {
  return Object.freeze({ [REFUSED]: true as const, reason });
}

export function unknown(reason: unknown): Unknown {
  return Object.freeze({ [UNKNOWN]: true as const, reason });
}

function isRefused(v: unknown): v is Refused {
  return typeof v === "object" && v !== null && REFUSED in v;
}

function isUnknown(v: unknown): v is Unknown {
  return typeof v === "object" && v !== null && UNKNOWN in v;
}

// The endpoints `commitEach` saves a commit through, one call per op. A
// level without `insertNode` or `removeNode` refuses that op.
export type CommitEachEndpoints = {
  patchCell: (op: Extract<CommitOp, { kind: "set" }>) => Promise<WriteAnswer | Refused | Unknown>;
  insertNode?: (op: Extract<CommitOp, { kind: "insert" }>) => Promise<TreeNode | Refused | Unknown>;
  removeNode?: (op: Extract<CommitOp, { kind: "remove" }>) => Promise<void | WriteAnswer | Refused | Unknown>;
};

// Builds `commit` for a host that saves each change with its own call. The
// calls of one commit run together, and each op settles on its own. A host
// function states its op's outcome: its answer, `refused(reason)` or
// `unknown(reason)`. A throw is a refusal, with the error's message as the
// reason.
export function commitEach(endpoints: CommitEachEndpoints): CommitEndpoint {
  const { patchCell, insertNode, removeNode } = endpoints;
  const call = async (op: CommitOp): Promise<CommitResult> => {
    let value: unknown;
    try {
      switch (op.kind) {
        case "set":
          value = await patchCell(op);
          break;
        case "insert":
          if (!insertNode)
            throw new Error("commitEach: this level has no insertNode endpoint, so rows cannot be added");
          value = await insertNode(op);
          break;
        case "remove":
          if (!removeNode)
            throw new Error("commitEach: this level has no removeNode endpoint, so rows cannot be removed");
          value = await removeNode(op);
          break;
      }
    } catch (error) {
      return { status: "rejected", reason: error };
    }
    if (isRefused(value)) return { status: "rejected", reason: value.reason };
    if (isUnknown(value)) return { status: "unknown", reason: value.reason };
    return { status: "fulfilled", value: value as WriteAnswer | TreeNode | void };
  };
  return (ops) => Promise.all(ops.map(call));
}

function assertPageWindow(page: number, pageSize: number): void {
  assertIntegerAtLeast(page, "page", 0);
  assertIntegerAtLeast(pageSize, "pageSize", 1);
}

function identityRowsRequest<F>(query: RowQuery<F>): FetchPageRequest<F> {
  return query;
}
