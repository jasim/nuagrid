// Data plane — the fourth grid channel.
//
// A source owns loading, subscriptions, query commands, writes, reconciliation,
// and disposal for one `GridPath`. A source snapshot is deliberately smaller:
// it is only the row data that can be rendered now. Sort, filter, retry, and
// append decisions live on capabilities or on the host layer that owns them.
// Page numbers are not a grid-core concept; a table host can keep one-based
// route/API page state while a custom source can expose a different loading
// capability without changing the render contract.

import { rowKeyListsEqual, type ColId, type GridPath, type RowKey } from "../types/identity";
import type {
  FooterRow,
  PhantomRow,
  TreeNode,
} from "../types/level-row";
import type { SortDescriptor } from "../pipeline/types";
import type { SnapshotGrouping } from "../types/group";

export type LevelStatus = LoadPhase;

export type LevelSnapshot = {
  // Already filtered, sorted, and windowed for display by the source or host.
  // Consumers render these nodes as-is. If an application needs a different
  // query policy, it belongs in the source that publishes this array.
  readonly nodes: readonly TreeNode[];
  // Server-supplied or source-computed aggregates for this level.
  readonly footerRows?: readonly FooterRow[];
  // Tree levels (`LevelSchema.tree`) only: rows present only because a
  // descendant matched the source's filter. The grid styles them as context;
  // it still does not filter.
  readonly treeContextRowKeys?: readonly RowKey[];
  // Present when the source groups the level (`LevelQueryCapabilities.group`):
  // the grouped columns, outermost first, and the top groups in display
  // order, with their labels, counts, aggregates, and inner groups or rows.
  // The grid shows each group as a group row above its rows, and does not
  // recompute any of it. `nodes` then lists the rows of each group together,
  // in group order.
  readonly grouping?: SnapshotGrouping;
  // Cells whose last write is still being saved, was refused, or couldn't
  // be confirmed. Keyed by row key, then column id. The grid shows each
  // entry as the cell's `data-cell-write` attribute.
  readonly cellWrites?: ReadonlyMap<RowKey, ReadonlyMap<ColId, CellWriteState>>;
  // Rows whose remove was refused, or couldn't be confirmed while the last
  // fetch shows the row.
  readonly rowWrites?: ReadonlyMap<RowKey, RowWriteState>;
  // Names one subscription to the level's query. Two snapshots with the
  // same epoch are the same subscription with newer data; a new epoch is a
  // new subscription (a sort, filter, page or grouping change, or an
  // expand). The grid stamps it; an adapter never states one.
  readonly epoch: Epoch;
  // The level's drafts, in the order they were made: new rows that aren't
  // saved rows yet. A draft is a row of the draft kind until its insert is
  // answered, and then a data row under its saved key. A draft whose key a
  // loaded row holds says so (`PhantomRow.keyTaken`).
  readonly drafts?: readonly PhantomRow[];
  // What may be out of date because a write settled and the level hasn't
  // fetched since: the footer and group headers (`level`), and master rows
  // above a write in a detail level (`rows`).
  readonly updating?: Updating;
  // The sort of the request that brought these rows. Whatever describes the
  // rows on screen, such as a header's `aria-sort`, reads it: until a new
  // sort's rows land, the rows on screen are the old sort's.
  readonly sort?: readonly SortDescriptor[];
};

/**
 * Whether two snapshots hold the same parts apart from their nodes: each
 * part the same object, and the tree context keys the same keys, since a
 * source may build that list anew. It walks the parts the snapshots carry,
 * so a part added to `LevelSnapshot` is compared with no change here.
 */
export function snapshotPartsEqual(a: LevelSnapshot, b: LevelSnapshot): boolean {
  return partsIn(a, b) && partsIn(b, a);
}

// Whether every part of `a` but its nodes equals the same part of `b`.
function partsIn(a: LevelSnapshot, b: LevelSnapshot): boolean {
  for (const key of Object.keys(a) as (keyof LevelSnapshot)[]) {
    if (key === "nodes") continue;
    if (
      key === "treeContextRowKeys"
        ? !rowKeyListsEqual(a.treeContextRowKeys, b.treeContextRowKeys)
        : a[key] !== b[key]
    ) {
      return false;
    }
  }
  return true;
}

