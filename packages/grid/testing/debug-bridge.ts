// The debug bridge (the "peek-inside window"): a live GridRuntime turned into
// plain JSON, for the property-test page to expose as `window.__nuagridDebug`.
// It gives the property tests facts that are not on the screen: raw cell
// values, the grid's own idea of the cursor and selection, render counts and
// data-source counters. The types below are its contract with the readers.
//
// Rules this file keeps:
//
// - Public API only, and no runtime import from the grid at all: only `import
//   type`. The fixture passes in the helpers it needs (`controllerFor`,
//   `cursorManagerFor`, and optionally `trailingEdge` and `makeRowId`), so the
//   page never loads a second copy of the grid.
// - Every bridge function returns plain JSON and never throws, in any runtime
//   state: live, disposed, faulted, or after the bridge's own `dispose()`.
// - Reading never changes runtime state, subscribes, or renders. The only
//   subscriptions are the `runtime.on` listeners, removed by `dispose()`.
//
// Pieces:
//
// - `createDebugRecorders()`: page-level stores that outlive any one runtime:
//   data-source counters, render counts, the last copied text, the event log
//   and recorded observer errors. The fixture creates it once at page load
//   and calls its recorder functions: this module owns the stores, the
//   fixture only feeds them, so they survive the grid being removed. A page
//   that keeps several runtimes apart takes tagged listeners per runtime
//   (`listenersFor`), whose events carry `runtime` and `afterDispose`.
// - `runtimeFailureOf(error)` (bridge-contract.ts, re-exported): whether a
//   read failed because the runtime is disposed or faulted, the one place
//   that reads the runtime's messages.
// - `createDebugBridge(runtime, helpers, options)`: one bridge per runtime,
//   with a `dispose()` the fixture calls on unmount.
// - `createDebugBridgeHost(recorders)`: one stable object for `window` that
//   delegates to the currently mounted bridge and reports "unmounted" in
//   between.
//
// Render-count keys (`renders()`):
//
//   rows:  the row id, exactly as `data-row-id` shows it.
//   cells: built with `cellRenderKey(rowId, colId)` and split back with
//          `parseCellRenderKey(key)`; bridge-contract.ts owns the format.

// Type imports from the modules that define them, not from the package
// entry: the entry reaches the React layer and its CSS modules, which a
// consumer's `tsc` without Vite's client types cannot resolve.
import type { CommitOp } from "../src/core/data-sources/types";
import type { CursorManager } from "../src/core/interaction/cursor-manager";
import type { GridController } from "../src/core/interaction/controller";
import type { GridEvents } from "../src/core/runtime/emitter";
import type { GridLevelRuntime } from "../src/core/runtime/grid-level-runtime";
import type { GridRuntime } from "../src/core/runtime/runtime";
import type { GridPath, RowId, RowKey } from "../src/core/types/identity";
import type { RowCapabilities } from "../src/core/types/capabilities";
import type { LevelRow, LevelRowKind, TreeNode } from "../src/core/types/level-row";
import {
  createDebugCounters,
  type DebugCounters,
} from "./counting-data-source";
import { jsonSafe } from "./json-safe";
import {
  cellRenderKey,
  messageOf,
  runtimeFailureOf,
  type DebugRuntimeState,
} from "./bridge-contract";

export {
  cellRenderKey,
  parseCellRenderKey,
  runtimeFailureOf,
  type DebugRuntimeState,
} from "./bridge-contract";

// ---------------------------------------------------------------------------
// Contract types

export type DebugLevelStatus =
  | "initialLoading"
  | "ready"
  | "refreshing"
  | "initialError"
  | "refreshError";

