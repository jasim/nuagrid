// The test page: the controls, the mount toggle and
// the component that owns the runtime and its bridge (`StrictGridHost` with
// `strict=1`, when main.tsx renders the page inside <StrictMode>). The page has no links
// and no buttons other than the controls named by `data-testid`, and renders
// no element with role "listbox" or "menu".

import {
  Component,
  memo,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSourceOver,
  rootPath,
  syncGridDataSource,
  useGridRuntimeEffect,
  type GridRuntime,
  type LoadedRowsBoundaryEvent,
  type RuntimeArgs,
  type RowQueryState,
  type SourceLoadResult,
} from "@nuagrid/grid";
import { columnPreset } from "@nuagrid/grid/column-preset";
import { startLoadingValueLookupEntriesForGridRows } from "@nuagrid/grid/lookup";
import { normaliseFilter } from "../shared/filter";
import { countingGridDataSource } from "../../../packages/grid/testing";
import { ROOT_LEVEL, buildDataset, withRollups } from "./dataset";
import type { FixtureAdapter } from "./adapter-wrap";
import type { FixtureDebug } from "./debug";
import { recordingAdapter } from "./host";
import type { Scenario } from "./params";
import { installFixtureCommands } from "./commands";
import { insertLoggedAdapter, type InsertStamps } from "./insert-log";
import { makeDraftKeys } from "./draft-keys";
import {
  disposeFromPage,
  installLifecycle,
  nextMount,
  startRuntime,
  trackedSource,
  type TrackedSource,
} from "./lifecycle";
import type { RuntimeOwner, SourceMode } from "./lifecycle-view";
import { faultingAdapter } from "./source-faults";
import { buildSchema } from "./schema";
import { buildExtendedColumns, withExtendedValues, type ExtendedColumns } from "./extended";
import { memoryAdapter } from "./sources/memory";
import columnsJson from "../shared/columns.json";
import { restSource } from "./sources/rest";
import { startPagingProbe, type PagingRecorder } from "./paging-probe";
import { ViewportScroller, gridVirtualizationProps, useScrollerRef } from "./virtualization";
import { withWideValues } from "./wide";

// No `columnSizing`, so no column width is stored in localStorage.
const chrome = columnPreset.chrome();

/** The runtime mounted now, for the controls outside the grid. */
const current: { runtime: GridRuntime | null } = { runtime: null };

// Test-only host commands for the specs (`window.__nuagridFixture`).
installFixtureCommands(() => current.runtime);
// Test-only lifecycle log (`window.__nuagridFixtureLifecycle`, src/lifecycle.ts).
installLifecycle(() => current.runtime);

/** The root level's page state, for the page buttons (`source=rest` only). */
type PagerSnapshot = {
  readonly rowQuery: RowQueryState<unknown> | null;
  readonly page: number;
  readonly totalCount: number | null;
};

function createPager() {
  let snapshot: PagerSnapshot = { rowQuery: null, page: 0, totalCount: null };
  const listeners = new Set<() => void>();
  const publish = (next: PagerSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setRowQuery(rowQuery: RowQueryState<unknown>) {
      publish({ rowQuery, page: rowQuery.current().page, totalCount: null });
    },
    setTotal(totalCount: number) {
      if (snapshot.totalCount === totalCount) return;
      publish({ ...snapshot, totalCount });
    },
    setPage(page: number) {
      publish({ ...snapshot, page });
    },
  };
}
type Pager = ReturnType<typeof createPager>;

/** The last page index for a total, or 0 while no total is known. */
function lastPageOf(totalCount: number | null, pageSize: number): number {
  return totalCount === null ? 0 : Math.max(0, Math.ceil(totalCount / pageSize) - 1);
}

/**
 * Turns the root level to `nextPage` and refetches it: what the page buttons
 * and a boundary load both do. Returns the refetch, or `false` when there is
 * no runtime or query to turn.
 */
function turnPage(pager: Pager, pageSize: number, nextPage: number) {
  const runtime = current.runtime;
  const { rowQuery } = pager.get();
  const refetch = runtime?.root.data.query?.refetch;
  if (!rowQuery || !runtime || !refetch) return false;
  rowQuery.setPageState(nextPage, pageSize);
  pager.setPage(nextPage);
  return refetch();
}

/** Whether the root has page `nextPage` to turn to, by the pager's last total. */
function pageExists(pager: Pager, pageSize: number, nextPage: number): boolean {
  const { totalCount } = pager.get();
  return totalCount !== null && nextPage >= 0 && nextPage <= lastPageOf(totalCount, pageSize);
}