/** An opaque name for one subscription to a level's query. */
export type Epoch = number;

export type Updating = {
  readonly level: boolean;
  readonly rows: readonly RowKey[];
};

/**
 * The state of the last write to one cell. `pending` lasts until the source
 * settles the write. `rejected` lasts until the cell is edited again, so the
 * user can see which cell was not saved and why.
 */
export type CellWriteState =
  | { readonly kind: "pending" }
  | { readonly kind: "rejected"; readonly reason: string; readonly value: unknown }
  // A request whose answer was lost, and the last fetch shows the row with
  // another value. `value` is the user's; retry sends it again, keep
  // server value drops it.
  | { readonly kind: "unconfirmed"; readonly reason: string; readonly value: unknown };

/** The state of the last remove of a row the level shows. */
export type RowWriteState =
  | { readonly kind: "rejected"; readonly reason: string }
  | { readonly kind: "unconfirmed"; readonly reason: string };

/**
 * How the nodes of a ready state were made from the nodes of the state the
 * source published before it, when only some of them were replaced in place,
 * such as by a cell write. A ready state may carry one as `nodesChange`. A
 * state without it has its nodes rebuilt by the grid in full (validated,
 * copied and derived again), in time proportional to the level's rows; with
 * it, the grid updates only the replaced rows, keeps the level's row
 * sequence, and wakes only those rows' subscribers.
 *
 * `snapshot.nodes` was made from the list `from` by replacing the nodes at
 * the positions `at`:
 * - `from` is the very `snapshot.nodes` array of the state the source
 *   published before, and was frozen (`Object.freeze`) when the source
 *   published it, so that it cannot have changed since. Positions mean
 *   nothing against any other list.
 * - `snapshot.nodes` has the same length as `from`, and holds the very same
 *   node (`===`) at every position not in `at`.
 * - A replaced node keeps its row key and the value of every column not in
 *   `colIds`. Anything else on it (other cell values, its kind, rollup, child
 *   rows or child footer rows) may change.
 *
 * The grid follows the change only when `from` is the list it last read from
 * the source and the rest of the snapshot (footer rows, tree context row
 * keys, cell writes) is as it was; otherwise it rebuilds the level. It checks
 * every change it follows; one that breaks the rules above is reported as an
 * error (`onObserverError`) and the level is rebuilt.
 *
 * A wrapper that hands on its inner source's states keeps their changes.
 */
export type CellsChange = {
  readonly kind: "cells";
  readonly from: readonly TreeNode[];
  readonly at: readonly number[];
  readonly colIds: readonly ColId[];
};

// A level's load phase, stored beside its snapshot. Until the first load
// succeeds it is `initialLoading` or `initialError`. From then on it is
// `ready`, `refreshing`, or `refreshError`, and it never returns to an
// `initial*` phase while the level is open. Only starting a load, a landing
// and a failed load change it; a write never does. A loaded level may have
// zero rows.
export type LoadPhase =
  | "initialLoading"
  | "ready"
  | "refreshing"
  | "initialError"
  | "refreshError";

export type LevelSourceState = {
  readonly status: LoadPhase;
  readonly snapshot: LevelSnapshot;
  // The failure, in an error phase.
  readonly error?: Error;
  // How `snapshot.nodes` was made from the previous state's nodes, when
  // only some were replaced in place (`CellsChange`). Valid in any phase,
  // within one epoch.
  readonly nodesChange?: CellsChange;
};

export type LoadedLevelSourceState = LevelSourceState & {
  readonly status: "ready" | "refreshing" | "refreshError";
};

export function hasLoaded(
  state: LevelSourceState,
): state is LoadedLevelSourceState {
  switch (state.status) {
    case "initialLoading":
    case "initialError":
      return false;
    case "ready":
    case "refreshing":
    case "refreshError":
      return true;
  }
}

