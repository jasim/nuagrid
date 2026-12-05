// Keeps a `GridGeometry` in step with a running grid.
//
// The binding subscribes to the runtime, without React, and feeds the model:
//
// - the level registry: a registered path gets a level, a released path
//   loses it;
// - each level's displayed rows: a sort, a filter, an insert, a removal, a
//   refetch, a tree expand or collapse, and a cell write all arrive as a new
//   displayed-row list. The model diffs it by row identity;
// - child-level expansion: a row's block holds the child levels the renderer
//   mounts under it (`childLevels.shown()` and `subscribeShown`, the reads
//   `GridLevel` makes);
// - each level's source state, for the chrome estimate (a loading band, an
//   empty state).
//
// What the runtime does not hold, the renderer reports: measured row
// heights (`geometry.setRowHeight`), measured chrome (`measureLevelChrome`),
// column resizes (`geometry.setColumnWidth`) and the viewport width.

import { hasLoaded, type LevelSourceState } from "../data-sources/types";
import type { GridPath, RowId } from "../types/identity";
import type { LevelSchema } from "../types/schema";
import type { GridRuntime } from "../runtime/runtime";
import type { GridLevelRuntime } from "../runtime/grid-level-runtime";
import type { TextMeasurer } from "./content-width";
import { createGridGeometry, type GridGeometry } from "./grid-geometry";
import type { IdleScheduler } from "./exact-width-pass";
import type {
  LevelChrome,
  LevelColumnsInput,
  Px,
  RowHeightEstimate,
} from "./types";

/** What the chrome estimate of a level depends on. */
export type LevelChromeContext = {
  readonly path: GridPath;
  readonly isRoot: boolean;
  readonly state: LevelSourceState;
  readonly rowCount: number;
};

export type RuntimeGeometryOptions = {
  readonly rowHeight: RowHeightEstimate;
  readonly textMeasurer: TextMeasurer;
  readonly viewportWidth?: Px;
  /** Estimated chrome of a level, until the renderer measures it. */
  readonly levelChrome?: (context: LevelChromeContext) => LevelChrome;
  /** The columns of a level, read once when the level is registered. */
  readonly levelColumns?: (context: {
    readonly path: GridPath;
    readonly schema: LevelSchema;
  }) => LevelColumnsInput | null;
  /**
   * Runs the idle exact width pass for sampled content widths
   * (exact-width-pass.ts). Disposed with the binding.
   */
  readonly idle?: IdleScheduler;
};

export type RuntimeGeometry = {
  readonly geometry: GridGeometry;
  /**
   * Records a level's measured chrome. It holds until the level's chrome
   * changes kind (its source starts or stops loading or failing, or the
   * level becomes empty or stops being empty); the estimate applies again
   * until the next measurement.
   */
  measureLevelChrome(path: GridPath, chrome: LevelChrome): void;
  dispose(): void;
};

type TrackedLevel = {
  readonly unsubscribe: () => void;
  /** Rows whose child levels are shown, with those levels. */
  shown: ReadonlyMap<RowId, readonly GridLevelRuntime[]>;
  chromeKind: string;
  measuredChrome: LevelChrome | null;
};

const DEFAULT_HEADER_PX = 32;

/**
 * A plain estimate: a header row for the root, a label and a header row for
 * a nested level, one band for a nested level still loading or failed, and
 * one band for an empty state.
 */
export function defaultLevelChrome(
  rowHeight: RowHeightEstimate,
): (context: LevelChromeContext) => LevelChrome {
  const band = typeof rowHeight === "number" ? rowHeight : DEFAULT_HEADER_PX;
  return ({ isRoot, state, rowCount }) => {
    if (!hasLoaded(state)) return { beforeRows: band, afterRows: 0 };
    return {
      beforeRows: isRoot ? band : 2 * band,
      afterRows: rowCount === 0 ? band : 0,
    };
  };
}

// What a level draws around its rows. `refreshing` draws what `ready` does:
// the rows stay and no status band shows (LevelStatusBand.tsx). Counting it
// as its own kind dropped the measured chrome on every server sort or
// filter, and the measurement after the answer moved the view by the
// estimate's error.
function chromeKindOf(context: LevelChromeContext): string {
  const status =
    context.state.status === "refreshing" ? "ready" : context.state.status;
  return `${status}:${context.rowCount === 0 ? "empty" : "rows"}`;
}