export type DebugRow = {
  /** Equal to `data-row-id`. Compare with `===`. */
  id: string;
  kind: string;
  /**
   * Tree depth (0 at top level) in a tree level, or in a grouped level (where
   * group rows are the parents); `null` elsewhere and for rows without tree
   * facts (rollups, footers).
   */
  depth: number | null;
  /** The parent's full row id (a group row's in a grouped level); `null` at top level and elsewhere. */
  parentId: string | null;
  /**
   * Tree level: `row.tree.expanded` (`false` for a leaf). Elsewhere, a row
   * whose tree facts have children (a grouped level's group rows):
   * `row.tree.expanded`. Level with child levels: `childLevels.isExpanded(row.id)`
   * (`false` for a row that cannot expand; the DOM then has no
   * `data-expanded`). Otherwise `null`.
   */
  expanded: boolean | null;
  /** Raw cell values by column id; `undefined` is reported as `null`. */
  raw: Record<string, unknown>;
  // Later additions, optional.
  /** `row.rowSelectable`: a row cursor or the row selection can rest on this row. */
  rowSelectable?: boolean;
  /** Tree level only: `row.tree.context` (shown only because a descendant matched the filter). */
  context?: boolean;
  /** `capabilitiesFor(kind).rowCursor`: a row list's cursor can rest on this row. Present only with `capabilitiesFor`. */
  rowCursor?: boolean;
  /** A group row's facts: the grouped column, its key, label and row count. */
  group?: { colId: string; key: unknown; label: string; count: number };
};

export type DebugLevel = {
  path: string;
  status: DebugLevelStatus;
  sort: Array<{ colId: string; direction: "asc" | "desc" }>;
  filter: unknown;
  rows: DebugRow[];
  // Later additions, optional so code written before them still compiles.
  /** `error.message` of `initialError` and `refreshError`, else `null`. */
  error?: string | null;
  /**
   * The parent level and row for a child level, `null` for the root. Present
   * only when the fixture passes `trailingEdge` and `makeRowId`.
   */
  parent?: { path: string; rowId: string } | null;
  /**
   * The level's child-level wrapper is on screen: every ancestor row is
   * displayed and expanded. A shown level has a grid root only once its
   * first load has finished (status not `initialLoading`/`initialError`).
   * Present only when the fixture passes `trailingEdge` and `makeRowId`.
   */
  shown?: boolean;
  /** What `options.appliedQuery(path)` returned; present only with that option. */
  appliedQuery?: unknown;
  /** `data.query.group.current()`: the columns the level is grouped by; absent when the level cannot group. */
  groupBy?: string[] | null;
  /**
   * `capabilitiesFor(kind).writeTo` for each row kind in `rows`. Present only
   * when the fixture passes `capabilitiesFor`.
   */
  rowWriteTo?: Record<string, "source" | "draft" | null>;
  /** Per schema column id: `column.edit.startsOn`, or `null` for a column without `edit`. */
  editStartsOn?: Record<string, string[] | null>;
  /** The level's column ids in schema order (the order the grid lays out tracks in). */
  columns?: string[];
  /**
   * The row-header column: its id for `{ column }`, the string
   * `"empty-selectable-cell"` or `"none"` otherwise.
   */
  rowHeaderColumn?: string;
  /**
   * What `options.columnGeometry(path)` returned: one width in px per entry
   * of `columns`, in the same order, and the left offset of each (from the
   * level's first track). Present only with that option.
   */
  columnGeometry?: DebugColumnGeometry | null;
};

/**
 * Column widths and offsets of one level, for the virtualization
 * properties. `source` says where they came from: `"model"` once the runtime
 * holds column widths, `"dom-tracks"` while the fixture reads the resolved
 * track list (which includes columns with no mounted cells).
 */
export type DebugColumnGeometry = {
  source: string;
  widths: number[];
  offsets: number[];
};

export type DebugCoord = { rowId: string; colId: string };

export type DebugLevelInteraction = {
  cellSelection: { anchor: DebugCoord; head: DebugCoord } | null;
  editing: DebugCoord | null;
  /** The effective selection in displayed order, as `aria-selected` shows it. */
  selectedRowIds: string[];
  /** Optional addition: `level.activeRow()?.rowId`, set under cell-grid presets too. */
  activeRow?: string | null;
};

export type DebugInteraction = {
  cellCursor: { path: string; rowId: string; colId: string } | null;
  rowCursor: { path: string; rowId: string } | null;
  perLevel: Record<string, DebugLevelInteraction>;
  /** Optional addition: `runtime.interaction.selectedRows`, the configured row selection. */
  selectedRows?: unknown;
};

export type DebugEvent = {
  type: string;
  payload: unknown;
  /** Optional addition: 1-based, increasing across the page, never reused. */
  seq?: number;
  /** Optional addition: the runtime tag given to `listenersFor`; absent from `eventListeners`. */
  runtime?: number;
  /** Optional addition: whether that runtime was disposed when it emitted (`listenersFor` only). */
  afterDispose?: boolean;
};

