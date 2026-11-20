// REST-backed `LevelDataSource`. The server owns the data; this source is
// the optimistic-edit + snapshot machinery that bridges it to the grid.
//
// Lifecycle: construction kicks off an initial `fetchPage`. The first state is
// `initialLoading`; on resolve the source flips to `ready`, and on reject to
// `initialError` with the host's error verbatim (project policy: never
// interpret backend errors). Once a committed snapshot exists, refetches publish
// `refreshing` with the previous snapshot still renderable, then settle to
// `ready` or `refreshError`.
//
// Query mechanics: the endpoint owns shaping for REST rows. Sort/filter query
// capabilities update row-query state and refetch; the source publishes the
// rows returned by the endpoint without local sort, filter, or window stages.
//
// Rows. The source keeps two things: confirmed rows, which are the rows of
// the last fetch with every value the server has reported since written into
// them, and pending edits, which are the values typed into cells whose write
// is still in flight. They are combined in one place,
// `requireDisplayedColumns`: confirmed values with pending values on top. A
// fetch replaces confirmed rows only, so it never overwrites an in-flight
// edit, and a rejected write only removes its pending edit, so the cell shows
// the confirmed value again.
//
// In-flight ordering. Two cancellation primitives:
//   * `fetchToken` — bumped on every refetch. Stale fetch resolutions are
//     discarded (resolution-by-discard). This handles refetches triggered
//     by query capability setters and explicit `refetch()`. Only these
//     commands supersede an awaited load.
//   * `fetchStale` — set when a server value is written into confirmed rows
//     while a fetch is in flight, because the fetch's result may predate the
//     write. A stale result is discarded and the same request is sent again,
//     under the same token, so the caller awaiting the load receives the
//     result of the repeated fetch. A fetch the source needs for itself (a
//     reload or a contract violation) marks the fetch in flight stale rather
//     than starting a new one.
//   * The pending edit of a cell — replaced per change. The same cell
//     edited twice supersedes the first write: its response still writes
//     the server's values into confirmed rows, but only the latest edit
//     emits a reconcile event. Different cells of the same row run
//     independently. No internal retry, no queue. A failed write does not
//     flip the `LevelSourceState` to an error variant — those variants are
//     reserved for level-wide fetch failures, not per-cell write outcomes.
//
// Writes. `applyChanges` is the one write path, and every batch goes to
// `patchCells`. Only the server can make a batch atomic, so the source shows
// each change's own outcome.
//
// Edit-verb wiring. If the host supplies any edit endpoint, it must supply
// `patchCells`, `insertNode` and `removeNode` — partial-write surfaces are a footgun. Construction throws
// synchronously when the set is incomplete. If none are supplied, the source
// omits the write capability.
//
// `PatchCellResponse` may confirm one value, patch the row, replace the row,
// or request a reload. The value for the edited cell drives the reconcile
// event; row patch/replacement responses can update sibling cells before the
// host sees `agreed` or `diverged`. After a reload, the edit stays pending
// until the next published fetch, whose value for the cell settles it.

import { assertBoundedInteger } from "@sapporta/shared/validation";
import type { ColId, RowKey } from "../../types/identity";
import type { FooterRow, TreeNode } from "../../types/level-row";
import type { SortDescriptor } from "../../pipeline/types";
import {
  assertTreeNodeCanBeInserted,
  assertUniqueTreeNodeRowKeys,
  rowKeyOfTreeNode,
} from "../../row-identity";
import { createObserverList } from "../../observer-notification";
import {
  createStructuralSnapshotCache,
  snapshotFooterRows,
  snapshotTreeNode,
  snapshotTreeNodes,
} from "../immutable-snapshot";
import type {
  FetchPageRequest,
  FetchPageResponse,
  InsertNodeRequest,
  LevelDataSource,
  LevelQueryCapabilities,
  CellWriteState,
  LevelSnapshot,
  LevelSourceState,
  PatchCellRequest,
  PatchCellResponse,
  ReconcileEvent,
  RemoveNodeRequest,
  SourceLoadResult,
  WriteCapability,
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

// A value typed into a cell whose write is in flight. The object itself is
// the supersession key: a later edit of the same cell replaces it.
type PendingEdit = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
  // The value shown immediately before the edit, reported in events.
  readonly priorValue: unknown;
};

const PENDING_WRITE: CellWriteState = Object.freeze({ kind: "pending" });

