import {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { decomposePath, type ColId, type GridPath } from "../types/identity";
import type {
  ColumnSchema,
  LevelSchema,
  RowHeaderColumn,
} from "../types/schema";
import { Grid, type GridChromeContext, type GridPresentation } from "./Grid";
import { GridRow } from "./cells/GridRow";
import {
  useDisplayedRowSequence,
  useGridRuntime,
  useLevelSourceState,
  useCellSelectionRectangle,
  useRowInteractionSnapshot,
} from "./GridRuntimeProvider";
import { rowInteractionStatusFor } from "../types/row-selection";
import {
  presentationColumnOrder,
  presentedRowHeaderColumn,
} from "../types/presentation";
import type {
  LevelSourceState,
  LoadedLevelSourceState,
  SourceLoadResult,
} from "../data-sources";
import { hasLoaded } from "../data-sources/types";
import { shouldRenderEmpty } from "./EmptyLevel";
import { controllerFor } from "../runtime/runtime-controls";
import type {
  GridLevelChildLevels,
  GridLevelRuntime,
} from "../runtime/grid-level-runtime";
import { focusLevelRootOrAncestor } from "./internal/level-roots";
import type { CellSelectionRectangle } from "../types/selection";
import {
  createLevelColumnLayout,
  LevelColumnLayoutContext,
  type GridVirtualization,
  type LevelColumnWidths,
} from "./column-layout";
import { VirtualizationHostContext } from "./virtualization/context";
import {
  createVirtualizationHost,
  type VirtualizationHost,
} from "./virtualization/host";
import type { RowVirtualizer } from "./virtualization/row-virtualizer";

export type GridLevelChrome = {
  renderHeader?: (ctx: GridChromeContext) => ReactNode;
  renderStatus?: (ctx: GridStatusContext) => ReactNode;
  renderEmpty?: (ctx: GridEmptyContext) => ReactNode;
  /**
   * Renders chrome derived from the current cell range, such as totals beneath
   * selected numeric columns. The callback runs only while the range resolves
   * to rows and columns that are still displayed.
   */
  renderSelectionSummary?: (ctx: GridSelectionSummaryContext) => ReactNode;
  levelContainerClassName?: (ctx: GridChromeContext) => string | undefined;
  levelContainerStyle?: (ctx: GridChromeContext) => CSSProperties | undefined;
  /**
   * Pixel column widths for a virtualized level (FC-1): fixed widths, and
   * content-sized widths computed from the column's values. Without it,
   * every column is sized from its plain text.
   */
  levelColumnWidths?: LevelColumnWidths;
};

export type GridStatusContext = GridChromeContext & {
  state: LevelSourceState;
  /**
   * Fetches the level again. A fetch swaps the error band for the loading band
   * or none, so the control that called `retry` may leave the page while it
   * holds focus; the level then moves focus to its grid, or to the nearest
   * loaded ancestor level's grid, instead of leaving it on `<body>`. This
   * covers the control leaving while the fetch runs or as it settles; a
   * control that stays on the page and is removed later keeps the browser's
   * default. Status chrome that calls the source's `refetch` directly does not
   * get this. `retry` keeps its identity across renders while the level stays
   * mounted and its source is not replaced or disposed. A level that remounts,
   * as a child level does when its row is collapsed and expanded again, gets a
   * new `retry` that fetches through the same source. `retry` is undefined
   * when the source has no `refetch`.
   */
  retry?: () => Promise<SourceLoadResult>;
};

export type GridEmptyContext = GridChromeContext & {
  state: LoadedLevelSourceState;
};

/**
 * The level and resolved cell range passed to `renderSelectionSummary`.
 *
 * Rows and columns follow their current display order and update as visible
 * values, drafts, or the selection change.
 */
export type GridSelectionSummaryContext = GridChromeContext & {
  selection: CellSelectionRectangle;
};

// The recursive unit — the only component that bridges the two stores.
//
// GridLevel pulls displayed/schema/controller from the runtime (static +
// transient channels) and subscribes to the child levels shown under its rows
// (`level.childLevels.shown()` with `subscribeShown`) so it can interleave
// each row's child level mounts directly inside `<Grid>`'s body. It is the
// same read navigation walks, so no separate cached derivation sits between
// them.
//
// GridLevel decides whether its `<Grid>` mounts. The root grid always mounts.
// A nested level renders only its status band until its first load succeeds:
// it has no rows to show, so the heavy `<Grid>` markup stays unmounted. Once
// loaded, it stays mounted through `refreshing` and `refreshError`, like the
// root: the stale rows stay in place, so parent rows below do not jump and the
// user keeps their scroll, focus, and cursor in the child. Status chrome
// renders as a band outside `<Grid>`, never as a sentinel row inside
// `displayed.rows`, so it is invisible to the interaction layer (focus
// targets, selection ranges, copy buffers, boundary navigation).
export function GridLevel({
  path,
  chrome,
  presentation,
  virtualization,
}: {
  path: GridPath;
  chrome?: GridLevelChrome;
  presentation: GridPresentation;
  /**
   * Virtualization, set on the root level: only the rows and columns in and
   * near the view are in the DOM. On by default: leave it out, or pass a
   * `GridVirtualization` object to tune it. Pass `false` to render every row
   * and column, for apps that need the browser's find-in-page or printing.
   * Nested levels follow the root's setting. Tabular presentation only.
   */
  virtualization?: GridVirtualization | false;
}) {
  const inherited = useContext(VirtualizationHostContext);
  const ownHost = useOwnVirtualizationHost(
    resolveVirtualization(virtualization, path),
    chrome,
    presentation,
  );
  const host = ownHost ?? inherited;
  const level = (
    <GridLevelWithHost
      path={path}
      chrome={chrome}
      presentation={presentation}
      host={host}
    />
  );
  return ownHost ? (
    <VirtualizationHostContext.Provider value={ownHost}>
      {level}
    </VirtualizationHostContext.Provider>
  ) : (
    level
  );
}

/**
 * Where the `virtualization` default is decided (on by default).
 * The root level virtualizes unless the host passes `false`; an absent
 * option means `{}`. A nested level owns no host unless it is given an
 * options object: it follows the root's host through context, and with the
 * root's option `false` it renders every row too.
 */
export function resolveVirtualization(
  option: GridVirtualization | false | undefined,
  path: GridPath,
): GridVirtualization | null {
  if (option === false) return null;
  if (option !== undefined) return option;
  return decomposePath(path).edges.length === 0 ? {} : null;
}

// A host per grid whose root level resolves `virtualization` to options,
// kept while it stays on. The options object may change on every render;
// the host reads the latest.
function useOwnVirtualizationHost(
  virtualization: GridVirtualization | null,
  chrome: GridLevelChrome | undefined,
  presentation: GridPresentation,
): VirtualizationHost | null {
  const runtime = useGridRuntime();
  const latest = useRef({ virtualization, chrome });
  latest.current = { virtualization, chrome };
  const enabled = virtualization !== null && presentation === "tabular";
  const host = useMemo(
    () =>
      enabled
        ? createVirtualizationHost({
            runtime,
            getOptions: () => latest.current.virtualization ?? {},
            getLevelColumnWidths: () => latest.current.chrome?.levelColumnWidths,
            rowHeaderColumnFor: (schema) =>
              presentedRowHeaderColumn(
                runtime.interaction.mode,
                schema.rowHeaderColumn,
                presentation,
              ),
          })
        : null,
    [runtime, enabled, presentation],
  );
  useEffect(() => () => host?.dispose(), [host]);
  // After every commit, once refs are attached: a `scrollElement` function
  // that reads a ref on an ancestor returns null in the grid's first layout
  // effects, so the host resolves it again here (r3-review, finding 3).
  useEffect(() => {
    host?.refreshScroller();
  });
  return host;
}

function GridLevelWithHost({
  path,
  chrome,
  presentation,
  host,
}: {
  path: GridPath;
  chrome?: GridLevelChrome;
  presentation: GridPresentation;
  host: VirtualizationHost | null;
}) {
  const runtime = useGridRuntime();
  // Rows and columns window together: the host's row virtualizer draws each
  // level's rows near the viewport, and the level's column layout mounts the
  // columns near it. Cards draw every row.
  const virtualizer = host && presentation === "tabular" ? host.rows : null;
  const level = runtime.level(path);
  const controller = controllerFor(runtime, path);
  const schema = level.schema.columns;
  const rowHeaderColumn = presentedRowHeaderColumn(
    runtime.interaction.mode,
    level.schema.rowHeaderColumn,
    presentation,
  );
  const state = useLevelSourceState(path);
  const displayed = useDisplayedRowSequence(path);
  // The rows draw the fields in the presentation's order (a card leads with
  // its title field), the order navigation and paste walk and a range is
  // highlighted over.
  const columns = useMemo(
    () => presentationColumnOrder(schema, presentation),
    [schema, presentation],
  );
  const colOrder = useMemo(() => columns.map((c) => c.id), [columns]);
  const chromeContext: GridChromeContext = {
    path,
    levelName: level.schema.name,
    presentation,
    schema,
    rowHeaderColumn,
  };
  // Retry keeps focus in the grid (owner question 14a). `retry` records the
  // control that called it; after the commit that removes that control, focus
  // the browser dropped on <body> goes to this level's grid, else the nearest
  // mounted ancestor level's. Checked after every commit because a source may
  // swap the band in a later tick than the click. Focus anywhere but <body>
  // is left alone. Once the fetch settles, the record is dropped a task later,
  // after React has committed what the fetch published, so a control that
  // stays on the page and leaves later for another reason is not covered.
  const retryControl = useRef<{ element: Element } | null>(null);
  useLayoutEffect(() => {
    const control = retryControl.current?.element;
    if (!control || control.isConnected) return;
    retryControl.current = null;
    const active = control.ownerDocument.activeElement;
    if (active && active !== control.ownerDocument.body) return;
    focusLevelRootOrAncestor(runtime, path);
  });
  const refetch = level.data.query?.refetch;
  const retry = useMemo(
    () =>
      refetch &&
      (() => {
        const doc = globalThis.document;
        const active = doc?.activeElement ?? null;
        if (!active || active === doc?.body) {
          retryControl.current = null;
          return refetch();
        }
        // A fresh record per call: a timer left by an earlier retry from the
        // same control must not drop this call's record.
        const record = { element: active };
        retryControl.current = record;
        // The caller gets the `finally` promise, which settles as the fetch
        // does, so a rejection the caller ignores is still reported.
        return refetch().finally(() => {
          setTimeout(() => {
            if (retryControl.current === record) retryControl.current = null;
          }, 0);
        });
      }),
    [refetch],
  );
  const frozenColumns = level.schema.frozenColumns;
  const columnLayout = useMemo(
    () =>
      presentation === "tabular" &&
      (host !== null || frozenColumns !== undefined)
        ? createLevelColumnLayout({
            runtime,
            path,
            schema,
            rowHeaderColumn,
            frozenColumns,
            host: host?.columns ?? null,
          })
        : null,
    [runtime, path, schema, rowHeaderColumn, frozenColumns, host, presentation],
  );
  const status = chrome?.renderStatus?.({ ...chromeContext, state, retry });
  if (decomposePath(path).edges.length > 0 && !hasLoaded(state)) return status;
  const empty = shouldRenderEmpty(state, displayed.rows.length)
    ? chrome?.renderEmpty?.({
        ...chromeContext,
        state,
      })
    : null;

  return (
    <LevelColumnLayoutContext.Provider value={columnLayout}>
      {status}
      <Grid
        path={path}
        schema={schema}
        rowHeaderColumn={rowHeaderColumn}
        controller={controller}
        presentation={presentation}
        refreshing={state.status === "refreshing"}
        renderHeader={chrome?.renderHeader}
        levelContainerClassName={chrome?.levelContainerClassName}
        levelContainerStyle={chrome?.levelContainerStyle}
      >
        {virtualizer ? (
          <WindowedRowsBody
            virtualizer={virtualizer}
            path={path}
            schema={columns}
            rowAttributes={level.schema.rowAttributes}
            rowHeaderColumn={rowHeaderColumn}
            colOrder={colOrder}
            chrome={chrome}
            presentation={presentation}
          />
        ) : (
          <DisplayedRowsBody
            path={path}
            schema={columns}
            rowAttributes={level.schema.rowAttributes}
            rowHeaderColumn={rowHeaderColumn}
            colOrder={colOrder}
            chrome={chrome}
            presentation={presentation}
          />
        )}
        {chrome?.renderSelectionSummary ? (
          <SelectionSummaryChrome
            context={chromeContext}
            render={chrome.renderSelectionSummary}
          />
        ) : null}
      </Grid>
      {empty}
    </LevelColumnLayoutContext.Provider>
  );
}

const noShownChildLevels: ReturnType<GridLevelChildLevels["shown"]> = new Map();

function noChildLevelsShown(): ReturnType<GridLevelChildLevels["shown"]> {
  return noShownChildLevels;
}

function subscribeToNothing(): () => void {
  return () => {};
}

// The child levels a body mounts under its rows. A level without child levels
// shows none.
function useShownChildLevels(
  level: GridLevelRuntime,
): ReturnType<GridLevelChildLevels["shown"]> {
  const childLevels = level.childLevels;
  const read = childLevels?.shown ?? noChildLevelsShown;
  return useSyncExternalStore(
    childLevels?.subscribeShown ?? subscribeToNothing,
    read,
    read,
  );
}

function DisplayedRowsBody({
  path,
  schema,
  rowAttributes,
  rowHeaderColumn,
  colOrder,
  chrome,
  presentation,
}: {
  path: GridPath;
  schema: readonly ColumnSchema[];
  rowAttributes: LevelSchema["rowAttributes"];
  rowHeaderColumn: RowHeaderColumn;
  colOrder: readonly ColId[];
  chrome?: GridLevelChrome;
  presentation: GridPresentation;
}) {
  const runtime = useGridRuntime();
  const level = runtime.level(path);
  // Body mapping subscribes to row refs, not `LevelRow` objects. A cell edit
  // should re-render only the owning `GridRow`, not this mapper.
  const sequence = useDisplayedRowSequence(path);
  const rowInteraction = useRowInteractionSnapshot(path);
  const shownChildLevels = useShownChildLevels(level);

  return (
    <div data-grid-part="body" role="rowgroup">
      {sequence.rows.map((rowRef) => {
        const childLevels = shownChildLevels.get(rowRef.id);
        return (
          <Fragment key={rowRef.id}>
            <GridRow
              rowId={rowRef.id}
              schema={schema}
              rowAttributes={rowAttributes}
              rowHeaderColumn={rowHeaderColumn}
              path={path}
              colOrder={colOrder}
              presentation={presentation}
              rowInteractionStatus={rowInteractionStatusFor(
                rowRef.id,
                rowInteraction,
              )}
            />
            {/* The wrapper is part of the layout contract. Expanded child grids
                are visually interleaved with parent rows, but they must not be
                direct grid items in the parent body. A nested grid root that
                spans the parent subgrid can feed its intrinsic width back into
                the parent's track sizing; the wrapper gives CSS a contained
                grid item to span instead. */}
            {childLevels?.map((child) => (
              <div key={child.path} data-grid-part="child-level">
                <GridLevel
                  path={child.path}
                  chrome={chrome}
                  presentation={presentation}
                />
              </div>
            ))}
          </Fragment>
        );
      })}
    </div>
  );
}

// The virtualized body: a window of rows near the viewport, the rows that
// must stay mounted (cursor, editing, range anchor, focus, and ancestors of
// such rows in deeper levels), and spacers sized from the geometry model in
// place of the rest. A row's child levels mount with it and window their own
// rows. Rows are keyed by row id, as in `DisplayedRowsBody`.
function WindowedRowsBody({
  virtualizer,
  path,
  schema,
  rowAttributes,
  rowHeaderColumn,
  colOrder,
  chrome,
  presentation,
}: {
  virtualizer: RowVirtualizer;
  path: GridPath;
  schema: readonly ColumnSchema[];
  rowAttributes: LevelSchema["rowAttributes"];
  rowHeaderColumn: RowHeaderColumn;
  colOrder: readonly ColId[];
  chrome?: GridLevelChrome;
  presentation: GridPresentation;
}) {
  const runtime = useGridRuntime();
  const level = runtime.level(path);
  const sequence = useDisplayedRowSequence(path);
  const rowInteraction = useRowInteractionSnapshot(path);
  const shownChildLevels = useShownChildLevels(level);
  const subscribeWindow = useCallback(
    (onChange: () => void) => virtualizer.subscribeWindow(path, onChange),
    [virtualizer, path],
  );
  const levelWindow = useSyncExternalStore(
    subscribeWindow,
    () => virtualizer.windowOf(path),
    () => virtualizer.windowOf(path),
  );
  // Kept rows (pinned or retained) wake the body only when one falls outside
  // the window: a cursor move inside the window keeps the same key and
  // renders nothing.
  const subscribeKept = useCallback(
    (onChange: () => void) => virtualizer.subscribeKeptRows(path, onChange),
    [virtualizer, path],
  );
  const keptKey = useSyncExternalStore(
    subscribeKept,
    () => virtualizer.keptOutsideKey(path, levelWindow),
    () => "",
  );
  const pieces = virtualizer.plan(
    path,
    {
      count: sequence.rows.length,
      at: (i) => sequence.rows[i]?.id,
      // The displayed rows' index, from the same store snapshot as the
      // sequence; the plan checks each index against `at`.
      indexOf: (id) => level.displayedRows().rowIndexById.get(id),
    },
    levelWindow,
    keptKey,
  );

  const bodyRef = useRef<HTMLDivElement | null>(null);
  // Every commit: record what the plan drew, measure new rows and chrome,
  // set ARIA indexes, apply the scroll the anchor owes, and move windows
  // that the change left short.
  useLayoutEffect(() => {
    virtualizer.commitPlan(path, pieces);
    if (bodyRef.current) virtualizer.afterCommit(path, bodyRef.current);
  });
  useLayoutEffect(() => {
    const body = bodyRef.current;
    return () => {
      if (body) virtualizer.bodyUnmounted(path, body);
    };
  }, [virtualizer, path]);

  return (
    <div ref={bodyRef} data-grid-part="body" role="rowgroup">
      {pieces.map((piece) => {
        if (piece.kind === "spacer") {
          return (
            <div
              key={`spacer:${piece.key}`}
              data-grid-part="spacer"
              aria-hidden="true"
              style={{ height: Math.max(0, piece.height) }}
            />
          );
        }
        const rowRef = sequence.rows[piece.index];
        if (!rowRef) return null;
        const childLevels = shownChildLevels.get(rowRef.id);
        return (
          <Fragment key={rowRef.id}>
            <GridRow
              rowId={rowRef.id}
              schema={schema}
              rowAttributes={rowAttributes}
              rowHeaderColumn={rowHeaderColumn}
              path={path}
              colOrder={colOrder}
              presentation={presentation}
              rowInteractionStatus={rowInteractionStatusFor(
                rowRef.id,
                rowInteraction,
              )}
            />
            {childLevels?.map((child) => (
              <div
                key={child.path}
                data-grid-part="child-level"
                data-grid-level-path={child.path}
              >
                <GridLevel
                  path={child.path}
                  chrome={chrome}
                  presentation={presentation}
                />
              </div>
            ))}
          </Fragment>
        );
      })}
    </div>
  );
}

function SelectionSummaryChrome({
  context,
  render,
}: {
  context: GridChromeContext;
  render: (context: GridSelectionSummaryContext) => ReactNode;
}) {
  const selection = useCellSelectionRectangle(
    context.path,
    context.presentation,
  );
  return selection ? render({ ...context, selection }) : null;
}