export function bindGridGeometry(
  runtime: GridRuntime,
  options: RuntimeGeometryOptions,
): RuntimeGeometry {
  const rootPath = runtime.root.path;
  const geometry = createGridGeometry({
    rootPath,
    rowHeight: options.rowHeight,
    textMeasurer: options.textMeasurer,
    viewportWidth: options.viewportWidth,
    idle: options.idle,
  });
  const chromeFor = options.levelChrome ?? defaultLevelChrome(options.rowHeight);
  const tracked = new Map<GridPath, TrackedLevel>();
  let disposed = false;
  // The runtime can be disposed before this binding is: a host disposes it
  // in a layout cleanup, and the renderer disposes the binding in a later
  // passive one. An update that reaches the binding in between (a
  // coordinator write, a source answer) must not read the runtime, which
  // throws "GridRuntime has been disposed." (open bug 2).
  const live = () => !disposed && !runtime.isDisposed();

  function chromeContext(path: GridPath): LevelChromeContext {
    const level = runtime.level(path);
    return {
      path,
      isRoot: path === rootPath,
      state: level.data.state(),
      rowCount: level.displayedRows().rows.length,
    };
  }

  function syncChrome(path: GridPath, entry: TrackedLevel): void {
    const context = chromeContext(path);
    const kind = chromeKindOf(context);
    if (kind !== entry.chromeKind) {
      entry.chromeKind = kind;
      entry.measuredChrome = null;
    }
    geometry.setLevelChrome(path, entry.measuredChrome ?? chromeFor(context));
  }

  // The epoch each level's rows were last synced under. A new epoch is a
  // new subscription (a sort, filter, page, grouping or host query change):
  // the scroll offset stays. Within an epoch the view stays anchored to a
  // row, unless the rows that remain changed their relative order.
  const lastQuery = new Map<GridPath, { rows: unknown; epoch: number }>();

  function syncRows(path: GridPath): void {
    const level = runtime.level(path);
    const displayed = level.displayedRows();
    const now = {
      rows: displayed.rows,
      epoch: level.data.state().snapshot.epoch,
    };
    const before = lastQuery.get(path);
    if (before && before.rows === now.rows) return;
    lastQuery.set(path, now);
    geometry.setLevelRows(path, {
      rows: displayed.rows,
      indexById: displayed.rowIndexById,
      queryChanged: !!before && before.epoch !== now.epoch,
    });
  }

  // Which rows show child levels, and which.
  function syncExpansion(path: GridPath, entry: TrackedLevel): void {
    const childLevels = runtime.level(path).childLevels;
    if (!childLevels) return;
    const shown = childLevels.shown();
    for (const rowId of entry.shown.keys()) {
      if (!shown.has(rowId)) geometry.setChildLevels(path, rowId, []);
    }
    for (const [rowId, children] of shown) {
      geometry.setChildLevels(
        path,
        rowId,
        children.map((child) => child.path),
      );
    }
    entry.shown = shown;
  }

  function track(path: GridPath): void {
    const level = runtime.level(path);
    const onRows = () =>
      geometry.batch(() => {
        const current = tracked.get(path);
        if (!current || !live()) return;
        syncRows(path);
        syncExpansion(path, current);
        syncChrome(path, current);
      });
    const onSource = () =>
      geometry.batch(() => {
        const current = tracked.get(path);
        if (current && live()) syncChrome(path, current);
      });
    const onShown = () =>
      geometry.batch(() => {
        const current = tracked.get(path);
        if (current && live()) syncExpansion(path, current);
      });
    const unsubscribeRows = level.subscribeDisplayedRows(onRows);
    const unsubscribeSource = level.data.subscribe(onSource);
    const unsubscribeShown = level.childLevels?.subscribeShown(onShown);
    const entry: TrackedLevel = {
      unsubscribe: () => {
        unsubscribeRows();
        unsubscribeSource();
        unsubscribeShown?.();
      },
      shown: new Map(),
      chromeKind: "",
      measuredChrome: null,
    };
    tracked.set(path, entry);
    const columns = options.levelColumns?.({ path, schema: level.schema });
    if (columns) geometry.setLevelColumns(path, columns);
    syncRows(path);
    syncExpansion(path, entry);
    syncChrome(path, entry);
  }

  function syncRegistry(): void {
    if (!live()) return;
    geometry.batch(() => {
      const registered = new Set(
        runtime.registeredLevels().map((level) => level.path),
      );
      // The row blocks of the parents follow from their `subscribeShown`.
      for (const [path, entry] of tracked) {
        if (registered.has(path)) continue;
        entry.unsubscribe();
        tracked.delete(path);
        lastQuery.delete(path);
        geometry.removeLevel(path);
      }
      for (const path of registered) {
        if (tracked.has(path)) continue;
        track(path);
      }
    });
  }

  const unsubscribeRegistry = runtime.subscribeLevels(syncRegistry);
  syncRegistry();

  return {
    geometry,
    measureLevelChrome(path, chrome) {
      const entry = tracked.get(path);
      if (!entry) return;
      entry.measuredChrome = chrome;
      geometry.setLevelChrome(path, chrome);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeRegistry();
      for (const entry of tracked.values()) entry.unsubscribe();
      tracked.clear();
      geometry.dispose();
      options.idle?.dispose();
    },
  };
}