export type RestLevelSourceOpts<F = unknown> = {
  fetchPage: (req: FetchPageRequest<F>) => Promise<FetchPageResponse>;
  // Saves the cells of one batch, such as in one server transaction, or with
  // one request per cell: `Promise.allSettled(requests.map(patchCell))`. The
  // result holds one settled result per request, in request order. A
  // transactional endpoint rejects the whole promise when the transaction
  // fails, and every change is then rejected.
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

export function restLevelSource<F = unknown>(
  opts: RestLevelSourceOpts<F>,
): LevelDataSource {
  // `patchCells` makes a source writable. `insertNode` and `removeNode` are
  // optional on top of it, so a grid that only edits cells needs no row
  // endpoints. Both row endpoints and `canAppendRow` build on cell writes,
  // and a new row needs `insertNode` to be saved.
  const writable = opts.patchCells !== undefined;
  if (!writable && (opts.insertNode || opts.removeNode)) {
    throw new Error(
      "restLevelSource: insertNode and removeNode require patchCells, because rows that can be added or removed must also be editable",
    );
  }
  if (opts.canAppendRow && !opts.insertNode) {
    throw new Error(
      "restLevelSource: canAppendRow requires insertNode, because an appended row is saved through insertNode",
    );
  }

  const buildRowsRequest = opts.buildRowsRequest ?? identityRowsRequest<F>;

  const structuralSnapshots = createStructuralSnapshotCache();
  let confirmedNodes: readonly TreeNode[] = Object.freeze([]);
  let footerRows: readonly FooterRow[] | undefined;
  let treeContextRowKeys: readonly RowKey[] | undefined;
  let totalCount: number | undefined;
  // `displayRequest` is the effective request that describes the visible
  // request. It includes host query values plus whatever `buildRowsRequest`
  // adds, such as fixed filters, parent constraints, and defaults.
  let displayRequest: FetchPageRequest<F> | undefined;

  let cachedSnapshot: LevelSnapshot | null = null;
  let committedSnapshot: LevelSnapshot | null = null;
  let currentState: LevelSourceState | null = null;
  let fetchToken = 0;
  let fetchInFlight = false;
  let fetchStale = false;
  let pendingLoad: {
    token: number;
    resolve: (result: SourceLoadResult) => void;
  } | null = null;

  // The pending edit of each cell. A later edit of the same cell replaces the
  // entry, so only the latest edit's outcome emits a reconcile event.
  const pendingEdits = new Map<RowKey, Map<ColId, PendingEdit>>();
  // Edits whose `patchCell` answered `reload`. The next published fetch
  // settles them.
  const editsAwaitingReload = new Set<PendingEdit>();
  // Cells whose last write was rejected, with the reason. An entry stays
  // until the cell is edited again.
  const rejectedCells = new Map<RowKey, Map<ColId, CellWriteState>>();

  const subscribers = createObserverList<[]>(opts.onObserverError);
  const reconcileSubscribers = createObserverList<[ReconcileEvent]>(
    opts.onObserverError,
  );
  let disposed = false;

  function buildSnapshot(): LevelSnapshot {
    const cellWrites = buildCellWrites();
    return Object.freeze({
      nodes: displayedNodes(),
      ...(footerRows ? { footerRows } : {}),
      ...(treeContextRowKeys ? { treeContextRowKeys } : {}),
      ...(cellWrites ? { cellWrites } : {}),
    });
  }

  function buildCellWrites(): LevelSnapshot["cellWrites"] {
    if (pendingEdits.size === 0 && rejectedCells.size === 0) return undefined;
    const byRow = new Map<RowKey, Map<ColId, CellWriteState>>();
    for (const [rowKey, perRow] of rejectedCells) {
      byRow.set(rowKey, new Map(perRow));
    }
    for (const [rowKey, perRow] of pendingEdits) {
      let states = byRow.get(rowKey);
      if (!states) {
        states = new Map();
        byRow.set(rowKey, states);
      }
      for (const colId of perRow.keys()) states.set(colId, PENDING_WRITE);
    }
    return byRow;
  }

  function setRejectedCell(rowKey: RowKey, colId: ColId, reason: string) {
    let perRow = rejectedCells.get(rowKey);
    if (!perRow) {
      perRow = new Map();
      rejectedCells.set(rowKey, perRow);
    }
    perRow.set(colId, Object.freeze({ kind: "rejected", reason }));
    invalidate();
  }

  function clearRejectedCell(rowKey: RowKey, colId: ColId) {
    const perRow = rejectedCells.get(rowKey);
    if (!perRow?.delete(colId)) return;
    if (perRow.size === 0) rejectedCells.delete(rowKey);
    invalidate();
  }

  // Confirmed rows keep their identity while no edit is pending.
  function displayedNodes(): readonly TreeNode[] {
    if (pendingEdits.size === 0) return confirmedNodes;
    return Object.freeze(
      confirmedNodes.map((node) =>
        pendingEdits.has(node.rowKey)
          ? snapshotTreeNode(
              { ...node, columns: displayedColumns(node) },
              structuralSnapshots,
            )
          : node,
      ),
    );
  }

  function snapshot(): LevelSnapshot {
    if (cachedSnapshot === null) cachedSnapshot = buildSnapshot();
    return cachedSnapshot;
  }

  function request(): FetchPageRequest<F> {
    return buildRowsRequest(opts.rowQuery.current());
  }

  function state(): LevelSourceState {
    if (!currentState) {
      currentState = Object.freeze({
        status: "initialLoading",
        snapshot: snapshot(),
      });
    }
    return currentState;
  }

  function invalidate(): void {
    cachedSnapshot = null;
  }

  function notify(): void {
    if (disposed) return;
    subscribers.notify();
  }

  function emit(): void {
    notify();
  }

  function publishReady(): Extract<LevelSourceState, { status: "ready" }> {
    invalidate();
    const next = snapshot();
    committedSnapshot = next;
    currentState = Object.freeze({ status: "ready", snapshot: next });
    emit();
    return currentState;
  }

  function publishDataMutation(): void {
    invalidate();
    const next = snapshot();
    committedSnapshot = next;
    const cur = currentState;
    if (cur?.status === "refreshing") {
      currentState = Object.freeze({
        ...cur,
        snapshot: next,
        previous: next,
      });
    } else if (cur?.status === "refreshError") {
      currentState = Object.freeze({
        ...cur,
        snapshot: next,
        previous: next,
      });
    } else {
      currentState = Object.freeze({ status: "ready", snapshot: next });
    }
    emit();
  }

  function emitReconcile(event: ReconcileEvent): void {
    if (disposed) return;
    reconcileSubscribers.notify(event);
  }

  function findConfirmedIdx(rowKey: RowKey): number {
    for (let i = 0; i < confirmedNodes.length; i++) {
      if (confirmedNodes[i].rowKey === rowKey) return i;
    }
    return -1;
  }

  // The one place where confirmed rows and pending edits are combined: a
  // row's confirmed values with its pending edits on top.
  function displayedColumns(
    confirmed: TreeNode,
  ): Readonly<Record<ColId, unknown>> {
    const edits = pendingEdits.get(confirmed.rowKey);
    if (!edits) return confirmed.columns;
    const columns = { ...confirmed.columns };
    for (const edit of edits.values()) columns[edit.colId] = edit.value;
    return columns;
  }

  function requireDisplayedColumns(
    rowKey: RowKey,
  ): Readonly<Record<ColId, unknown>> {
    const idx = findConfirmedIdx(rowKey);
    if (idx < 0) {
      throw new Error(`restLevelSource: no node with rowKey '${rowKey}'`);
    }
    return displayedColumns(confirmedNodes[idx]);
  }

  // The one function that writes server values into confirmed rows. A fetch
  // in flight may have read the rows before this write, so it is marked
  // stale and sent again when it returns.
  function writeConfirmedNode(idx: number, node: TreeNode): void {
    const next = confirmedNodes.slice();
    next[idx] = snapshotTreeNode(node, structuralSnapshots);
    assertUniqueTreeNodeRowKeys(next, "restLevelSource.patchCell response");
    confirmedNodes = Object.freeze(next);
    invalidate();
    if (fetchInFlight) fetchStale = true;
  }

  // A fetch the source needs for itself, such as after a contract violation.
  // It never supersedes a load a caller awaits: a fetch in flight is marked
  // stale and sent again instead.
  function requestFreshFetch(): void {
    if (fetchInFlight) fetchStale = true;
    else void refetch();
  }

  function addPendingEdit(
    rowKey: RowKey,
    colId: ColId,
    value: unknown,
    priorValue: unknown,
  ): PendingEdit {
    let perRow = pendingEdits.get(rowKey);
    if (!perRow) {
      perRow = new Map();
      pendingEdits.set(rowKey, perRow);
    }
    const edit: PendingEdit = Object.freeze({
      rowKey,
      colId,
      value,
      priorValue,
    });
    perRow.set(colId, edit);
    clearRejectedCell(rowKey, colId);
    invalidate();
    return edit;
  }

  function isPendingEditCurrent(edit: PendingEdit): boolean {
    return pendingEdits.get(edit.rowKey)?.get(edit.colId) === edit;
  }

  // Removes the edit if no later edit of the same cell has replaced it.
  // Returns whether it did, which is whether the edit may emit an event.
  function removePendingEdit(edit: PendingEdit): boolean {
    if (!isPendingEditCurrent(edit)) return false;
    const perRow = pendingEdits.get(edit.rowKey)!;
    perRow.delete(edit.colId);
    if (perRow.size === 0) pendingEdits.delete(edit.rowKey);
    invalidate();
    return true;
  }

  function reasonOf(err: unknown): string {
    if (err instanceof Error) return err.message;
    if (err === null || err === undefined) return "";
    return String(err);
  }

  function resolvePendingLoad(result: SourceLoadResult): void {
    if (!pendingLoad) return;
    pendingLoad.resolve(result);
    pendingLoad = null;
  }

  function resolveCurrentLoad(token: number, result: SourceLoadResult): void {
    if (pendingLoad?.token !== token) return;
    pendingLoad.resolve(result);
    pendingLoad = null;
  }

  function publishLoadError(
    err: unknown,
    req: FetchPageRequest<F>,
  ): Extract<LevelSourceState, { status: "initialError" | "refreshError" }> {
    void req;
    const error = err instanceof Error ? err : new Error(reasonOf(err));
    invalidate();
    const display = snapshot();
    if (committedSnapshot) {
      currentState = Object.freeze({
        status: "refreshError",
        snapshot: display,
        previous: committedSnapshot,
        error,
      });
    } else {
      currentState = Object.freeze({
        status: "initialError",
        snapshot: display,
        error,
      });
    }
    emit();
    return currentState;
  }

  function refetch(): Promise<SourceLoadResult> {
    // A caller may await a page turn, refresh button, or sort command. Starting
    // a load settles any in-flight awaited operation as `superseded`; user
    // workflows wait only for the load whose token can still publish state.
    resolvePendingLoad({ kind: "superseded" });
    const myToken = ++fetchToken;
    const req = request();
    displayRequest = req;
    invalidate();
    const display = snapshot();
    if (committedSnapshot) {
      currentState = Object.freeze({
        status: "refreshing",
        snapshot: display,
        previous: committedSnapshot,
      });
    } else {
      currentState = Object.freeze({
        status: "initialLoading",
        snapshot: display,
      });
    }
    emit();
    // Subscribers observe `initialLoading` or `refreshing` before the promise
    // is returned. React hooks that subscribe to source state can render loading
    // chrome in the same turn in which the caller receives the load promise.
    const promise = new Promise<SourceLoadResult>((resolve) => {
      pendingLoad = { token: myToken, resolve };
    });
    runFetch(myToken, req);
    return promise;
  }

  // Sends one request for the load `myToken`. A result that a server write
  // made stale is discarded, and the same request is sent again.
  function runFetch(myToken: number, req: FetchPageRequest<F>): void {
    fetchInFlight = true;
    fetchStale = false;
    // Invoke directly — `fetchPage` returns a Promise synchronously; tests
    // and the runtime expect the host call to land before the next
    // microtask, not after a wrapping `Promise.resolve()`.
    let fetchPromise: Promise<FetchPageResponse>;
    try {
      fetchPromise = opts.fetchPage(req);
    } catch (err) {
      if (!disposed && myToken === fetchToken) {
        fetchInFlight = false;
        const errorState = publishLoadError(err, req);
        resolveCurrentLoad(myToken, { kind: "error", state: errorState });
      }
      return;
    }
    fetchPromise.then(
      (res) => {
        if (disposed || myToken !== fetchToken) return;
        if (fetchStale) {
          runFetch(myToken, req);
          return;
        }
        fetchInFlight = false;
        try {
          const fetchedNodes = res.nodes;
          assertUniqueTreeNodeRowKeys(
            fetchedNodes,
            "restLevelSource.fetchPage response",
          );
          confirmedNodes = snapshotTreeNodes(fetchedNodes, structuralSnapshots);
          footerRows = res.footerRows
            ? snapshotFooterRows(res.footerRows, structuralSnapshots)
            : undefined;
          treeContextRowKeys = res.treeContextRowKeys
            ? Object.freeze([...res.treeContextRowKeys])
            : undefined;
          totalCount = res.totalCount;
          const reloaded = takeEditsAwaitingReload();
          const readyState = publishReady();
          for (const edit of reloaded) settleReloadedEdit(edit);
          resolveCurrentLoad(myToken, { kind: "ready", state: readyState });
        } catch (error) {
          const errorState = publishLoadError(error, req);
          resolveCurrentLoad(myToken, { kind: "error", state: errorState });
        }
      },
      (err) => {
        if (disposed || myToken !== fetchToken) return;
        if (fetchStale) {
          runFetch(myToken, req);
          return;
        }
        fetchInFlight = false;
        const errorState = publishLoadError(err, req);
        resolveCurrentLoad(myToken, { kind: "error", state: errorState });
      },
    );
  }

  // Initial fetch — every REST source starts in `loading`.
  void refetch();

  function unchangedResult(): Promise<SourceLoadResult> {
    return Promise.resolve({ kind: "unchanged", state: state() });
  }

  const query: LevelQueryCapabilities = {
    sort: {
      current: () => opts.rowQuery.current().sort,
      set: (sort) => {
        const changed = opts.rowQuery.setSortState(
          sort ? [...sort] : undefined,
        );
        return changed === "changed" ? refetch() : unchangedResult();
      },
    },
    filter: {
      current: () => opts.rowQuery.current().filter,
      set: (filter) => {
        const next = filter as F | undefined;
        const changed = opts.rowQuery.setFilterState(next);
        return changed === "changed" ? refetch() : unchangedResult();
      },
    },
    refetch,
  };

  const read: LevelDataSource = {
    state,
    subscribe(fn) {
      return subscribers.subscribe(fn);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      // Disposal is observable to awaiting callers. Tokens prevent late network
      // callbacks from publishing rows or errors after subscribers are cleared.
      fetchToken++;
      resolvePendingLoad({ kind: "disposed" });
      pendingEdits.clear();
      editsAwaitingReload.clear();
      rejectedCells.clear();
      subscribers.clear();
      reconcileSubscribers.clear();
    },
    query,
  };

  if (!writable) return read;

  // Shows the typed value at once and returns the pending edit that carries
  // it until the write settles.
  function beginEdit(
    rowKey: RowKey,
    colId: ColId,
    value: unknown,
  ): PendingEdit {
    const priorValue = requireDisplayedColumns(rowKey)[colId];
    return addPendingEdit(rowKey, colId, value, priorValue);
  }

  function patchRequest(edit: PendingEdit): PatchCellRequest {
    return {
      rowKey: edit.rowKey,
      colId: edit.colId,
      value: edit.value,
      row: { ...requireDisplayedColumns(edit.rowKey) },
    };
  }

  // The one way a write is rejected. The pending edit is removed, so the
  // cell shows the confirmed value again; nothing has to be restored. A
  // superseded edit emits nothing.
  function rejectWrite(edit: PendingEdit, reason: string): void {
    if (!removePendingEdit(edit)) return;
    setRejectedCell(edit.rowKey, edit.colId, reason);
    publishDataMutation();
    emitReconcile({
      kind: "rejected",
      rowKey: edit.rowKey,
      colId: edit.colId,
      optimisticValue: edit.value,
      reason,
      priorValue: edit.priorValue,
    });
  }

  // A response that breaks the `patchCell` contract does not mean the server
  // refused the value; it has probably stored it. The edit is rejected with
  // the contract violation, and a fresh fetch shows what the server holds.
  function rejectContractViolation(edit: PendingEdit, reason: string): void {
    rejectWrite(edit, reason);
    requestFreshFetch();
  }

  // Settles an edit after its server values were written into confirmed
  // rows. A superseded edit publishes those values and emits nothing.
  function settleEdit(edit: PendingEdit, authoritativeValue: unknown): void {
    const current = removePendingEdit(edit);
    publishDataMutation();
    if (!current) return;
    emitPatchReconcile(edit, authoritativeValue);
  }

  function applyPatchCellResponse(
    edit: PendingEdit,
    res: PatchCellResponse,
  ): void {
    if (!res || typeof res !== "object") {
      rejectContractViolation(edit, "patchCell response missing result object");
      return;
    }

    switch (res.kind) {
      case "value":
        applyAuthoritativeValue(edit, res.value);
        return;
      case "patch":
        applyAuthoritativePatch(edit, res.patch);
        return;
      case "row":
        applyAuthoritativeRow(edit, res.node);
        return;
      case "reload":
        // The edit stays pending until the next published fetch settles it.
        if (isPendingEditCurrent(edit)) editsAwaitingReload.add(edit);
        requestFreshFetch();
        return;
    }
  }

  // Removes the current edits that wait for a reload from the pending edits,
  // so the snapshot about to be published shows the refetched values.
  function takeEditsAwaitingReload(): readonly PendingEdit[] {
    const current = [...editsAwaitingReload].filter(isPendingEditCurrent);
    editsAwaitingReload.clear();
    for (const edit of current) removePendingEdit(edit);
    return current;
  }

  // A row that left the page gives nothing to compare; the server accepted
  // the write, so the edit is agreed.
  function settleReloadedEdit(edit: PendingEdit): void {
    const idx = findConfirmedIdx(edit.rowKey);
    emitPatchReconcile(
      edit,
      idx >= 0 ? confirmedNodes[idx].columns[edit.colId] : edit.value,
    );
  }

  function applyAuthoritativeValue(
    edit: PendingEdit,
    authoritativeValue: unknown,
  ): void {
    const idx = findConfirmedIdx(edit.rowKey);
    if (idx >= 0) {
      const node = confirmedNodes[idx];
      writeConfirmedNode(idx, {
        ...node,
        columns: { ...node.columns, [edit.colId]: authoritativeValue },
      });
    }
    settleEdit(edit, authoritativeValue);
  }

  function applyAuthoritativePatch(
    edit: PendingEdit,
    patch: Readonly<Record<ColId, unknown>>,
  ): void {
    // A patch that omits the edited column means the server stored the
    // submitted value (see `PatchCellResponse`).
    const columns = { [edit.colId]: edit.value, ...patch };
    const idx = findConfirmedIdx(edit.rowKey);
    if (idx >= 0) {
      const node = confirmedNodes[idx];
      writeConfirmedNode(idx, {
        ...node,
        columns: { ...node.columns, ...columns },
      });
    }
    settleEdit(edit, columns[edit.colId]);
  }

  function applyAuthoritativeRow(edit: PendingEdit, node: TreeNode): void {
    const idx = findConfirmedIdx(edit.rowKey);
    if (idx >= 0) {
      try {
        const authoritativeRowKey = rowKeyOfTreeNode(
          node,
          "restLevelSource.patchCell row response",
        );
        if (authoritativeRowKey !== edit.rowKey) {
          throw new Error(
            `restLevelSource.patchCell row response: TreeNode.rowKey changed from "${edit.rowKey}" to "${authoritativeRowKey}"`,
          );
        }
        writeConfirmedNode(idx, node);
      } catch (error) {
        rejectContractViolation(edit, reasonOf(error));
        return;
      }
    }
    settleEdit(edit, node.columns[edit.colId]);
  }

  // The one comparison that chooses `agreed` or `diverged`.
  function emitPatchReconcile(
    edit: PendingEdit,
    authoritativeValue: unknown,
  ): void {
    if (Object.is(authoritativeValue, edit.value)) {
      emitReconcile({
        kind: "agreed",
        rowKey: edit.rowKey,
        colId: edit.colId,
        value: authoritativeValue,
      });
      return;
    }
    emitReconcile({
      kind: "diverged",
      rowKey: edit.rowKey,
      colId: edit.colId,
      optimisticValue: edit.value,
      authoritativeValue,
      priorValue: edit.priorValue,
    });
  }

  const applyChanges: WriteCapability["applyChanges"] = (changes) => {
    if (changes.length === 0) return;
    // Validate every rowKey resolves before mutating anything — a throw
    // here leaves state untouched.
    for (const c of changes) requireDisplayedColumns(c.rowKey);
    // Each change replaces any in-flight edit of the same cell.
    const edits = changes.map((c) => beginEdit(c.rowKey, c.colId, c.value));
    publishDataMutation();

    opts.patchCells!(edits.map(patchRequest)).then(
      (results) => {
        if (disposed) return;
        if (!Array.isArray(results) || results.length !== edits.length) {
          const reason = `patchCells returned ${Array.isArray(results) ? results.length : "no"} results for ${edits.length} requests`;
          for (const edit of edits) rejectWrite(edit, reason);
          requestFreshFetch();
          return;
        }
        for (let i = 0; i < edits.length; i++) {
          const r = results[i];
          if (r.status === "fulfilled") {
            applyPatchCellResponse(edits[i], r.value);
          } else {
            rejectWrite(edits[i], reasonOf(r.reason));
          }
        }
      },
      (err) => {
        if (disposed) return;
        for (const edit of edits) rejectWrite(edit, reasonOf(err));
      },
    );
  };

  const createNode: WriteCapability["createNode"] = async (node, atIndex) => {
    const requestedNode = snapshotTreeNode(node, structuralSnapshots);
    rowKeyOfTreeNode(requestedNode, "restLevelSource.createNode input");
    if (!opts.insertNode) {
      throw new Error(
        "restLevelSource: this level has no insertNode endpoint, so rows cannot be added",
      );
    }
    const responseNode = await opts.insertNode({
      node: requestedNode,
      atIndex,
    });
    const idx = atIndex === undefined ? confirmedNodes.length : atIndex;
    const serverNode = snapshotTreeNode(responseNode, structuralSnapshots);
    rowKeyOfTreeNode(serverNode, "restLevelSource.insertNode response");
    if (disposed) return Object.freeze({ node: serverNode, atIndex: idx });
    assertTreeNodeCanBeInserted(
      confirmedNodes,
      serverNode,
      "restLevelSource.insertNode response",
    );
    const next = confirmedNodes.slice();
    next.splice(idx, 0, serverNode);
    confirmedNodes = Object.freeze(next);
    publishDataMutation();
    return Object.freeze({ node: serverNode, atIndex: idx });
  };

  const addSavedNode: WriteCapability["addSavedNode"] = (node, atIndex) => {
    const savedNode = snapshotTreeNode(node, structuralSnapshots);
    rowKeyOfTreeNode(savedNode, "restLevelSource.addSavedNode input");
    assertTreeNodeCanBeInserted(
      confirmedNodes,
      savedNode,
      "restLevelSource.addSavedNode input",
    );
    const idx = atIndex === undefined ? confirmedNodes.length : atIndex;
    const next = confirmedNodes.slice();
    next.splice(idx, 0, savedNode);
    confirmedNodes = Object.freeze(next);
    publishDataMutation();
    return Object.freeze({ node: savedNode, atIndex: idx });
  };

  const removeNode: WriteCapability["removeNode"] = async (rowKey) => {
    if (!opts.removeNode) {
      throw new Error(
        "restLevelSource: this level has no removeNode endpoint, so rows cannot be removed",
      );
    }
    await opts.removeNode({ rowKey });
    if (disposed) return;
    const idx = findConfirmedIdx(rowKey);
    if (idx < 0) return;
    const next = confirmedNodes.slice();
    next.splice(idx, 1);
    confirmedNodes = Object.freeze(next);
    publishDataMutation();
  };

  const onReconcile: WriteCapability["onReconcile"] = (fn) => {
    return reconcileSubscribers.subscribe(fn);
  };

  const writableSource: LevelDataSource = {
    state: read.state,
    subscribe: read.subscribe,
    query: read.query,
    dispose: read.dispose,
    write: {
      applyChanges,
      createNode,
      removeNode,
      addSavedNode,
      onReconcile,
      canAppendRow: () => {
        const req = displayRequest ?? request();
        return (
          opts.canAppendRow?.({
            request: req,
            visibleCount: confirmedNodes.length,
            totalCount,
          }) ?? false
        );
      },
    },
  };
  return writableSource;
}

function assertPageWindow(page: number, pageSize: number): void {
  assertBoundedInteger(page, {
    name: "page",
    min: 0,
    makeError: (message) => new Error(message),
  });
  assertBoundedInteger(pageSize, {
    name: "pageSize",
    min: 1,
    makeError: (message) => new Error(message),
  });
}

function identityRowsRequest<F>(query: RowQuery<F>): FetchPageRequest<F> {
  return query;
}