/**
 * `boundaryDelay=MS`: the boundary load the page hands the grid waits `ms`
 * before it calls `turn`, so the root stays `ready` on the old page while the
 * load is pending (a host that queues or debounces its fetch). The grid's
 * contract asks only that the load settle after the source has published its
 * state, which it does: it settles as the turn's refetch does. While it
 * waits, the probe counts it in `turnsWaiting` (for the quiet gate, the page
 * still has work queued); the end of the wait lowers the count whatever
 * follows. Then:
 * - the runtime that asked is gone (unmounted, disposed or replaced): the
 *   page turns nothing and the load settles `disposed`;
 * - `turn` makes no turn (`false`): the load settles `unchanged` with the
 *   root's state now (the level took no new state from it);
 * - `turn` throws: the load rejects with the error, which the grid reports
 *   to `onObserverError` as it does a throw from an immediate answer.
 * Exported for scripts/reanchoring-fixture-check.mts.
 */
export function deferredTurn(
  ms: number,
  recorder: Pick<PagingRecorder, "turnQueued" | "turnDue">,
  turn: () => Promise<SourceLoadResult> | false,
): Promise<SourceLoadResult> {
  const asked = current.runtime;
  recorder.turnQueued();
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      recorder.turnDue();
      if (!asked || asked !== current.runtime || asked.isDisposed()) {
        resolve({ kind: "disposed" });
        return;
      }
      try {
        const load = turn();
        if (load) load.then(resolve, reject);
        else resolve({ kind: "unchanged", state: asked.root.data.state() });
      } catch (error) {
        reject(error);
      }
    }, ms);
  });
}

export function App({
  scenario,
  debug,
}: {
  scenario: Scenario;
  debug: FixtureDebug;
}) {
  const [mounted, setMounted] = useState(true);
  const [generation, setGeneration] = useState(0);
  const [pager] = useState(createPager);
  const scrollerRef = useScrollerRef();
  const Host = scenario.strict ? StrictGridHost : GridHost;

  return (
    <main>
      <div className="fixture-controls">
        <FilterControl key={generation} />
        <button
          type="button"
          data-testid="fixture-mount-toggle"
          onClick={() => {
            if (mounted) {
              setMounted(false);
            } else {
              setMounted(true);
              setGeneration((g) => g + 1);
            }
          }}
        >
          {mounted ? "Unmount grid" : "Mount grid"}
        </button>
        <button
          type="button"
          data-testid="fixture-reset-counters"
          // Resets render counts without re-rendering anything.
          onClick={() => debug.recorders.read.resetRenders()}
        >
          Reset counters
        </button>
        {scenario.pageSize !== null ? (
          <PageControls pager={pager} pageSize={scenario.pageSize} />
        ) : null}
      </div>
      <ViewportScroller scenario={scenario} scrollerRef={scrollerRef}>
        {mounted ? (
          <ErrorBoundary key={generation}>
            <Host scenario={scenario} debug={debug} pager={pager} scrollerRef={scrollerRef} />
          </ErrorBoundary>
        ) : null}
      </ViewportScroller>
    </main>
  );
}

// Sets the root level's filter. An empty box is `undefined`, so "no filter"
// has one value. Remounting the grid resets the box (keyed by generation).
function FilterControl() {
  return (
    <input
      type="text"
      data-testid="fixture-filter"
      aria-label="Filter rows"
      placeholder="Filter"
      autoComplete="off"
      spellCheck={false}
      onChange={(event) => {
        const filter = current.runtime?.root.data.query?.filter;
        if (!filter) return;
        void filter.set(normaliseFilter(event.currentTarget.value)).catch(() => {});
      }}
    />
  );
}

function PageControls({ pager, pageSize }: { pager: Pager; pageSize: number }) {
  const snapshot = useSyncExternalStore(pager.subscribe, pager.get);
  const { rowQuery, page, totalCount } = snapshot;
  const turn = (nextPage: number) => {
    const load = turnPage(pager, pageSize, nextPage);
    if (load) void load.catch(() => {});
  };
  const lastPage = lastPageOf(totalCount, pageSize);
  return (
    <>
      <button
        type="button"
        data-testid="fixture-page-prev"
        disabled={!rowQuery || page <= 0}
        onClick={() => turn(page - 1)}
      >
        Previous page
      </button>
      <button
        type="button"
        data-testid="fixture-page-next"
        disabled={!rowQuery || totalCount === null || page >= lastPage}
        onClick={() => turn(page + 1)}
      >
        Next page
      </button>
    </>
  );
}