export type DebugObserverError = { seq: number; message: string };

/** The bridge's contract, plus optional later additions. */
export type DebugBridge = {
  runtime(): DebugRuntimeState;
  levels(): DebugLevel[];
  interaction(): DebugInteraction;
  counters(): Record<string, number>;
  renders(): { rows: Record<string, number>; cells: Record<string, number> };
  resetRenders(): void;
  events(): DebugEvent[];
  lastCopy(): string | null;
  // Later additions, optional.
  /** Why the runtime is `disposed` or `faulted`; `null` when live or unmounted. */
  runtimeMessage?(): string | null;
  /** How many event-log entries were dropped from the front of the ring. */
  eventsDropped?(): number;
  /** Errors recorded through `recorders.recordObserverError`, most recent last. */
  observerErrors?(): DebugObserverError[];
  /** Unexpected errors the bridge caught while reading (should stay empty). */
  bridgeErrors?(): string[];
  /** `runtime.interaction` as plain JSON; `null` when unmounted, disposed or faulted. */
  interactionConfig?(): unknown;
  /**
   * Per registered level path, the schema's column ids in schema order: the
   * full column order a column window is a slice of. Empty when unmounted.
   */
  columns?(): Record<string, string[]>;
  /**
   * Whether the grid mounts only a window of its rows or columns, as the page
   * declared it (`DebugBridgeOptions.windowing`). The windowed rules hold the
   * DOM to the whole list unless this says a window is on.
   */
  windowing?(): DebugWindowing;
};

/**
 * What the page declares about virtualization. Today's grid has no window,
 * so the default is `{ rows: false, columns: false }`. A page that turns a
 * window on says so here, and may name extra rows or columns its design
 * always mounts (frozen columns, a column being resized) per level path.
 * The cursor, editing and selection-anchor rows and columns, the
 * row-selection column and the ancestors of pinned rows count as pinned
 * without being listed.
 */
export type DebugWindowing = {
  rows: boolean;
  columns: boolean;
  pinnedRows?: Record<string, string[]>;
  pinnedColumns?: Record<string, string[]>;
};

/** What `createDebugBridge` returns: the full bridge plus `dispose()`. */
export type MountedDebugBridge = Required<DebugBridge> & { dispose(): void };

// ---------------------------------------------------------------------------
// Recorders: page-level stores

export type DebugGridListeners = {
  [E in keyof GridEvents]: (payload: GridEvents[E]) => void;
};

export type DebugRecorders = {
  /** Data-source counters; pass to `countingGridDataSource`. */
  readonly counters: DebugCounters;
  /** Count one render of a data row (from `rowAttributes`). */
  recordRowRender(rowId: string): void;
  /** Count one render of a cell (from a column's `renderCell`). */
  recordCellRender(rowId: string, colId: string): void;
  /** Record the text the grid last wrote to the clipboard. */
  setLastCopy(text: string | null): void;
  /** Pass as `RuntimeArgs.onObserverError`. Never throws. */
  recordObserverError(error: unknown): void;
  /**
   * Listeners that write to the event log. Pass them as `RuntimeArgs.on` to
   * see the events emitted during construction (an in-memory root's first
   * `levelStatusChanged`), and then mount the bridge with
   * `{ events: "installed" }` so it does not attach a second set.
   */
  readonly eventListeners: DebugGridListeners;
  /**
   * Listeners that write to the same event log, each entry tagged with
   * `runtime` and with `afterDispose` (what `isDisposed()` said when the
   * event arrived). For a page that keeps several runtimes apart; pass them
   * as `RuntimeArgs.on` like `eventListeners`.
   */
  listenersFor(runtime: number, isDisposed: () => boolean): DebugGridListeners;
  /** Read side, used by the bridge. */
  readonly read: RecorderReads;
};

type RecorderReads = {
  counters(): Record<string, number>;
  renders(): { rows: Record<string, number>; cells: Record<string, number> };
  resetRenders(): void;
  events(): DebugEvent[];
  eventsDropped(): number;
  lastCopy(): string | null;
  observerErrors(): DebugObserverError[];
};

export type DebugRecorderOptions = {
  /** Event-log ring size (default 200). */
  eventLogSize?: number;
  /** Observer-error ring size (default 50); `counters().observerErrors` counts all. */
  observerErrorLogSize?: number;
};