export type SourceLoadResult =
  // A source command promise resolves after the source has published the state
  // that the caller can observe through `state()` and subscriptions. The result
  // describes the data-source load only. It does not describe React rendering,
  // DOM focus, scroll position, URL state, or any host workflow that may run
  // after the load settles.
  | { readonly kind: "ready"; readonly state: LevelSourceState }
  | { readonly kind: "error"; readonly state: LevelSourceState }
  | { readonly kind: "unchanged"; readonly state: LevelSourceState }
  | { readonly kind: "superseded" }
  | { readonly kind: "disposed" };

export type CellChange = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
};

export type SortQueryCapability = {
  readonly current: () => readonly SortDescriptor[] | undefined;
  readonly set: (
    sort: readonly SortDescriptor[] | undefined,
  ) => Promise<SourceLoadResult>;
};

export type FilterQueryCapability<TFilter = unknown> = {
  readonly current: () => TFilter | undefined;
  readonly set: (filter: TFilter | undefined) => Promise<SourceLoadResult>;
};

/**
 * Grouping by columns, outermost first. `current` is `undefined` while the
 * level is not grouped; `set([])` and `set(undefined)` both ungroup. `set`
 * rejects a column the level does not have or one that is not groupable
 * (`ColumnSchema.groupable`), and leaves the grouping as it was.
 */
export type GroupQueryCapability = {
  readonly current: () => readonly ColId[] | undefined;
  readonly set: (by: readonly ColId[] | undefined) => Promise<SourceLoadResult>;
};

export type LevelQueryCapabilities = {
  readonly sort?: SortQueryCapability;
  readonly filter?: FilterQueryCapability<unknown>;
  readonly group?: GroupQueryCapability;
  // Fetches the level's current request. `newEpoch`: the host changed a
  // query it keeps outside the setters, so the rows are a new subscription.
  readonly refetch?: (opts?: { readonly newEpoch?: boolean }) => Promise<SourceLoadResult>;
};

// One cell edit: a set on a row, or a value written into a draft.
export type CellEdit = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
  // The row's values as the grid last showed them, for a row the level no
  // longer shows: context for the set.
  readonly row?: Readonly<Record<ColId, unknown>>;
};

// What became of one row of a remove.
export type RowRemoveOutcome = {
  readonly rowKey: RowKey;
  // `removed`: the server answered the remove, or the row was a draft that
  // never reached the server and was discarded. `refused`: the server said
  // no, with its reason.
  readonly outcome: "removed" | "refused";
  readonly reason?: string;
};

// The writes a level takes. Each is an input to the data source: it is
// shown at once, and goes to the server in the order the user made it.
export type LevelWrites = {
  // Sets cells of rows, or writes values into drafts that are unsent or
  // refused.
  readonly edit: (edits: readonly CellEdit[]) => void;
  // Removes rows, deepest row first. A draft no attempt of which may have
  // reached the server is discarded. Settles once every row's remove is
  // answered or refused.
  readonly remove: (rowKeys: readonly RowKey[]) => Promise<readonly RowRemoveOutcome[]>;
  // A new draft. `hostAdded`: the host asked for it, so it is in the log
  // blank or not.
  readonly addDraft: (
    node: TreeNode,
    opts?: { readonly atIndex?: number; readonly hostAdded?: boolean },
  ) => void;
  // Saves a draft with the values on screen. Resolves with the saved row
  // once its insert is answered (or a fetch shows its key); rejects when
  // the insert is refused, or marked "may have been saved".
  readonly saveDraft: (rowKey: RowKey) => Promise<TreeNode>;
  // Drops a draft, and the writes on it, sending nothing.
  readonly discardDraft: (rowKey: RowKey) => void;
  // On a cell or row marked "couldn't confirm": send the write again, or
  // drop it and keep what the server shows.
  readonly retry: (rowKey: RowKey, colId?: ColId) => void;
  readonly keepServerValue: (rowKey: RowKey, colId?: ColId) => void;
  // An editor is open at the level: it holds the level's refresh.
  readonly editorOpen: (open: boolean) => void;
  // Whether a new row can be appended to the rows on screen.
  readonly canAppendRow: () => boolean;
};

