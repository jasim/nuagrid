// The paging probe's shapes (`window.__nuagridFixturePaging`): what
// src/paging-probe.ts records and the spec readers read, and which boundary
// call is current (`currentBoundaryCall`). No imports, so a Bombadil spec can
// import this file as it is (src/paging-probe.ts imports `@nuagrid/grid`,
// which the spec project cannot resolve). When each field is recorded is
// src/paging-probe.ts's rule (its header comment).

export type PagingFetch = {
  seq: number;
  generation: number;
  /** The `seq` of the boundary call that started this fetch, else `null`. */
  boundarySeq: number | null;
  /** Start order of the fetch (1, 2, ...); the grid keeps only the latest started. */
  start: number;
  page: number;
  pageSize: number;
  sort: Array<{ colId: string; direction: string }>;
  filter: string | null;
  totalCount: number;
  keys: string[];
};

export type BoundarySettled = "pending" | "landed" | "unchanged" | "superseded" | "failed" | "disposed";

export type PagingBoundary = {
  seq: number;
  generation: number;
  kind: "cell" | "row";
  direction: "before" | "after";
  extend: boolean;
  originRowId: string;
  originColId: string | null;
  /**
   * A cell call's column on landing (`LoadedRowsBoundaryEvent.colPolicy`):
   * `preserve` the origin's column, or the `first` or `last` column (Tab and
   * Shift+Tab wrapping past the loaded rows). `null` for a row call.
   */
  colPolicy: "preserve" | "first" | "last" | null;
  fromPage: number;
  /** The page asked for, or `null` when the page declined (no such page). */
  toPage: number | null;
  /**
   * How the load promise the page handed the grid for this call settled:
   * `pending` until it does, then by the load's answer (`SourceLoadResult`):
   * `landed` (`ready`), `unchanged` (the level took no new state from it),
   * `superseded` (a later root load replaced it), `failed` (`error`, or the
   * promise rejected) or `disposed` (the level went away first). `null` when
   * the page handed the grid no load (it declined, or had no runtime to turn).
   */
  settled: BoundarySettled | null;
  /** The rejection's message when the load promise rejected, else `null`. */
  error: string | null;
};

export type PagerState = { page: number; pageSize: number; totalCount: number | null };

export type PagingProbe = {
  generation: number;
  pager(): PagerState | null;
  fetches: PagingFetch[];
  /** Root fetches started; the latest one is the request the grid waits for. */
  fetchStarts: number;
  /** Root fetches the fake server failed, and the start number of the last one. */
  fetchFailures: number;
  lastFailedStart: number;
  boundary: PagingBoundary[];
  /**
   * Boundary turns the page has deferred (`boundaryDelay`) and not yet made
   * or dropped: work the page still has queued, though no fetch has started.
   */
  turnsWaiting: number;
  stored(rowKey: string): Record<string, unknown> | null;
  /** Every root row key the fake server holds, in stored order. */
  storedKeys(): string[];
};

/**
 * The boundary call the grid waits on: the latest call of this generation the
 * page handed a load (`settled` not `null`). The grid keeps one intent, and a
 * newer different request supersedes the earlier landing (runtime README,
 * "Loaded boundaries"); an identical repeat never reaches the page. `null`
 * when there is none.
 */
export function currentBoundaryCall(probe: PagingProbe): PagingBoundary | null {
  let latest: PagingBoundary | null = null;
  for (const b of probe.boundary) {
    if (b.generation === probe.generation && b.settled !== null && (!latest || b.seq > latest.seq)) latest = b;
  }
  return latest;
}