export function createDebugRecorders(
  options: DebugRecorderOptions = {},
): DebugRecorders {
  const eventLogSize = Math.max(1, options.eventLogSize ?? 200);
  const errorLogSize = Math.max(1, options.observerErrorLogSize ?? 50);
  const counters = createDebugCounters();
  const rowRenders = new Map<string, number>();
  const cellRenders = new Map<string, number>();
  const eventLog: DebugEvent[] = [];
  let eventSeq = 0;
  let eventsDropped = 0;
  const errorLog: DebugObserverError[] = [];
  let errorSeq = 0;
  let lastCopy: string | null = null;

  type EventTag = { runtime: number; isDisposed: () => boolean };

  function pushEvent(tag: EventTag | null, type: string, payload: () => unknown): void {
    let safePayload: unknown;
    try {
      safePayload = payload();
    } catch (error) {
      safePayload = { sanitiseError: messageOf(error) };
    }
    const entry: DebugEvent = { seq: ++eventSeq, type, payload: safePayload };
    if (tag) {
      entry.runtime = tag.runtime;
      try {
        entry.afterDispose = tag.isDisposed();
      } catch {
        entry.afterDispose = false;
      }
    }
    eventLog.push(entry);
    if (eventLog.length > eventLogSize) {
      eventLog.shift();
      eventsDropped++;
    }
  }

  const listeners = (tag: EventTag | null): DebugGridListeners => {
    const push = (type: string, payload: () => unknown) => pushEvent(tag, type, payload);
    return {
      saved: (e) =>
        push("saved", () => ({
          path: e.path,
          op: opJson(e.op),
          ...("value" in e ? { value: jsonSafe(e.value) } : {}),
          ...(e.node ? { node: nodeJson(e.node) } : {}),
          ...(e.draftKey !== undefined ? { draftKey: e.draftKey } : {}),
        })),
      failed: (e) =>
        push("failed", () => ({
          path: e.path,
          op: opJson(e.op),
          mark: e.mark,
          reason: e.reason,
        })),
      cellSelectionChanged: (e) =>
        push("cellSelectionChanged", () => ({
          path: e.path,
          selection: e.selection
            ? {
                anchor: coordJson(e.selection.anchor),
                head: coordJson(e.selection.head),
              }
            : null,
        })),
      rowSelectionChanged: (e) =>
        push("rowSelectionChanged", () => ({
          path: e.path,
          selection: e.selection ? [...e.selection].map(String) : null,
        })),
      rowActivated: (e) =>
        push("rowActivated", () => ({
          activeRow: { path: e.activeRow.level.path, rowId: e.activeRow.row.id },
          trigger: jsonSafe(e.trigger),
        })),
      levelStatusChanged: (e) =>
        push("levelStatusChanged", () => ({
          path: e.path,
          status: e.status,
          error: e.error === undefined ? null : messageOf(e.error),
        })),
      phantomRowKeyMoved: (e) =>
        push("phantomRowKeyMoved", () => ({
          path: e.path,
          from: e.from,
          to: e.to,
        })),
      cellActivationError: (e) =>
        push("cellActivationError", () => ({
          path: e.path,
          coord: coordJson(e.coord),
          trigger: jsonSafe(e.trigger),
          error: messageOf(e.error),
        })),
      treeExpansionChanged: (e) =>
        push("treeExpansionChanged", () => ({
          path: e.path,
          rowId: e.rowId,
          expanded: e.expanded,
        })),
      groupExpansionChanged: (e) =>
        push("groupExpansionChanged", () => ({
          path: e.path,
          rowId: e.rowId,
          expanded: e.expanded,
        })),
    };
  };
  const eventListeners = listeners(null);

  const bump = (map: Map<string, number>, key: string) => {
    map.set(key, (map.get(key) ?? 0) + 1);
  };

  return {
    counters,
    recordRowRender(rowId) {
      bump(rowRenders, String(rowId));
    },
    recordCellRender(rowId, colId) {
      bump(cellRenders, cellRenderKey(String(rowId), String(colId)));
    },
    setLastCopy(text) {
      lastCopy = text === null ? null : String(text);
    },
    recordObserverError(error) {
      try {
        counters.observerErrors++;
        errorLog.push({ seq: ++errorSeq, message: messageOf(error) });
        if (errorLog.length > errorLogSize) errorLog.shift();
      } catch {
        // Never let the error channel throw back into the runtime.
      }
    },
    eventListeners,
    listenersFor: (runtime, isDisposed) => listeners({ runtime, isDisposed }),
    read: {
      counters: () => ({ ...counters }),
      renders: () => ({
        rows: Object.fromEntries(rowRenders),
        cells: Object.fromEntries(cellRenders),
      }),
      resetRenders: () => {
        rowRenders.clear();
        cellRenders.clear();
      },
      events: () => eventLog.map((entry) => ({ ...entry })),
      eventsDropped: () => eventsDropped,
      lastCopy: () => lastCopy,
      observerErrors: () => errorLog.map((entry) => ({ ...entry })),
    },
  };
}