export type LevelDataSource = {
  readonly state: () => LevelSourceState;
  // Subscribe to source state transitions. The callback receives no payload;
  // consumers re-read `state()` after it fires. A callback must run only after
  // the source has made the new state visible through `state()`. A ready
  // state may say how its nodes came from the previous state's
  // (`nodesChange`, `CellsChange`), so the grid updates only the rows that
  // changed.
  readonly subscribe: (fn: () => void) => () => void;
  readonly dispose: () => void;

  readonly query?: LevelQueryCapabilities;
  readonly write?: LevelWrites;
};

// Host-facing source view returned by `GridRuntime.sourceFor`. It preserves
// read/query/reconcile access while hiding write verbs, so all mutations flow
// through runtime methods. There is one view per registered level source:
// `state`, `subscribe` and every `query` function keep their identity until
// the source is replaced or disposed.
export type RuntimeLevelDataSource = {
  readonly state: () => LevelSourceState;
  readonly subscribe: (fn: () => void) => () => void;
  readonly query?: LevelQueryCapabilities;
  readonly canWrite: boolean;
};

// The hierarchical seam — produces a fresh `LevelDataSource` for each
// expanded child. The runtime owns lifecycle and caching; the source must
// NOT hand out a level source it returned before (it may keep them to tell
// them their rows changed).
export type GridDataSource = {
  readonly rootSource: () => LevelDataSource;
  // Returns a fresh `LevelDataSource` for a child level rooted at
  // (parentPath, parentRowKey, childLevelName) on every call. The runtime's
  // registry guards against double-resolve. The level source shows the
  // level's current rows, including writes made through an earlier level
  // source for the same path, for the grid source's lifetime.
  readonly resolveChild: (
    parentPath: GridPath,
    parentRowKey: RowKey,
    childLevelName: string,
  ) => LevelDataSource;
  // Whether the child level `childLevelName` of the row `node` of the level
  // at `parentPath` can hold rows. False only when the source knows that
  // level has no rows and can never gain one, such as a read-only level
  // without children for this row; a source that learns its child rows by
  // fetching them answers true. A row expands when any of its child levels
  // can hold rows. Answer from `node` and the source's configuration only:
  // the grid asks again when a snapshot of the level replaces the node, and
  // then registers or releases that row's child levels.
  readonly canHaveChildRows: (
    parentPath: GridPath,
    node: TreeNode,
    childLevelName: string,
  ) => boolean;
  // Whether disposing the data source now would drop something the user is
  // waiting for or can still act on.
  readonly hasUnsavedWork?: () => boolean;
  // What the host is told about a write: saved, or failed.
  readonly onWrite?: (fn: (event: WriteEvent) => void) => () => void;
  // A draft's key became its saved key: told before the levels publish the
  // saved row, so the grid moves the cursor and an open edit with it.
  readonly onRename?: (
    fn: (path: GridPath, from: RowKey, to: RowKey) => void,
  ) => () => void;
  readonly dispose: () => void;
};

// What the host is told about a write. `saved`: the write became answered,
// by the server's answer, a fetch that confirms it, or a fetch that shows a
// new row's key. `failed`: it got a mark that asks the user to act.
export type WriteEvent =
  | {
      readonly kind: "saved";
      readonly path: GridPath;
      readonly op: CommitOp;
      // A set: the value the server holds. An insert: the saved row, under
      // its saved key.
      readonly value?: unknown;
      readonly node?: TreeNode;
      // An insert: the draft's key, which the saved key may differ from.
      readonly draftKey?: RowKey;
    }
  | {
      readonly kind: "failed";
      readonly path: GridPath;
      readonly op: CommitOp;
      readonly mark: "rejected" | "unconfirmed" | "mayHaveBeenSaved";
      readonly reason: string;
    };