// What a runtime is made from: the schema, the page's data source and the
// boundary-load answer, which reads the paging probe the source reports to.
// The data source is the grid's kernel over the page's adapter (the fake
// REST server's, or the in-memory one), whose calls the fixture's wrappers
// wrap, innermost first: the forced faults (`faults=1`,
// src/source-faults.ts), the insert log (src/insert-log.ts) and the host
// recorder (src/host.ts). The lifecycle log (src/lifecycle.ts) tracks the
// data source. `strictSource=shared` builds this once per mount and makes
// every runtime of that mount from it; otherwise each runtime gets its own.
type GridSource = {
  readonly schema: ReturnType<typeof buildSchema>;
  readonly tracked: TrackedSource;
  readonly onLoadedRowsBoundary: RuntimeArgs["onLoadedRowsBoundary"];
  /** The insert log's stamps for this data source; `runtime` is set as each runtime is made. */
  readonly stamps: InsertStamps;
};

function buildGridSource(
  scenario: Scenario,
  recorders: FixtureDebug["recorders"],
  pager: Pager,
  extended: ExtendedColumns | null,
  mode: SourceMode,
): GridSource {
  const schema = buildSchema(scenario, recorders, extended);
  const generated = buildDataset(scenario.shape, scenario.rows, scenario.seed);
  const extendedSet = extended ? withExtendedValues(generated) : generated;
  const built = withWideValues(extendedSet, scenario.wide);
  const dataset = scenario.rollups ? withRollups(built) : built;
  const onObserverError = (error: unknown) => recorders.recordObserverError(error);
  const pageSize = scenario.pageSize;
  // Test-only paging probe (`window.__nuagridFixturePaging`), with paging on.
  let readStored: (rowKey: string) => Record<string, unknown> | null = () => null;
  let readStoredKeys: () => string[] = () => [];
  const probe =
    pageSize !== null
      ? startPagingProbe({
          pager: () => {
            const { page, totalCount } = pager.get();
            return { page, pageSize, totalCount };
          },
          stored: (rowKey) => readStored(rowKey),
          storedKeys: () => readStoredKeys(),
        })
      : null;
  const rest =
    scenario.source === "rest"
      ? restSource(schema, dataset, scenario, {
          onRootQuery: (rowQuery) => pager.setRowQuery(rowQuery),
          onRootTotal: (total) => pager.setTotal(total),
          onObserverError,
          ...(probe
            ? {
                onRootFetchStart: probe.fetchStarted,
                onRootFetchFailed: probe.fetchFailed,
                onRootFetch: probe.fetched,
                onRootStore: (read: typeof readStored, keys: typeof readStoredKeys) => {
                  readStored = read;
                  readStoredKeys = keys;
                },
              }
            : {}),
        })
      : null;
  const stamps: InsertStamps = { runtime: 0, serverGen: rest ? rest.serverGen : null };
  // The adapter's calls, wrapped innermost first (see `GridSource`).
  const wrap = <A extends FixtureAdapter>(adapter: A): A =>
    recordingAdapter(insertLoggedAdapter(scenario.faults ? faultingAdapter(adapter) : adapter, stamps));
  const source = rest
    ? syncGridDataSource(wrap(rest.adapter), { onObserverError })
    : inMemoryGridDataSourceOver(
        wrap(
          memoryAdapter(
            schema,
            dataset,
            scenario,
            onObserverError,
            (columnsJson.shapes as Record<string, { groupBy?: string[] }>)[scenario.shape]?.groupBy,
          ),
        ),
        schema,
        { onObserverError },
      );
  // `boundary=1`: a key past the first or last row of a page turns to the
  // previous or next page, and the grid lands on its edge row. With
  // `boundaryDelay`, the turn waits first (`deferredTurn`) and is made only
  // if the page still shows the call's page and the target page still exists
  // (a filter, sort, refetch or page button during the wait may have changed
  // either); its fetch is still tagged with the call on the probe. Paging on
  // means a probe, so the handler exists only with one.
  const onLoadedRowsBoundary =
    scenario.boundary && pageSize !== null && probe
      ? (event: LoadedRowsBoundaryEvent) => {
          const { page } = pager.get();
          const isRoot = event.loadPath === rootPath(ROOT_LEVEL);
          const nextPage = event.direction === "after" ? page + 1 : page - 1;
          const ok = isRoot && pageExists(pager, pageSize, nextPage);
          const call = probe.boundary({
            kind: event.kind,
            direction: event.direction,
            extend: event.extend,
            originRowId: String(event.origin.rowId),
            originColId: event.kind === "cell" ? String(event.origin.colId) : null,
            colPolicy: event.kind === "cell" ? event.colPolicy : null,
            fromPage: page,
            toPage: ok ? nextPage : null,
          });
          if (!ok) return false;
          const turn = () => probe.tagFetches(call, () => turnPage(pager, pageSize, nextPage));
          const delay = scenario.boundaryDelay;
          if (delay === 0) return probe.withBoundary(call, turn);
          const turnLater = () => (pager.get().page === page && pageExists(pager, pageSize, nextPage) ? turn() : false);
          return probe.withBoundary(call, () => deferredTurn(delay, probe, turnLater));
        }
      : undefined;
  const tracked = trackedSource(source, mode);
  return { schema, tracked, onLoadedRowsBoundary, stamps };
}