function coordJson(coord: { rowId: RowId; colId: string }): DebugCoord {
  return { rowId: coord.rowId, colId: coord.colId };
}

function nodeJson(node: TreeNode): { rowKey: string; levelName: string } {
  return { rowKey: node.rowKey, levelName: node.levelName };
}

function opJson(op: CommitOp): unknown {
  switch (op.kind) {
    case "set":
      return {
        kind: op.kind,
        rowKey: op.rowKey,
        colId: op.colId,
        value: jsonSafe(op.value),
      };
    case "insert":
      return {
        kind: op.kind,
        node: nodeJson(op.node),
        ...(op.atIndex !== undefined ? { atIndex: op.atIndex } : {}),
      };
    case "remove":
      return { kind: op.kind, rowKey: op.rowKey };
  }
}

// ---------------------------------------------------------------------------
// The bridge

export type DebugBridgeHelpers = {
  /** The package's `controllerFor`. */
  controllerFor(runtime: GridRuntime, path: GridPath): GridController;
  /** The package's `cursorManagerFor`. */
  cursorManagerFor(runtime: GridRuntime): CursorManager;
  /** The package's `trailingEdge`; with `makeRowId`, enables `parent` and `shown`. */
  trailingEdge?(path: GridPath): {
    parentPath: GridPath;
    parentRowKey: RowKey;
    childLevelName: string;
  } | null;
  /** The package's `makeRowId`; with `trailingEdge`, enables `parent` and `shown`. */
  makeRowId?(path: GridPath, rowKey: RowKey): RowId;
  /** The package's `capabilitiesFor`; enables `rowWriteTo`. */
  capabilitiesFor?(kind: LevelRowKind): RowCapabilities;
};

export type DebugBridgeOptions = {
  /** Page-level stores; a private set is created when omitted. */
  recorders?: DebugRecorders;
  /**
   * Column ids reported in `rows[].raw`. Default: the level schema's column
   * ids. Ids a level does not have are skipped.
   */
  rawColumns?: readonly string[];
  /**
   * `"attach"` (default): the bridge attaches `recorders.eventListeners` with
   * `runtime.on` and removes them on `dispose()`. `"installed"`: the fixture
   * already passed them as `RuntimeArgs.on`; the bridge attaches nothing.
   */
  events?: "attach" | "installed";
  /** The query the displayed rows of `path` were fetched with (fake backend echo). */
  appliedQuery?: (path: string) => unknown;
  /** What `windowing()` reports. Default: no window. */
  windowing?: () => DebugWindowing;
  /**
   * Column widths for `path`, in the order of the level's schema columns.
   * The runtime has no column geometry yet, so the page supplies it.
   */
  columnGeometry?: (path: string, columnIds: readonly string[]) => DebugColumnGeometry | null;
};

const NO_WINDOW: DebugWindowing = { rows: false, columns: false };

type RowCacheEntry = Omit<DebugRow, "expanded">;

const BRIDGE_ERROR_LOG_SIZE = 20;