// REST request / response shapes consumed by `restLevelSource`. Declared
// here so the data module's type surface is self-contained.
//
// `FetchPageRequest<F>` is the host's wire shape. `filter: F` round-trips
// from the host's `query()` callback to its `fetchPage(req)` callback
// without inspection; nothing between those two points reads it. Commit ops
// (`CommitOp`) describe changes to rows, not filter state, and need no
// parameterization: they are unaffected by the host's filter grammar.

export type FetchPageRequest<F = unknown> = {
  readonly sort?: readonly SortDescriptor[];
  readonly filter?: F;
  readonly page: number;
  readonly pageSize: number;
};

export type FetchPageResponse = {
  // Already shaped by the endpoint for display.
  readonly nodes: readonly TreeNode[];
  readonly totalCount?: number;
  readonly footerRows?: readonly FooterRow[];
  // See `LevelSnapshot.treeContextRowKeys`.
  readonly treeContextRowKeys?: readonly RowKey[];
};

// One change of a commit:
// - `set`: a cell's new value. `row` is the row as the grid showed it when
//   the change was made, with the new value and any other unsaved values in
//   it. The op may be sent a round trip later, after another commit's
//   answer reported newer values for the row.
// - `insert`: a new row, at `atIndex` of the level's rows or at the end.
// - `remove`: a row to delete.
export type CommitOp =
  | {
      readonly kind: "set";
      readonly rowKey: RowKey;
      readonly colId: ColId;
      readonly value: unknown;
      readonly row: Readonly<Record<ColId, unknown>>;
    }
  | {
      readonly kind: "insert";
      readonly node: TreeNode;
      readonly atIndex?: number;
    }
  | { readonly kind: "remove"; readonly rowKey: RowKey };

// The server's answer to an op. A set's `values` are the values the server
// holds for the row, when it reports any: a set that leaves out the edited
// column, or no `values`, settled at the submitted value. Any answer may
// restate the level's footer rows and the parent row's values, which the
// grid shows at once, before the refresh that follows the write.
export type WriteAnswer = {
  readonly values?: Readonly<Record<ColId, unknown>>;
  readonly footerRows?: readonly FooterRow[];
  readonly parentValues?: Readonly<Record<ColId, unknown>>;
};

// The answer to an insert: the saved row, under its saved key, which may
// differ from the draft's. Or a `WriteAnswer` carrying it as `node`.
export type InsertAnswer = TreeNode | (WriteAnswer & { readonly node: TreeNode });

// The result of each op of a commit, in op order:
// - fulfilled: answered. A `WriteAnswer` for a set, the saved row for an
//   insert, nothing (or a `WriteAnswer`) for a remove.
// - rejected: refused. The server said no, with its reason shown verbatim.
// - unknown: the grid can't tell whether the server applied the op (a
//   timeout, a network error, a 502 or 504).
export type CommitResult =
  | { readonly status: "fulfilled"; readonly value?: WriteAnswer | InsertAnswer | void }
  | { readonly status: "rejected"; readonly reason: unknown }
  | { readonly status: "unknown"; readonly reason: unknown };

// Saves the ops of one commit, such as in one server transaction, or with
// one request per op (`commitEach`). The ops may be applied in any order,
// or at once. To refuse a commit, an endpoint returns a rejected result for
// each op: a promise that rejects or throws, or the wrong number of results,
// makes every op unknown. An endpoint may answer at once, without a promise.
export type CommitEndpoint = (
  ops: readonly CommitOp[],
) => readonly CommitResult[] | Promise<readonly CommitResult[]>;

// ------------------------------------------------------------- adapters

// What a fetch brought: the rows, already shaped for display, and what
// describes them.
export type FetchAnswer = {
  readonly nodes: readonly TreeNode[];
  // How `nodes` was made from the nodes of the adapter's previous answer for
  // the level, when only some rows were replaced in place (`CellsChange`).
  // The grid then checks only the replaced rows, and the level publishes the
  // change as a "cells" change across the landing.
  readonly change?: CellsChange;
  readonly footerRows?: readonly FooterRow[];
  readonly treeContextRowKeys?: readonly RowKey[];
  readonly grouping?: SnapshotGrouping;
  readonly totalCount?: number;
};