function buildRuntime(
  scenario: Scenario,
  recorders: FixtureDebug["recorders"],
  gridSource: GridSource,
  mount: number,
  owner: RuntimeOwner,
): GridRuntime {
  const { schema, tracked, onLoadedRowsBoundary, stamps } = gridSource;
  // Draft keys unique within the runtime, so a committed draft never
  // shares its key with the next one. `draftKeys=default`: no
  // `makeRowKey`, so the grid's default keys.
  const draftKey = makeDraftKeys(scenario.draftKeys === "taken" ? "taken" : "fixture", scenario.clients, () => window.__nuagridFixtureServer?.peerNextKey() ?? null);
  // The grid events go to the debug recorders tagged with this runtime;
  // observer errors are checked for a fault (src/lifecycle.ts), then recorded.
  const lifecycle = startRuntime(mount, owner, tracked, recorders);
  // The insert log stamps what this data source sends from now on with this
  // runtime's lifecycle id (src/insert-log.ts).
  stamps.runtime = lifecycle.id;
  const runtime = createGridRuntime({
    schema,
    // The counters count what the grid asks of the data source (writes
    // when they are made, `packages/grid/testing/counting-data-source.ts`).
    // The counting wrapper does not hand on `onRename`, so it is added back.
    dataSource: {
      ...countingGridDataSource(tracked.source, recorders.counters),
      ...(tracked.source.onRename ? { onRename: tracked.source.onRename } : {}),
    },
    interaction: scenario.interaction,
    on: lifecycle.on,
    // Errors thrown by the grid's observers are recorded, so they show in
    // the peek-inside window's `observerErrors()`.
    onObserverError: lifecycle.onObserverError,
    ...(onLoadedRowsBoundary ? { onLoadedRowsBoundary } : {}),
    ...(scenario.drafts
      ? {
          phantomRows:
            scenario.draftKeys === "default"
              ? {}
              : { makeRowKey: draftKey },
        }
      : {}),
  });
  lifecycle.created(runtime);
  return runtime;
}

// Mounts the bridge and the host handle on the runtime and makes it the
// page's current one. `stopDrawing` takes the grid off the page when the host
// disposes the runtime (`FixtureHostApi.disposeRuntime`). The cleanup leaves
// disposal to the runtime's owner.
function attachRuntime(
  runtime: GridRuntime,
  debug: FixtureDebug,
  extended: ExtendedColumns | null,
  stopDrawing: () => void,
): () => void {
  const unmountBridge = debug.mount(runtime, stopDrawing);
  current.runtime = runtime;
  // `columns=extended`: load the labels of the lookup values the rows
  // hold, as an app with server-backed lookups does.
  const stopLookups = extended
    ? startLoadingValueLookupEntriesForGridRows({
        runtime,
        lookupColumnsForGridPath: () => extended.valueLookups,
      })
    : () => {};
  return () => {
    if (current.runtime === runtime) current.runtime = null;
    stopLookups();
    unmountBridge();
  };
}

type GridHostProps = {
  scenario: Scenario;
  debug: FixtureDebug;
  pager: Pager;
  scrollerRef: ReturnType<typeof useScrollerRef>;
};