export function createDebugBridge(
  runtime: GridRuntime,
  helpers: DebugBridgeHelpers,
  options: DebugBridgeOptions = {},
): MountedDebugBridge {
  const recorders = options.recorders ?? createDebugRecorders();
  const rawColumns = options.rawColumns;
  let held: GridRuntime | null = runtime;
  let lastFailure: { state: "disposed" | "faulted"; message: string } | null =
    null;
  const bridgeErrors: string[] = [];
  const rowCache = new WeakMap<LevelRow, RowCacheEntry>();
  const unsubscribes: Array<() => void> = [];

  if ((options.events ?? "attach") === "attach") {
    try {
      const listeners = recorders.eventListeners;
      for (const name of Object.keys(listeners) as Array<keyof GridEvents>) {
        unsubscribes.push(
          runtime.on(
            name,
            listeners[name] as (payload: GridEvents[typeof name]) => void,
          ),
        );
      }
    } catch (error) {
      // A runtime that is already disposed or faulted accepts no listeners.
      classify(error);
    }
  }

  function noteBridgeError(error: unknown): void {
    bridgeErrors.push(messageOf(error));
    if (bridgeErrors.length > BRIDGE_ERROR_LOG_SIZE) bridgeErrors.shift();
  }

  // Records why a read failed. Disposed and faulted are expected states; any
  // other error is a bridge or grid bug worth seeing in `bridgeErrors()`.
  function classify(error: unknown): void {
    const state = runtimeFailureOf(error);
    if (state) {
      lastFailure = { state, message: messageOf(error) };
    } else {
      noteBridgeError(error);
    }
  }

  function read<T>(fallback: () => T, body: (runtime: GridRuntime) => T): T {
    const current = held;
    if (!current) return fallback();
    try {
      return body(current);
    } catch (error) {
      classify(error);
      return fallback();
    }
  }

  function runtimeState(): DebugRuntimeState {
    const current = held;
    if (!current) return "unmounted";
    try {
      current.registeredLevels();
      return "live";
    } catch (error) {
      classify(error);
      return lastFailure?.state ?? "faulted";
    }
  }

  function rowJson(
    level: GridLevelRuntime,
    columnIds: readonly string[],
    row: LevelRow,
  ): DebugRow {
    // The row kinds that carry tree facts have a `tree` field.
    const tree = "tree" in row ? row.tree : undefined;
    let cached = rowCache.get(row);
    if (!cached) {
      const raw: Record<string, unknown> = {};
      for (const colId of columnIds) {
        raw[colId] = jsonSafe(row.columns[colId]);
      }
      cached = {
        id: row.id,
        kind: row.kind,
        depth: tree ? tree.depth : null,
        parentId: tree ? tree.parentId : null,
        raw,
        rowSelectable: row.rowSelectable,
        ...(helpers.capabilitiesFor
          ? { rowCursor: helpers.capabilitiesFor(row.kind).rowCursor }
          : {}),
        ...(tree ? { context: tree.context } : {}),
        ...("group" in row
          ? {
              group: {
                colId: String(row.group.colId),
                key: jsonSafe(row.group.key),
                label: row.group.label,
                count: row.group.count,
              },
            }
          : {}),
      };
      rowCache.set(row, cached);
    }
    // Read from the row's own tree facts, as `GridRow` does for
    // `aria-expanded`: in a tree level every row with tree facts reports
    // them, elsewhere only a row they give children (a group row).
    let expanded: boolean | null = null;
    if (level.tree) {
      expanded = tree ? tree.expanded : null;
    } else if (tree && tree.childCount > 0) {
      expanded = tree.expanded;
    } else if (level.childLevels) {
      expanded = level.childLevels.isExpanded(row.id);
    }
    return { ...cached, raw: { ...cached.raw }, expanded };
  }

  function columnIdsOf(level: GridLevelRuntime): string[] {
    const schemaIds = level.schema.columns.map((column) => String(column.id));
    if (!rawColumns) return schemaIds;
    const known = new Set(schemaIds);
    return rawColumns.filter((id) => known.has(id));
  }

  function levels(): DebugLevel[] {
    return read(
      () => [],
      (current) => {
        const registered = current.registeredLevels();
        const byPath = new Map<string, GridLevelRuntime>();
        for (const level of registered) byPath.set(level.path, level);
        const shownMemo = new Map<string, boolean>();
        const { trailingEdge, makeRowId } = helpers;
        const lineage = trailingEdge && makeRowId ? { trailingEdge, makeRowId } : null;

        const parentOf = (level: GridLevelRuntime) => {
          if (!lineage) return null;
          const edge = lineage.trailingEdge(level.path);
          if (!edge) return null;
          return {
            path: edge.parentPath as string,
            rowId: lineage.makeRowId(edge.parentPath, edge.parentRowKey) as string,
          };
        };

        const shownOf = (level: GridLevelRuntime): boolean => {
          const memo = shownMemo.get(level.path);
          if (memo !== undefined) return memo;
          const parent = parentOf(level);
          let shown = true;
          if (parent) {
            const parentLevel = byPath.get(parent.path);
            shown =
              parentLevel !== undefined &&
              shownOf(parentLevel) &&
              parentLevel.childLevels !== null &&
              parentLevel.childLevels.isExpanded(parent.rowId as RowId);
          }
          shownMemo.set(level.path, shown);
          return shown;
        };

        return registered.map((level) => {
          const state = level.data.state();
          const sort = level.data.query?.sort?.current() ?? [];
          const filter = level.data.query?.filter?.current();
          const columnIds = columnIdsOf(level);
          const displayed = level.displayedRows().rows;
          const entry: DebugLevel = {
            path: level.path,
            status: state.status,
            sort: sort.map((s) => ({ colId: String(s.colId), direction: s.direction })),
            filter: jsonSafe(filter),
            rows: displayed.map((row) => rowJson(level, columnIds, row)),
            error:
              state.status === "initialError" || state.status === "refreshError"
                ? messageOf(state.error)
                : null,
          };
          if (lineage) {
            entry.parent = parentOf(level);
            entry.shown = shownOf(level);
          }
          if (level.data.query?.group) {
            const groupBy = level.data.query.group.current();
            entry.groupBy = groupBy ? groupBy.map(String) : null;
          }
          if (helpers.capabilitiesFor) {
            const writeTo: Record<string, "source" | "draft" | null> = {};
            for (const row of displayed) {
              if (!(row.kind in writeTo)) writeTo[row.kind] = helpers.capabilitiesFor(row.kind).writeTo;
            }
            entry.rowWriteTo = writeTo;
          }
          const startsOn: Record<string, string[] | null> = {};
          for (const column of level.schema.columns) {
            startsOn[String(column.id)] = column.edit ? [...column.edit.startsOn] : null;
          }
          entry.editStartsOn = startsOn;
          const schemaIds = level.schema.columns.map((column) => String(column.id));
          entry.columns = schemaIds;
          const rowHeader = level.schema.rowHeaderColumn;
          entry.rowHeaderColumn =
            typeof rowHeader === "object" ? String(rowHeader.column) : rowHeader;
          if (options.columnGeometry) {
            let geometry: DebugColumnGeometry | null;
            try {
              geometry = options.columnGeometry(level.path, schemaIds);
            } catch (error) {
              noteBridgeError(error);
              geometry = null;
            }
            entry.columnGeometry = geometry ? (jsonSafe(geometry) as DebugColumnGeometry) : null;
          }
          if (options.appliedQuery) {
            let applied: unknown;
            try {
              applied = options.appliedQuery(level.path);
            } catch (error) {
              noteBridgeError(error);
              applied = null;
            }
            entry.appliedQuery = jsonSafe(applied);
          }
          return entry;
        });
      },
    );
  }

  function emptyInteraction(): DebugInteraction {
    return { cellCursor: null, rowCursor: null, perLevel: {} };
  }

  function interaction(): DebugInteraction {
    return read(emptyInteraction, (current) => {
      const cursors = helpers.cursorManagerFor(current);
      const cell = cursors.currentCellCursor();
      const row = cursors.currentRowCursor();
      const perLevel: Record<string, DebugLevelInteraction> = {};
      for (const level of current.registeredLevels()) {
        const state = helpers.controllerFor(current, level.path).getState();
        const selection = state.cellSelection;
        const editing = state.editing;
        perLevel[level.path] = {
          cellSelection: selection
            ? { anchor: coordJson(selection.anchor), head: coordJson(selection.head) }
            : null,
          editing: editing ? coordJson(editing.coord) : null,
          selectedRowIds: level.selectedRowIds().map(String),
          activeRow: level.activeRow()?.rowId ?? null,
        };
      }
      return {
        cellCursor: cell
          ? { path: cell.path, rowId: cell.rowId, colId: cell.colId }
          : null,
        rowCursor: row ? { path: row.path, rowId: row.rowId } : null,
        perLevel,
        selectedRows: jsonSafe(current.interaction.selectedRows),
      };
    });
  }

  // The recorder reads never touch the runtime, but are guarded anyway: no
  // bridge function may throw.
  function guarded<T>(fallback: () => T, body: () => T): T {
    try {
      return body();
    } catch (error) {
      noteBridgeError(error);
      return fallback();
    }
  }

  return {
    runtime: () => guarded(() => "faulted" as const, runtimeState),
    runtimeMessage: () =>
      guarded(
        () => null,
        () => {
          const state = runtimeState();
          return state === "disposed" || state === "faulted"
            ? (lastFailure?.message ?? null)
            : null;
        },
      ),
    levels: () => guarded(() => [], levels),
    interaction: () => guarded(emptyInteraction, interaction),
    counters: () => guarded(() => ({}), recorders.read.counters),
    renders: () => guarded(() => ({ rows: {}, cells: {} }), recorders.read.renders),
    resetRenders: () => guarded(() => undefined, recorders.read.resetRenders),
    events: () => guarded(() => [], recorders.read.events),
    eventsDropped: () => guarded(() => 0, recorders.read.eventsDropped),
    lastCopy: () => guarded(() => null, recorders.read.lastCopy),
    observerErrors: () => guarded(() => [], recorders.read.observerErrors),
    bridgeErrors: () => [...bridgeErrors],
    interactionConfig: () =>
      read(() => null, (current) => jsonSafe(current.interaction)),
    columns: () =>
      guarded(
        () => ({}),
        () =>
          read(
            () => ({}),
            (current) => {
              const out: Record<string, string[]> = {};
              for (const level of current.registeredLevels()) {
                out[level.path] = level.schema.columns.map((column) => String(column.id));
              }
              return out;
            },
          ),
      ),
    windowing: () =>
      guarded(
        () => ({ ...NO_WINDOW }),
        () => {
          const declared = options.windowing ? options.windowing() : NO_WINDOW;
          return jsonSafe(declared) as DebugWindowing;
        },
      ),
    dispose() {
      for (const unsubscribe of unsubscribes.splice(0)) {
        try {
          unsubscribe();
        } catch {
          // The runtime may already be disposed; its emitter is cleared then.
        }
      }
      held = null;
      lastFailure = null;
    },
  };
}