// One fetch: the request it was sent for, and its answer, or a promise of
// it. Each fetch is a new request, sent when the fetch is called (Fetches
// are fresh). `signal` aborts when a newer fetch replaces it.
export type AdapterFetch = {
  readonly request: unknown;
  // The sort the request carries, when it carries one.
  readonly sort?: readonly SortDescriptor[];
  readonly answer: FetchAnswer | Promise<FetchAnswer>;
};

// A query setter changes the level's query state only. "changed" starts a
// new subscription, which the grid fetches.
export type QueryChange = "changed" | "unchanged";

export type AdapterQuery = {
  readonly sort?: {
    readonly current: () => readonly SortDescriptor[] | undefined;
    readonly set: (sort: readonly SortDescriptor[] | undefined) => QueryChange;
  };
  readonly filter?: {
    readonly current: () => unknown;
    readonly set: (filter: unknown) => QueryChange;
  };
  readonly group?: {
    readonly current: () => readonly ColId[] | undefined;
    readonly set: (by: readonly ColId[] | undefined) => QueryChange;
  };
};

// The adapter's side of one level path.
export type AdapterLevel = {
  readonly fetch: (signal: AbortSignal) => AdapterFetch;
  // The request a fetch would send now. A refetch whose request differs
  // from the rows' own, such as after a page turn the host made in its query
  // state, is a new subscription.
  readonly request?: () => unknown;
  // Present when the level can be written.
  readonly commit?: CommitEndpoint;
  readonly query?: AdapterQuery;
  // Whether a row can be appended to the rows a request brought.
  readonly canAppendRow?: (ctx: {
    readonly request: unknown;
    readonly visibleCount: number;
    readonly totalCount: number | undefined;
  }) => boolean;
  // A write below this level changes its rows' values (default true). A
  // level with no columns derived from the rows below opts out.
  readonly refetchOnChildWrite?: boolean;
  // A tree level's parent-key column.
  readonly parentKeyField?: ColId;
  readonly dispose?: () => void;
};

// What the host's resolveUnknown found for an op whose answer was lost.
export type Resolution =
  | { readonly kind: "applied"; readonly answer?: WriteAnswer | InsertAnswer }
  | { readonly kind: "notApplied"; readonly reason?: unknown }
  | { readonly kind: "stillUnknown" };

// The code between the grid and the rows. The grid calls it to fetch a
// level's rows and to commit writes; one data source (`syncGridDataSource`)
// is the kernel over one adapter.
//
// The adapter's obligations: a commit completes (it fulfils, rejects or
// throws); each fetch is a fresh request; an insert's answer carries the
// saved row's key; and `makeRowKey` keys are unique across clients.
export type GridAdapter = {
  // The path of the root level.
  readonly rootPath: GridPath;
  // The level at `path`, with the keys of the rows above it in the path.
  // Called when a level opens, and to commit to a path whose level isn't
  // open (such as one renamed to a saved key).
  readonly level: (path: GridPath) => AdapterLevel;
  readonly canHaveChildRows: (
    parentPath: GridPath,
    node: TreeNode,
    childLevelName: string,
  ) => boolean;
  // How long a level waits, after its writes go quiet, to fetch again
  // (default 5000 ms), and at most after it fell behind (default 30000 ms).
  readonly refreshDelay?: number;
  readonly refreshMaxWait?: number;
  // A host that can check an op whose answer was lost, in place of a fetch.
  readonly resolveUnknown?: (
    ops: readonly { readonly path: GridPath; readonly op: CommitOp }[],
  ) => readonly Resolution[] | Promise<readonly Resolution[]>;
  // The adapter says the rows at a path changed outside the grid. The grid
  // fetches that path.
  readonly onRowsChanged?: (notify: (path: GridPath) => void) => () => void;
  readonly dispose?: () => void;
};