// The component under the mount toggle: owns the runtime (built on its
// first render, so a remount starts again from the generated dataset) and the
// bridge. Memoised so the page's own state changes never re-render the grid.
// Once the host disposes the runtime it draws no grid: every read of a
// disposed runtime throws, so a grid left on the page would throw on its next
// render into the error boundary. The component and its disposed runtime
// stay until the mount toggle replaces them.
const GridHost = memo(function GridHost({ scenario, debug, pager, scrollerRef }: GridHostProps) {
  const { recorders } = debug;
  // The runtime is created during the first render, not in an effect (as
  // `useGridRuntimeEffect` does), so the grid's rows are in the DOM in the
  // same commit as the page. With the synchronous first render in main.tsx
  // the grid is on screen before the load event, so the state Bombadil
  // captures after a Reload (or a remount click) always shows it, and
  // `--reproduce` does not diverge there. Safe without <StrictMode>: render
  // runs once per mount, and the effect below disposes the runtime.
  // `strict=1` renders `StrictGridHost` instead.
  const [extended] = useState<ExtendedColumns | null>(() =>
    scenario.columns === "extended" ? buildExtendedColumns(scenario.latency, recorders) : null,
  );
  const [runtime] = useState(() =>
    buildRuntime(
      scenario,
      recorders,
      buildGridSource(scenario, recorders, pager, extended, "page"),
      nextMount(),
      "page",
    ),
  );

  const [undrawn, setUndrawn] = useState<GridRuntime | null>(null);

  // A layout effect, so the bridge is mounted in the same commit as the grid.
  useLayoutEffect(() => {
    const detach = attachRuntime(runtime, debug, extended, () =>
      flushSync(() => setUndrawn(runtime)),
    );
    return () => {
      detach();
      disposeFromPage(runtime);
    };
  }, [runtime, debug, extended]);

  if (runtime === undrawn) return null;
  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridLevel
        path={rootPath(ROOT_LEVEL)}
        chrome={chrome}
        presentation={scenario.presentation}
        {...gridVirtualizationProps(scenario, scrollerRef)}
      />
    </GridRuntimeProvider>
  );
});

// `strict=1`: the component under the mount toggle, rendered inside
// <StrictMode> (main.tsx puts the whole page in it: React runs the trial
// effects of a first mount only when the root itself is strict, so a
// <StrictMode> around the grid alone would skip the page's first mount and
// try only remounts). It owns its runtime the documented host way: the grid's
// `useGridRuntimeEffect` makes it after commit and disposes it, so the grid
// is on screen one commit after the page. In a React development build
// StrictMode runs the hook's effect, its cleanup and the effect again on
// mount, so a trial runtime is made and disposed before the one that stays.
// What is made once per mount: the mount's id, the `columns=extended` columns
// and, with `strictSource=shared`, its one data source. They are made in the
// first create call and kept in a ref, which StrictMode's trial keeps;
// `fresh` builds a source in every create call. None is made in a
// render-time initialiser: StrictMode runs those twice and keeps the first
// result, while the second call would have taken over the page's views
// (`window.__nuagridFixtureServer`, `__nuagridFixtureOwnersLoaded`, ...).
// A runtime the host disposed is not drawn, as in `GridHost`.
const StrictGridHost = memo(function StrictGridHost({ scenario, debug, pager, scrollerRef }: GridHostProps) {
  const { recorders } = debug;
  const perMount = useRef<{
    mount: number;
    extended: ExtendedColumns | null;
    shared: GridSource | null;
  } | null>(null);
  const runtime = useGridRuntimeEffect(() => {
    if (!perMount.current) {
      const extended =
        scenario.columns === "extended" ? buildExtendedColumns(scenario.latency, recorders) : null;
      perMount.current = {
        mount: nextMount(),
        extended,
        shared:
          scenario.strictSource === "shared"
            ? buildGridSource(scenario, recorders, pager, extended, "shared")
            : null,
      };
    }
    const { mount, extended, shared } = perMount.current;
    const gridSource = shared ?? buildGridSource(scenario, recorders, pager, extended, "fresh");
    return buildRuntime(scenario, recorders, gridSource, mount, "useGridRuntimeEffect");
  }, [scenario, recorders, pager]);

  const [undrawn, setUndrawn] = useState<GridRuntime | null>(null);

  // A layout effect, so the bridge is mounted in the commit that shows the
  // runtime (made after `perMount` was filled).
  useLayoutEffect(
    () =>
      runtime
        ? attachRuntime(runtime, debug, perMount.current?.extended ?? null, () =>
            flushSync(() => setUndrawn(runtime)),
          )
        : undefined,
    [runtime, debug],
  );

  if (!runtime || runtime === undrawn) return null;
  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridLevel
        path={rootPath(ROOT_LEVEL)}
        chrome={chrome}
        presentation={scenario.presentation}
        {...gridVirtualizationProps(scenario, scrollerRef)}
      />
    </GridRuntimeProvider>
  );
});

// Marks a render crash in the DOM with `data-testid="fixture-error-boundary"`,
// so a reader can see the grid is gone. React still reports the caught error to the console, so Bombadil's default
// properties fail as well.
class ErrorBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  state = { message: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  render() {
    if (this.state.message !== null) {
      return (
        <p className="fixture-error" data-testid="fixture-error-boundary">
          {this.state.message}
        </p>
      );
    }
    return this.props.children;
  }
}