// ---------------------------------------------------------------------------
// The stable object on `window`

export type DebugBridgeHost = {
  /** Assign this once to `window.__nuagridDebug`; it never changes identity. */
  readonly bridge: Required<DebugBridge>;
  /**
   * Builds a bridge for a runtime that now exists and makes it current,
   * disposing any previous one. Returns the unmount function, which disposes
   * it; afterwards `runtime()` reports `"unmounted"`.
   */
  mount(
    runtime: GridRuntime,
    helpers: DebugBridgeHelpers,
    options?: Omit<DebugBridgeOptions, "recorders">,
  ): () => void;
};

export function createDebugBridgeHost(recorders: DebugRecorders): DebugBridgeHost {
  const idle = createIdleBridge(recorders);
  let current: MountedDebugBridge | null = null;
  const active = (): Required<DebugBridge> => current ?? idle;

  const bridge: Required<DebugBridge> = {
    runtime: () => active().runtime(),
    runtimeMessage: () => active().runtimeMessage(),
    levels: () => active().levels(),
    interaction: () => active().interaction(),
    counters: () => active().counters(),
    renders: () => active().renders(),
    resetRenders: () => active().resetRenders(),
    events: () => active().events(),
    eventsDropped: () => active().eventsDropped(),
    lastCopy: () => active().lastCopy(),
    observerErrors: () => active().observerErrors(),
    bridgeErrors: () => active().bridgeErrors(),
    interactionConfig: () => active().interactionConfig(),
    columns: () => active().columns(),
    windowing: () => active().windowing(),
  };

  return {
    bridge,
    mount(runtime, helpers, options = {}) {
      current?.dispose();
      const mounted = createDebugBridge(runtime, helpers, { ...options, recorders });
      current = mounted;
      return () => {
        mounted.dispose();
        if (current === mounted) current = null;
      };
    },
  };
}

function createIdleBridge(recorders: DebugRecorders): Required<DebugBridge> {
  const bridge = createDebugBridge(
    null as unknown as GridRuntime,
    {
      controllerFor: () => {
        throw new Error("unmounted");
      },
      cursorManagerFor: () => {
        throw new Error("unmounted");
      },
    },
    { recorders, events: "installed" },
  );
  bridge.dispose();
  return bridge;
}
