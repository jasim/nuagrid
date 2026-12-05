// The runtime is a plain TypeScript value that owns the grid's live resources.
// See README.md for the reader-facing lifecycle, subscription guide, ordering
// rules, and module map.
//
// The runtime holds a `GridSchema` + `GridDataSource`, derives
// `SchemaTopology` once, and registers child sources as rows are expanded.
// Sources publish display-ready nodes and lifecycle state; source or host
// capabilities own query/loading policy. The runtime owns expansion,
// phantoms, mutation events, and per-path displayed-row stores that derive
// `DisplayedRowsInput` into full rows plus row sequences. There is no
// `applyTransaction` and no `nodes/sort/filter/page` map in the runtime.
//
// Four non-interfering channels. Grid state lives in exactly four
// channels, each with its own mechanism and lifetime. A change in one
// channel never causes subscribers of another channel to wake up:
//
//   1. STATIC — props and context (`GridRuntimeProvider` + a runtime
//      value). Schema, level columns, level options, column
//      renderers/editors. Changes only when the input `GridSchema` is
//      replaced.
//
//   2. TRANSIENT — `GridController`, one Zustand store per `GridPath`.
//      Selection, focus, editing. Each path's controller is independent;
//      a selection change in one path never wakes subscribers in another.
//
//   3. STRUCTURAL — `GridCoordinator`, one Zustand store per runtime.
//      Cross-path concerns: expansion and active path. Boundary
//      navigation resolves on demand through visible-order helpers and
//      dispatches focus directly to the target controller — no
//      pendingFocus mailbox.
//
//   4. DATA — `LevelDataSource` (per `GridPath`). Publishes nodes that are
//      already shaped for display, optional footers, lifecycle state, and
//      optional query/write capabilities. The runtime never owns data or
//      page state; it receives a `GridDataSource` from the host and
//      registers sources as paths are expanded.
//
// The runtime is also the single seam through which writes flow:
// `writeCell`, `applyChanges`, `createRow`, `removeRow`, and
// `commitPhantomRow` look up the source for that path and put the write in
// its log (`LevelWrites`); the host hears `saved` or `failed` once the source
// reports the answer. All write verbs throw if the resolved source is
// readonly.
//
// Source lifecycle: the registry is keyed on
// `(parentPath, parentRowKey, childLevelName)`; a row's first expansion
// resolves the child source via `gridDataSource.resolveChild(...)` and
// installs it. Collapsing leaves the entry — re-expanding reuses it
// (the registry guarantees `resolveChild` is invoked at most once per
// key per runtime lifetime). `dispose()` tears down every entry, the
// data-source itself, the phantom channel, then the controllers.
//
// For the four-channel invariant this wires together, see `index.ts`.
//
// Row interaction theory in one place:
//
//   - `activeRowFor(path)` is the canonical read for the active row. In a
//     cell-grid it is derived from the cell cursor when configured; in a
//     row-list it is derived from that path's live row focus.
//
//   - `runtime.activeRow()` is the application projection across paths. It
//     resolves the global cursor to its live level and displayed row, and its
//     subscription follows both cursor movement and changes to that row.
//
//   - `selectedRowsFor(path)` is the canonical read for selected operation
//     targets. It may be disabled, derived from active row, or read from the
//     path-local stored row selection depending on `interaction.selectedRows`.
//
//   - `rowInteraction` commands mutate operation targets without moving either
//     cursor, except for the explicitly cursor-shaped commands. This lets a
//     checkbox column be ordinary presentation chrome on top of headless
//     runtime primitives.
//
// Level row interaction reads are path-scoped. A `GridPath` names one rendered
// grid part: the root level, an expanded child level under a row, or a deeper
// descendant. The global active-row projection is singular because both cursor
// modes have one global cursor. Row selection remains path-scoped; page-level
// commands must choose their scope and aggregate those projections explicitly.
//
// Row operation targets are a command-level idea. They may be sourced from
// explicit row selection, rows covered by cell selection, or active-row
// fallback, but that projection should stay separate from stored rowSelection
// so cell-grid and row-list interaction state remain independent.

import { capabilitiesFor, rowCanExpand } from "../types/capabilities";
import {
  canHoldCellCursor,
  canHoldRowCursor,
} from "../types/level-row-traversal";
import {
  childPath as makeChildPath,
  coordsEqual,
  decomposePath,
  kindOfRowId,
  makeLevelRowId,
  makeRowId,
  pathOfRowId,
  phantomKeyFromDisplayedRowId,
  rootPath,
  rowKeyOfRowId,
  trailingEdge,
} from "../types/identity";
import type {
  CellCursor,
  ColId,
  Coord,
  GridPath,
  RowId,
  RowKey,
} from "../types/identity";
import {
  CELL_EDITING_GRID,
  type GridInteractionConfig,
  type RowActivationTrigger,
} from "../types/interaction";
import { assertValidInteraction } from "../interaction/validate-interaction";
import type {
  RowCursor,
  RowInteractionSnapshot,
  RowInteractionStatus,
  RowSelection,
} from "../types/row-selection";
import {
  activeRowFor,
  isSelectableRow,
  makeRowSelection,
  rowIdsInRowSelection,
  selectedRowsFor,
  storedRowSelectionMode,
} from "../types/row-selection";
import type {
  DisplayedRows,
  DisplayedRowSequence,
  LevelRow,
  PhantomRow,
  PhantomRowsConfig,
  TreeNode,
} from "../types/level-row";
import { draftAcceptsEdits } from "../types/level-row";
import type {
  CellActionApi,
  CellActivationContext,
  CellRenderActivation,
  CellActivationTrigger,
  ColumnSchema,
  GridSchema,
  ParseResult,
  LevelSchema,
} from "../types/schema";
import {
  cellActivationOf,
  describeCellActivation,
  levelDefaultExpanded,
} from "../types/schema";
import { treeAncestors, type TreeStructure } from "../types/tree";
import {
  initialExpansion,
  isRowExpanded,
  onlyExpandableRowIds,
  type ExpansionView,
} from "../types/expansion";
import {
  createObserverList,
  reportObserverError,
} from "../observer-notification";
import type {
  CellChange,
  GridDataSource,
  LevelDataSource,
  LevelSnapshot,
  LevelSourceState,
  RuntimeLevelDataSource,
  SourceLoadResult,
} from "../data-sources/types";
import { hasLoaded } from "../data-sources/types";
import { RESET, type NodesChange } from "../data-sources/nodes-change";
import { buildSchemaTopology, type SchemaTopology } from "../schema";
import {
  createGridController,
  type GridController,
  type GridControllerStore,
} from "../interaction/controller";
import {
  createGridCoordinator,
  type GridCoordinatorPublic,
  type GridCoordinatorStore,
} from "../interaction/coordinator";
import {
  createCursorManager,
  type CursorManagerInternal,
} from "../interaction/cursor-manager";
import {
  planCursorContinuation,
  survivingRowNear,
  type CursorContinuation,
  type CursorContinuationRow,
  type RowRemovalRef,
} from "../interaction/cursor-continuation";
import { visibleRows } from "../interaction/visible-order";
import { createEmitter, type GridEvents } from "./emitter";
import { createMailbox } from "./mailbox";
export type GridRowActivatedEvent = GridEvents["rowActivated"];
import { createDraftRows, type DraftRows } from "./draft-rows";
import type { SavedRow } from "./drafts";
import {
  createSourceRegistry,
  type LevelHandle,
  type SourceRefresh,
  type SourceRegistry,
} from "./source-registry";
import { createDisplayedRowsRuntime } from "./displayed-rows";
import {
  createDisplayedTreeExpansionRuntime,
  type DisplayedTreeExpansionRuntime,
} from "./displayed-tree-expansion";
import { dataRowsInGroup } from "../pipeline/stages/with-groups";
import {
  createLoadedBoundaryRuntime,
  type LoadedRowsBoundaryEvent,
} from "./loaded-boundary";
export type { LoadedRowsBoundaryEvent } from "./loaded-boundary";
import { createMutationRuntime } from "./mutations";
import { createDraftRuntime } from "./drafts";
import { createInteractionRuntime } from "./interaction-runtime";
import { createPhantomRowLifecycle } from "./phantom-row-lifecycle";
import {
  createGridLevelRuntime,
  disposeGridLevelRuntime,
  type GridLevelRuntime,
  type GridLevelChildLevels,
  type GridLevelGroups,
  type GridLevelTree,
} from "./grid-level-runtime";
import { createGridActiveRow, type GridActiveRow } from "./grid-active-row";
export type { GridActiveRow } from "./grid-active-row";
import {
  createRowOperations,
  type GridRowOperations,
  type RowOperationTarget,
  type RowOperationsController,
  type RowRemovalCursorToken,
} from "./row-operations";
import {
  resolveCellSelectionRectangle,
  rowsInSelection,
} from "../types/selection";
import { displayedRowById } from "../types/level-row";
import {
  presentationColumnOrder,
  type GridPresentation,
} from "../types/presentation";

export type RuntimeArgs = {
  /** Static levels, columns, and parent-child relationships for this runtime. */
  readonly schema: GridSchema;
  /** Acquires the root source and child sources as paths are registered. */
  readonly dataSource: GridDataSource;
  /** Chooses cell-grid or row-list behavior for the runtime's full lifetime. */
  readonly interaction?: GridInteractionConfig;
  /**
   * Draft rows to start with, keyed by level path. Draft keys must be unique
   * within a path.
   */
  readonly initialDrafts?: ReadonlyMap<GridPath, readonly PhantomRow[]>;
  /** Enables and configures automatic append-row drafts. */
  readonly phantomRows?: PhantomRowsConfig;
  // A host can own displayed-row edge policy for loaded windows. The runtime
  // emits a boundary event and waits for the host/source load promise. After a
  // ready result, it samples displayed rows and lands on the requested edge.
  readonly onLoadedRowsBoundary?: (
    event: LoadedRowsBoundaryEvent,
  ) => Promise<SourceLoadResult> | false;
  /** Initial host event listeners. They are installed before root acquisition. */
  readonly on?: {
    readonly [E in keyof GridEvents]?: (payload: GridEvents[E]) => void;
  };
  /** Receives observer failures without interrupting a runtime transition. */
  readonly onObserverError?: (error: unknown) => void;
};

/** The application-facing control surface for one running grid. */
export type GridRuntime = {
  /** The immutable schema snapshot used by this runtime. */
  readonly schema: GridSchema;
  /** The immutable interaction configuration used by this runtime. */
  readonly interaction: GridInteractionConfig;
  /** The eagerly registered root level. */
  readonly root: GridLevelRuntime;
  /**
   * Returns the current registration for a path.
   * The call fails when the path has not been expanded or was unregistered.
   */
  level(path: GridPath): GridLevelRuntime;
  /** Returns an identity-stable snapshot of current level registrations. */
  registeredLevels(): readonly GridLevelRuntime[];
  /**
   * Whether disposing the grid now would drop something the user is waiting
   * for or can still act on: a write queued or out, or a draft, a pending
   * cell or a mark the user can get to. A host that can't lose edits asks
   * before it unmounts the grid.
   */
  hasUnsavedWork(): boolean;
  /**
   * Observes additions and removals in the level registry. Source state, row
   * data, selection, and ordinary expansion changes do not wake it.
   */
  subscribeLevels(listener: () => void): () => void;
  /** Reads the current row and its latest displayed values. */
  activeRow(): GridActiveRow | null;
  /** Observes active-row identity and displayed-value changes. */
  subscribeActiveRow(listener: () => void): () => void;
  /** Resolves static level schema from a well-formed path. */
  schemaAt(path: GridPath): LevelSchema;
  /** Builds and removes validated row-operation targets across paths. */
  readonly rowOperations: GridRowOperations;
  /**
   * Observes a typed host event. Events describe commands and outcomes; they
   * are separate from the subscriptions used to render current state.
   */
  on<E extends keyof GridEvents>(
    event: E,
    listener: (payload: GridEvents[E]) => void,
  ): () => void;
  /** Stops notifications and releases resources. Repeated calls are safe. */
  dispose(): void;
  /**
   * Whether `dispose()` has run. It never throws, unlike the other reads, so
   * an observer that runs late (a renderer's cleanup, a frame scheduled
   * before the dispose) can check it before it reads anything else.
   */
  isDisposed(): boolean;
};

/**
 * Package-private runtime surface behind the public wrappers in
 * `runtime-controls.ts`, and the runtime's own modules. The renderer
 * (`react/`, `geometry/`, `copy/`) reads none of it: it uses the public API
 * only, as a renderer of its own would.
 */
export type RuntimeKernel = {
  schema: GridSchema;
  schemaTopology: SchemaTopology;
  // Fires every time the child-source registry's key set changes — e.g.
  // when a row's first expansion installs a new child source. Status
  // flips do NOT trigger this; status is read lazily through
  // `snapshotFor` at the call site.
  registeredPaths: () => readonly GridPath[];
  subscribeRegistry: (fn: () => void) => () => void;

  coordinator: GridCoordinatorPublic;
  cursorManager: CursorManagerInternal;
  interaction: GridInteractionConfig;

  activeRowFor: (path: GridPath) => RowCursor | null;
  selectedRowsFor: (path: GridPath) => RowSelection;
  selectedRowIds: (path: GridPath) => readonly RowId[];
  rowInteractionSnapshotFor: (path: GridPath) => RowInteractionSnapshot;
  subscribeActiveRow: (path: GridPath, fn: () => void) => () => void;
  subscribeSelectedRows: (path: GridPath, fn: () => void) => () => void;
  subscribeSelectedRowIds: (path: GridPath, fn: () => void) => () => void;
  subscribeRowInteractionSnapshot: (
    path: GridPath,
    fn: () => void,
  ) => () => void;
  rowInteraction: RowInteractionCommands;

  displayedRowsFor: (path: GridPath) => DisplayedRows;
  displayedRowSequenceFor: (path: GridPath) => DisplayedRowSequence;
  displayedRowFor: (path: GridPath, rowId: RowId) => LevelRow | undefined;
  subscribeDisplayedRowSequence: (path: GridPath, fn: () => void) => () => void;
  subscribeDisplayedRow: (
    path: GridPath,
    rowId: RowId,
    fn: () => void,
  ) => () => void;
  invalidateDisplayedRows: (path: GridPath, change: NodesChange) => void;
  // The parent rows of a level's displayed-rows tree: same-level tree rows
  // (`LevelSchema.tree`) or the group rows of a grouped level. Every method
  // is a no-op or empty read on a path that is neither.
  displayedTreeExpansion: Pick<
    DisplayedTreeExpansionRuntime,
    | "hasChildren"
    | "isExpanded"
    | "expand"
    | "collapse"
    | "toggle"
    | "parentOf"
    | "childrenOf"
  >;
  sourceStateFor: (path: GridPath) => LevelSourceState;
  // The level's raw controller. Obtaining it throws after `dispose()`; a
  // controller already held keeps working after `dispose()` and after its
  // level unregisters, where the public wrapper's reads throw.
  controllerFor: (path: GridPath) => GridController;
  // Schema at a given path. Works for any well-formed GridPath, even when
  // no source has yet been registered for it — the level name is decoded
  // from the path and looked up in `schemaTopology`.
  schemaAt: (path: GridPath) => LevelSchema;
  // Child paths whose source is registered for `(parentPath, rowId)`,
  // returned in schema declaration order. "Materialized" means *source
  // registered*, not *currently expanded*: collapse leaves the source
  // cached. `shownChildLevels` adds the expansion; a collapse reads this
  // directly for the children it hides.
  materializedChildren: (parentPath: GridPath, rowId: RowId) => GridPath[];
  // The child levels shown under `path`'s rows, the public
  // `childLevels.shown()`. Render, geometry and visible-order traversal all
  // mount or walk exactly these.
  shownChildLevels: (
    path: GridPath,
  ) => ReadonlyMap<RowId, readonly GridLevelRuntime[]>;
  // Whether `row` can expand into child levels: its kind can expand
  // (`rowCanExpand`) and the data source says one of its level's child levels
  // can hold rows. Every child-level expansion check reads this.
  rowExpandsIntoChildLevels: (path: GridPath, row: LevelRow) => boolean;
  // Returns the read view for the source registered for `path`, or throws
  // if `path` has not yet been resolved (root is always resolved on first
  // use; child paths are resolved by `coordinator.toggleExpand` via
  // `beforeExpand`). Write verbs are intentionally absent from this view.
  sourceFor: (path: GridPath) => RuntimeLevelDataSource;

  // Single seam for cell writes (mutations.ts): a data row's cell is a set
  // in the source's log, a draft's goes through `setPhantomCells`. Throws
  // when the path has no resolved source, or when a source row is written
  // and the source is readonly. Returns true.
  writeCell: (path: GridPath, coord: Coord, value: unknown) => boolean;
  // Sets cells of rows the level shows as one input: each a set, queued at
  // the back of the log in order.
  applyChanges: (path: GridPath, changes: readonly CellChange[]) => void;
  // Runtime-owned row insertion/removal. These are the host-facing row
  // mutation verbs; the concrete source verbs are private to the runtime.
  createRow: (path: GridPath, node: TreeNode) => Promise<SavedRow>;
  // Plan against the current visible tree before row mutations begin, then
  // apply once so logical focus and DOM focus continue independently of source
  // timing. The host remains responsible for deciding which rows to remove.
  planCursorContinuationForRowRemoval: (
    removals: readonly RowRemovalRef[],
  ) => CursorContinuation;
  applyCursorContinuation: (continuation: CursorContinuation) => void;
  commitPhantomRow: (path: GridPath, rowKey: RowKey) => Promise<SavedRow>;
  // `colId` is the landing column, already resolved by the coordinator.
  phantomBoundaryCellTarget: (
    path: GridPath,
    colId: ColId,
  ) => CellCursor | null;
  phantomBoundaryRowTarget: (path: GridPath) => RowCursor | null;
  requestLoadedRowsBoundary: (event: LoadedRowsBoundaryEvent) => boolean;

  // A host listener's subscription (`observe`).
  observe: <Args extends readonly unknown[]>(
    subscribe: (observer: (...args: Args) => void) => () => void,
    listener: (...args: Args) => void,
  ) => () => void;
  // Handles a user's or the host's intent as one step of the runtime's queue
  // (`Mailbox.command`): the inputs it raises, such as the publish of a write
  // it makes, are handled after it, before the call returns. Made while the
  // runtime is busy, it waits its turn and answers `whenWaiting`.
  command: <T>(run: () => T, whenWaiting: T) => T;
  dispose: () => void;
  /**
   * Whether `dispose` has been called. Observers outside the runtime that a
   * host's renderer releases later (React's passive cleanups) check it
   * before they read the runtime, which throws once it is disposed.
   */
  isDisposed: () => boolean;
  /**
   * Whether `level`'s registration is live: the runtime is neither disposed
   * nor faulted and the registry still holds that registration. Never
   * throws, so the public controller's input ports can answer false for a
   * level that is gone, whatever ended it.
   */
  isLevelLive: (level: GridLevelRuntime) => boolean;
};

export type RowInteractionCommands = {
  selectRow: (path: GridPath, rowId: RowId) => void;
  setRowSelection: (path: GridPath, selection: RowSelection) => void;
  toggleRowSelection: (path: GridPath, rowId: RowId) => void;
  extendRowSelectionTo: (path: GridPath, rowId: RowId) => void;
  clearRowSelection: (path: GridPath) => void;
};

const kernels = new WeakMap<GridRuntime, RuntimeKernel>();

export function runtimeInternalsFor(runtime: GridRuntime): RuntimeKernel {
  const internals = kernels.get(runtime);
  if (!internals) {
    throw new Error("GridRuntime: value was not created by createGridRuntime.");
  }
  return internals;
}

export function createGridRuntime(args: RuntimeArgs): GridRuntime {
  let schema: GridSchema;
  let interaction: GridInteractionConfig;
  let schemaTopology: SchemaTopology;
  let phantoms: DraftRows;
  try {
    schema = snapshotGridSchema(args.schema);
    const configuredInteraction = args.interaction ?? CELL_EDITING_GRID;
    assertValidInteraction(configuredInteraction);
    interaction = snapshotGridInteraction(configuredInteraction);
    schemaTopology = buildSchemaTopology(schema);
    assertRowHeaderInteractionCompatibility(schema, interaction);
    phantoms = createDraftRows({
      sourceState: (path) =>
        sourceRegistry?.has(path) ? sourceRegistry.state(path) : undefined,
      writes: (path) => sourceRegistry?.source(path)?.write,
      levelName: (path) => schemaForPath(path).name,
      post: (input) => mailbox.post(input),
      ...(args.onObserverError ? { onObserverError: args.onObserverError } : {}),
    });
  } catch (error) {
    try {
      args.dataSource.dispose();
    } catch (cleanupError) {
      reportObserverError(cleanupError, args.onObserverError);
    }
    throw error;
  }
  const { dataSource } = args;

  const mailbox = createMailbox((error) =>
    reportObserverError(error, args.onObserverError),
  );
  // An event is an effect: its listeners hear of a step once it is done.
  const emitter = createEmitter(args.onObserverError, mailbox.effect);

  // Wire initial subscriptions before any source can fire — the host
  // wants to observe the very first transitions.
  if (args.on) {
    for (const k of Object.keys(args.on) as Array<keyof GridEvents>) {
      const handler = args.on[k];
      if (handler) emitter.on(k, handler as never);
    }
  }

  // Child-source registry keyed by GridPath. The root path is the only
  // entry whose source comes from `dataSource.rootSource()`; every
  // other entry comes from `dataSource.resolveChild(...)`. Which child paths
  // are registered for (parent, rowId) is the registry's answer, read through
  // `materializedChildren` and `shownChildLevels`.
  const phantomLifecycleSources = new Map<GridPath, LevelDataSource>();
  let sourceRegistry: SourceRegistry;
  let loadedBoundaryRuntime:
    ReturnType<typeof createLoadedBoundaryRuntime> | undefined;
  const phantomLifecycle = createPhantomRowLifecycle({
    config: args.phantomRows,
    getSource: sourceForPhantomLifecycle,
    schemaAt: (path) => schemaForPath(path),
    drafts: phantoms,
    locateNode: (path, rowKey) => sourceRegistry.locateNode(path, rowKey),
    commitPhantomRow: (path, rowKey) => {
      void commitPhantomRow(path, rowKey).catch(() => {});
    },
    shownColumns: (path, row) => {
      const editing = editOnDraft(path, row.rowKey)?.getState().editing;
      if (!editing?.pending) return row.columns;
      return { ...row.columns, [editing.coord.colId]: editing.pending.value };
    },
    isCursorOn: (path, rowKey) => {
      const rowId = makeLevelRowId(path, "phantom", rowKey);
      const cursor =
        interaction.mode === "row-list"
          ? cursorManager.currentRowCursor()
          : cursorManager.currentCellCursor();
      return cursor?.path === path && cursor.rowId === rowId;
    },
    behindQueued: mailbox.behindQueued,
    commitOpenEdit: (path, rowKey) => commitEditOnDraft(path, rowKey),
    moveCursorOffDraft: (path, draftKey, rowId) =>
      moveCursorOffDraft(path, draftKey, rowId),
    emit: (event, payload) => emitter.emit(event, payload),
  });

  function sourceForPhantomLifecycle(
    path: GridPath,
  ): LevelDataSource | undefined {
    const existing = phantomLifecycleSources.get(path);
    if (existing) return existing;
    const source = sourceRegistry.source(path);
    if (!source) return undefined;
    const view: LevelDataSource = {
      state: () => sourceRegistry.state(path),
      subscribe: source.subscribe,
      dispose: () => {},
      ...(source.query ? { query: source.query } : {}),
      ...(source.write ? { write: source.write } : {}),
    };
    phantomLifecycleSources.set(path, view);
    return view;
  }

  const root = rootPath(schemaTopology.rootLevelName);
  let shutdownRequested = false;
  let runtimeFault: Error | null = null;
  let retainedResourcesReleased = false;
  let inFlightOperations = 0;

  function assertLive(): void {
    if (shutdownRequested) {
      throw new Error("GridRuntime has been disposed.");
    }
    if (runtimeFault) {
      throw new Error(`GridRuntime has faulted: ${runtimeFault.message}`);
    }
  }

  // A fault changes what every read returns (each now throws it), so it wakes
  // every `level.data` listener once. `notifyViews` rather than `notifyView`,
  // since `handleFor` asserts a live runtime.
  function faultRuntime(error: unknown): void {
    const first = !runtimeFault;
    if (first) runtimeFault = errorOf(error);
    emitter.clear();
    reportObserverError(error, args.onObserverError);
    if (first) sourceRegistry.notifyViews();
  }

  function assertLevelLive(path: GridPath): void {
    assertLive();
    if (!sourceRegistry.has(path)) {
      throw new Error("Grid level is no longer registered.");
    }
  }

  function assertLevelRegistrationLive(
    path: GridPath,
    registration: LevelHandle,
  ): void {
    if (registration.path !== path)
      throw new Error("Grid level is no longer registered.");
    sourceRegistry.assertHandleLive(registration);
  }

  // Whether a registration of a level is live: the runtime is neither
  // disposed nor faulted, and the registry still holds this registration (a
  // later registration of the same path is another one).
  function isRegistrationLive(registration: LevelHandle): boolean {
    return (
      !shutdownRequested &&
      !runtimeFault &&
      sourceRegistry.entryForHandle(registration) !== undefined
    );
  }

  function runOperation<T>(operation: () => Promise<T>): Promise<T> {
    try {
      assertLive();
    } catch (error) {
      return Promise.reject(error);
    }
    inFlightOperations += 1;
    try {
      return operation().finally(() => {
        inFlightOperations -= 1;
      });
    } catch (error) {
      inFlightOperations -= 1;
      return Promise.reject(error);
    }
  }

  sourceRegistry = createSourceRegistry({
    rootPath: root,
    assertRuntimeLive: assertLive,
    runOperation,
    post: mailbox.post,
    observe: (subscribe, listener) => observe(subscribe, listener, true),
    onRefresh: (refresh) => {
      try {
        onSourceSnapshotChanged(refresh);
      } catch (error) {
        faultRuntime(error);
      }
    },
    validateNode: (path, node) =>
      assertTreeLevelNode(schemaForPath(path), path, node),
    onObserverError: args.onObserverError,
  });

  // One displayed-rows store per path that has been rendered or read. The
  // runtime owns these stores because only the runtime can gather the full
  // `DisplayedRowsInput`: schema from topology, source snapshot from the
  // registered source, phantoms from the author-state channel, and body view
  // state. Components consume cached projections from this store; they do not
  // assemble or memoize row data in render.
  // Tree and group expansion and displayed rows read each other: derivation
  // needs the expansion view, and expansion commands need the derived tree
  // structure. The binding is late so each can be constructed first.
  let displayedTreeExpansion: DisplayedTreeExpansionRuntime;
  const displayedRowsRuntime = createDisplayedRowsRuntime({
    phantoms,
    assertLive,
    sourceState: sourceRegistry.state,
    schemaAt: schemaForPath,
    viewStateAt: (path) => displayedTreeExpansion.viewState(path),
    // The cursor passes, in order: the group rule, which opens groups and
    // returns true to have the rows derived again; then editors off the
    // display close; then the removed-row and hidden-row landings.
    beforeNotify: (path, previous, viewChanged) => {
      if (
        interactionRuntime &&
        !shutdownRequested &&
        !viewChanged &&
        keepCursorRowInOpenGroups(path, previous.tree)
      ) {
        return true;
      }
      cursorManager.pruneRowSelection(path);
      lastDisplayed.set(path, previous.displayedRows);
      try {
        closeEditorsOffDisplay();
      } finally {
        lastDisplayed.delete(path);
      }
      if (!interactionRuntime || shutdownRequested) return false;
      followSavedDrafts(path);
      keepCursorOffRemovedRows(path, previous.displayedRows);
      keepCursorInDisplayedTree(path);
      return false;
    },
    // Expansion changes are reported once the rows, the cursor and the
    // store's subscribers show them.
    afterInvalidate: (path) => displayedTreeExpansion.announcePending(path),
    onFault: faultRuntime,
    onObserverError: args.onObserverError,
  });
  displayedTreeExpansion = createDisplayedTreeExpansionRuntime({
    schemaAt: schemaForPath,
    structure: displayedRowsRuntime.tree,
    keptOutOfView: (path, rowKey) => rowRemovedByGrid(path, rowKey),
    invalidate: (path) => displayedRowsRuntime.invalidate(path, RESET),
    announce: (path, changes) => {
      const event = isTreeLevel(path)
        ? "treeExpansionChanged"
        : "groupExpansionChanged";
      for (const change of changes) emitter.emit(event, { path, ...change });
    },
    onObserverError: args.onObserverError,
  });
  const mutations = createMutationRuntime({
    assertLive,
    source: sourceRegistry.source,
    locateNode: sourceRegistry.locateNode,
    isWritable: sourceRegistry.isWritable,
    draftHoldsKey: phantomLifecycle.draftHoldsKey,
    holdsRow: displayedRowsRuntime.holdsRow,
    offDisplay: (path, rowId) =>
      offDisplayEdit?.path === path && offDisplayEdit.rowId === rowId
        ? offDisplayEdit.row
        : undefined,
    savedKeyOf: (path, draftKey) => savedDraftKeys.get(path)?.get(draftKey),
    schemaAt: schemaForPath,
    setDraftCells: phantomLifecycle.setPhantomCells,
    hasDraft: (path, rowKey) => phantoms.has(path, rowKey),
  });
  const drafts = createDraftRuntime({
    drafts: phantoms,
    source: sourceRegistry.source,
    schemaAt: schemaForPath,
    assertLevelLive,
    runOperation,
    setDraftCells: phantomLifecycle.setPhantomCells,
    isBlank: phantomLifecycle.isBlankDraft,
    addDraft: phantomLifecycle.addDraft,
    commitOpenEdit: commitEditOnDraft,
    behindQueued: mailbox.behindQueued,
  });

  // An edit being committed for a row that left the view (`editFate`), with
  // the row's last shown values.
  let offDisplayEdit: {
    readonly path: GridPath;
    readonly rowId: RowId;
    readonly row: Readonly<Record<string, unknown>>;
  } | null = null;
  // The saved key of each draft whose insert was answered, by level, so the
  // cursor and an edit on the draft follow it to the saved row.
  const savedDraftKeys = new Map<GridPath, Map<RowKey, RowKey>>();
  // A rename, and what the host is told about writes (`saved`, `failed`), are
  // inputs, handled in turn with the publishes around them: a listener that
  // writes from `saved` sees its write handled after the change that told it.
  const offRenames =
    dataSource.onRename?.((path, from, to) =>
      mailbox.post(() => {
        let keys = savedDraftKeys.get(path);
        if (!keys) savedDraftKeys.set(path, (keys = new Map()));
        keys.set(from, to);
      }),
    ) ?? (() => {});
  const offWrites =
    dataSource.onWrite?.((event) => mailbox.post(() => {
      if (shutdownRequested) return;
      if (event.kind === "saved") {
        if (event.op.kind === "insert" && event.node && event.draftKey !== undefined) {
          let keys = savedDraftKeys.get(event.path);
          if (!keys) savedDraftKeys.set(event.path, (keys = new Map()));
          keys.set(event.draftKey, event.node.rowKey);
        }
        emitter.emit("saved", {
          path: event.path,
          op: event.op,
          ...("value" in event ? { value: event.value } : {}),
          ...(event.node ? { node: event.node } : {}),
          ...(event.draftKey !== undefined ? { draftKey: event.draftKey } : {}),
        });
      } else {
        emitter.emit("failed", {
          path: event.path,
          op: event.op,
          mark: event.mark,
          reason: event.reason,
        });
      }
    })) ?? (() => {});

  // Lazy controllers. Identity-stable per path for the runtime's
  // lifetime; collapsing/re-expanding does not recreate them.
  let interactionRuntime: ReturnType<typeof createInteractionRuntime>;
  const emptyRowIds: readonly RowId[] = [];

  // Memoized `LevelSchema` per path. The path's level name is a function
  // of the path string, so the entry is stable for the runtime's
  // lifetime — no invalidation needed.
  const schemaCache = new Map<GridPath, LevelSchema>();
  const levelsByPath = new Map<GridPath, GridLevelRuntime>();
  // Each level's own liveness test (`isRegistrationLive` on its
  // registration), for `isLevelLive`.
  const levelLiveness = new WeakMap<GridLevelRuntime, () => boolean>();
  // The levels of the registry's path snapshot, kept while it keeps its
  // identity.
  let registeredLevelSnapshot: {
    readonly paths: readonly GridPath[];
    readonly levels: readonly GridLevelRuntime[];
  } | null = null;
  let rowOperationsController: RowOperationsController | null = null;

  // useSyncExternalStore-style subscribers fired on every registry-key
  // change. Consumers re-read the path-derived view they need on the next
  // tick.
  const registryListeners = createObserverList<[]>(args.onObserverError);

  // The registry's own identity-stable snapshot.
  function registeredPaths(): readonly GridPath[] {
    assertLive();
    return sourceRegistry.paths();
  }

  function registeredLevels(): readonly GridLevelRuntime[] {
    assertLive();
    const paths = sourceRegistry.paths();
    if (registeredLevelSnapshot?.paths === paths) {
      return registeredLevelSnapshot.levels;
    }
    const levels = Object.freeze(paths.map((path) => levelRuntimeFor(path)));
    registeredLevelSnapshot = { paths, levels };
    return levels;
  }

  function subscribeRegistry(fn: () => void): () => void {
    assertLive();
    return observe(registryListeners.subscribe, fn);
  }

  function notifyRegistryChanged(): void {
    if (!shutdownRequested) registryListeners.notify();
  }

  function levelNameOf(path: GridPath): string {
    const decomp = decomposePath(path);
    return decomp.edges.length === 0
      ? decomp.rootLevelName
      : decomp.edges[decomp.edges.length - 1].levelName;
  }

  // A "cells" change keeps the level's rows: their keys, order and count, and
  // the rest of the snapshot (`SourceRefresh.change`). The steps that follow rows
  // entering or leaving, the row count, or a new filter have nothing to do,
  // and the displayed rows are patched. Child levels still follow the
  // replaced rows (`GridDataSource.canHaveChildRows`), and child levels that
  // failed to register are tried again, as on every snapshot.
  function onSourceSnapshotChanged(refresh: SourceRefresh): void {
    const { handle, state, statusChanged, change } = refresh;
    const path = handle.path;
    const cells = change.kind === "cells";
    if (!cells) releaseRowsThatLeft(path);
    if (!cells) {
      phantomLifecycle.reconcileBlankAppendPhantoms(path);
      phantomLifecycle.ensureBlankForEmptyPath(path);
    }
    if (!cells) displayedTreeExpansion.reconcileSnapshot(path, state);
    phantoms.sourceChanged(path);
    displayedRowsRuntime.invalidate(path, change);
    // Once the displayed rows show the snapshot, so a cursor on a draft can
    // follow it to the row that takes its key.
    if (!cells) phantomLifecycle.reconcileDraftKeysWithLoadedRows(path);
    releaseRowsThatNoLongerExpand(path);
    for (const error of registerExpandedChildSources(
      path,
      initialExpansion(false),
      coordinator.expansionAt(path),
    )) {
      reportObserverError(error, args.onObserverError);
    }
    resolvePendingLoadedRowsBoundary(path);
    if (statusChanged) {
      emitter.emit("levelStatusChanged", {
        path,
        status: statusChanged.status,
        ...(statusChanged.error ? { error: statusChanged.error } : {}),
      });
    }
    sourceRegistry.notifyView(handle);
  }

  function cleanupSafely(cleanup: () => void): void {
    try {
      cleanup();
    } catch (error) {
      reportObserverError(error, args.onObserverError);
    }
  }

  // Coordinator reads runtime state through `getRuntime` — it never holds
  // a derived view, so a freshly resolved child source or a freshly
  // applied sort is reflected on the next call without explicit
  // invalidation. The reference is late-bound because the runtime
  // object is built below. The coordinator exists before the root source is
  // installed, because a source may report a snapshot synchronously during
  // registration.
  let runtimeRef: RuntimeKernel | null = null;
  let cursorManagerRef: CursorManagerInternal | null = null;
  const coordinator: GridCoordinatorStore = createGridCoordinator({
    getRuntime: () => {
      if (!runtimeRef) {
        throw new Error(
          "GridRuntime: coordinator queried before runtime was constructed",
        );
      }
      return runtimeRef;
    },
    getCursorManager: () => {
      if (!cursorManagerRef) {
        throw new Error(
          "GridRuntime: coordinator queried cursor manager before runtime was constructed",
        );
      }
      return cursorManagerRef;
    },
    capabilitiesFor,
    defaultExpandedAt: (path) => levelDefaultExpanded(schemaForPath(path)),
    beforeExpand: (path, before, after) => {
      const errors = registerExpandedChildSources(path, before, after);
      if (errors.length > 0) throw errors[0];
    },
  });

  // Eagerly install the root so initial reads (snapshotFor,
  // displayedRowsRuntime.rows) do not race the first expansion. Root sources
  // never come from `resolveChild`, so a separate code path here keeps
  // `ensureChildSources` focused on the child-path case.
  {
    try {
      sourceRegistry.register(root, () => dataSource.rootSource());
      phantomLifecycle.levelRegistered(root);
      levelRuntimeFor(root);
      notifyRegistryChanged();
    } catch (error) {
      sourceRegistry.dispose();
      cleanupSafely(() => phantoms.dispose());
      cleanupSafely(() => dataSource.dispose());
      emitter.clear();
      throw error;
    }
  }

  function ensureChildSources(parentPath: GridPath, rowId: RowId): void {
    const parentLevelName = levelNameOf(parentPath);
    const childLevels = schemaTopology.childLevelsOf(parentLevelName);
    if (childLevels.length === 0) return;
    const parentRowKey = rowKeyOfRowId(rowId);
    let bumped = false;
    const addedPaths: GridPath[] = [];
    try {
      for (const childLevelName of childLevels) {
        const childPath = makeChildPath(
          parentPath,
          parentRowKey,
          childLevelName,
        );
        if (sourceRegistry.has(childPath)) continue;
        sourceRegistry.register(childPath, () =>
          dataSource.resolveChild(parentPath, parentRowKey, childLevelName),
        );
        addedPaths.push(childPath);
        phantomLifecycle.levelRegistered(childPath);
        levelRuntimeFor(childPath);
        bumped = true;
      }
    } catch (error) {
      for (const path of addedPaths.reverse()) unregisterLevel(path);
      throw error;
    }
    if (bumped) notifyRegistryChanged();
    // A source that is ready at once publishes no snapshot change.
    for (const path of addedPaths) {
      for (const error of registerExpandedChildSources(
        path,
        initialExpansion(false),
        coordinator.expansionAt(path),
      )) {
        reportObserverError(error, args.onObserverError);
      }
    }
  }

  // The one place child sources follow expansion: every displayed row that
  // `after` expands and `before` does not registers its child levels. The
  // expand commands pass the views around their change; a snapshot passes
  // the stored view against an all-collapsed one, so a row that loads into
  // an expanded state, such as under `LevelSchema.defaultExpanded`,
  // registers its child levels too. Every row is tried; the errors of the
  // failed registrations are returned, and those rows' child levels stay
  // unregistered.
  function registerExpandedChildSources(
    path: GridPath,
    before: ExpansionView,
    after: ExpansionView,
  ): unknown[] {
    const errors: unknown[] = [];
    if (schemaForPath(path).childLevels.length === 0) return errors;
    const displayed = displayedRowsRuntime.rows(path);
    // When `after` can expand only some rows, those are tried, in displayed
    // order, as every row is otherwise.
    const expandable = onlyExpandableRowIds(after);
    const candidates = !expandable
      ? displayed.rows
      : Array.from(expandable, (rowId) => displayed.rowIndexById.get(rowId))
          .filter((index) => index !== undefined)
          .sort((a, b) => a - b)
          .map((index) => displayed.rows[index]);
    for (const row of candidates) {
      if (!isRowExpanded(after, row.id)) continue;
      if (isRowExpanded(before, row.id)) continue;
      if (!rowExpandsIntoChildLevels(path, row)) continue;
      try {
        ensureChildSources(path, row.id);
      } catch (error) {
        errors.push(error);
      }
    }
    return errors;
  }

  function rowExpandsIntoChildLevels(path: GridPath, row: LevelRow): boolean {
    return (
      rowCanExpand(row) &&
      schemaForPath(path).childLevels.some((childLevelName) =>
        dataSource.canHaveChildRows(path, row.source, childLevelName),
      )
    );
  }

  // Whether the row shows its child levels: it can expand into them and the
  // stored expansion says it is expanded. A row that cannot expand reads
  // collapsed, even under a level that starts expanded, and so does a row
  // that is not displayed. Both public `isExpanded` ports answer from here.
  function isChildLevelExpanded(path: GridPath, rowId: RowId): boolean {
    const row = displayedRowById(displayedRowsRuntime.rows(path), rowId);
    return (
      row !== undefined &&
      rowExpandsIntoChildLevels(path, row) &&
      isRowExpanded(coordinator.expansionAt(path), rowId)
    );
  }

  function sourceStateFor(path: GridPath): LevelSourceState {
    assertLevelLive(path);
    return sourceRegistry.state(path);
  }

  function schemaForPath(path: GridPath): LevelSchema {
    let s = schemaCache.get(path);
    if (s) return s;
    s = schemaTopology.levelOf(levelNameOf(path));
    schemaCache.set(path, s);
    return s;
  }

  // A level's columns by id. Cell renders look a column up for every cell
  // drawn (`cellActivationFor`), and a scan of a 1,000-column level was the
  // largest grid function on a sideways scroll (r3-finish, T4).
  const columnIndexes = new WeakMap<
    LevelSchema,
    ReadonlyMap<ColId, LevelSchema["columns"][number]>
  >();
  function columnOf(
    path: GridPath,
    colId: ColId,
  ): LevelSchema["columns"][number] | undefined {
    const schema = schemaForPath(path);
    let index = columnIndexes.get(schema);
    if (!index) {
      index = new Map(schema.columns.map((c) => [c.id, c]));
      columnIndexes.set(schema, index);
    }
    return index.get(colId);
  }

  function materializedChildren(
    parentPath: GridPath,
    rowId: RowId,
  ): GridPath[] {
    assertLive();
    const parentLevelName = levelNameOf(parentPath);
    const childLevelNames = schemaTopology.childLevelsOf(parentLevelName);
    if (childLevelNames.length === 0) return [];
    const parentRowKey = rowKeyOfRowId(rowId);
    const out: GridPath[] = [];
    for (const childLevelName of childLevelNames) {
      const cp = makeChildPath(parentPath, parentRowKey, childLevelName);
      if (sourceRegistry.has(cp)) out.push(cp);
    }
    return out;
  }

  // The child levels shown under `path`'s rows: each displayed row that is
  // expanded and has registered child levels, mapped to those levels in
  // schema order. A level whose rows start collapsed reads only its toggled
  // rows; one whose rows start expanded reads every row. The map keeps its
  // identity while its contents stay the same, so a renderer can use it as a
  // store snapshot.
  //
  // It reads which rows are displayed and in what order, never their
  // contents, so it is keyed on the row sequence: a cell write keeps the
  // sequence and is a cache hit.
  const shownChildLevelsCache = new Map<
    GridPath,
    {
      readonly expansion: ExpansionView;
      readonly sequence: DisplayedRowSequence;
      readonly children: number;
      readonly shown: ReadonlyMap<RowId, readonly GridLevelRuntime[]>;
    }
  >();

  function shownChildLevels(
    path: GridPath,
  ): ReadonlyMap<RowId, readonly GridLevelRuntime[]> {
    const expansion = coordinator.expansionAt(path);
    const sequence = displayedRowsRuntime.sequence(path);
    const children = sourceRegistry.childMembershipVersion(path);
    const cached = shownChildLevelsCache.get(path);
    if (
      cached?.expansion === expansion &&
      cached.sequence === sequence &&
      cached.children === children
    ) {
      return cached.shown;
    }
    // The displayed rows of the same derivation as `sequence`: their index
    // answers which rows the sequence holds.
    const displayed = displayedRowsRuntime.rows(path);
    const next = new Map<RowId, readonly GridLevelRuntime[]>();
    const candidates: Iterable<RowId> = expansion.defaultExpanded
      ? sequence.rows.map((row) => row.id)
      : expansion.toggled;
    for (const rowId of candidates) {
      if (!displayed.rowIndexById.has(rowId)) continue;
      if (!isRowExpanded(expansion, rowId)) continue;
      const children = materializedChildren(path, rowId);
      if (children.length === 0) continue;
      next.set(rowId, Object.freeze(children.map(levelRuntimeFor)));
    }
    const shown =
      cached && sameShownChildLevels(cached.shown, next) ? cached.shown : next;
    shownChildLevelsCache.set(path, { expansion, sequence, children, shown });
    return shown;
  }

  function sameShownChildLevels(
    a: ReadonlyMap<RowId, readonly GridLevelRuntime[]>,
    b: ReadonlyMap<RowId, readonly GridLevelRuntime[]>,
  ): boolean {
    if (a.size !== b.size) return false;
    for (const [rowId, levels] of b) {
      const before = a.get(rowId);
      if (
        !before ||
        before.length !== levels.length ||
        before.some((level, i) => level !== levels[i])
      ) {
        return false;
      }
    }
    return true;
  }

  function requestLoadedRowsBoundary(event: LoadedRowsBoundaryEvent): boolean {
    if (!loadedBoundaryRuntime) return false;
    return loadedBoundaryRuntime.request(event);
  }

  function resolvePendingLoadedRowsBoundary(path: GridPath): void {
    loadedBoundaryRuntime?.resolve(path);
  }

  function sourceFor(path: GridPath): RuntimeLevelDataSource {
    return sourceRegistry.view(sourceRegistry.handleFor(path));
  }

  const writeCell = mutations.writeCell;
  const writeCells = mutations.writeCells;

  // Whether the user can edit a cell: open its editor, clear it, or have a
  // paste or a fanned-out edit write it. The source must be writable now, the
  // row must have somewhere to write, a draft must take edits
  // (`draftAcceptsEdits`), and the column must have an editor. Programmatic
  // `writeCell` does not ask the column; `mutations` rejects the rest loudly.
  function isCellEditable(
    path: GridPath,
    row: LevelRow,
    column: ColumnSchema,
  ): boolean {
    return (
      sourceRegistry.isWritable(path) &&
      capabilitiesFor(row.kind).writeTo !== null &&
      (row.kind !== "phantom" || draftAcceptsEdits(row.source.state)) &&
      column.edit !== undefined
    );
  }

  // If the user has selected multiple cells (of the same column, across many rows),
  // then a change made to a single cell inside it, is expected to replace the values
  // of all other cells (of the same column) in the selection as well. Example:
  // when I'm editing Draft Transactions, and want to mass-replace the target account for
  // a set of entries (that I've filtered to be of the same type), then I want to be able
  // to just select all of them, and make a single change and have it fan-out.
  //
  // This function does that; the existing public `writeCell` deliberately does not fan-out.
  //
  // `editedCellUnchanged` (owner ruling 28(c)): the edit committed the value
  // its cell held when it opened (`sameCellValue`). That cell is not written,
  // so a host write made while the editor was open stays. A fill still writes
  // the range's other cells: committing an untouched editor inside a
  // single-column range is how the user copies the cell's value down the
  // range. Known overlap with 28(a): a user who retypes exactly the start
  // value after a host write also writes nothing, and the host's value stays.
  function writeCellOrSelectedColumnCells(
    path: GridPath,
    coord: Coord,
    value: unknown,
    editedCellUnchanged: boolean,
  ): void {
    const selection = controllerCursorPortFor(path).getState().cellSelection;
    const writeOne = () => {
      if (!editedCellUnchanged) writeCell(path, coord, value);
    };

    // No selection, just a single cell; or selection exist, but they span multiple
    // columns. In both cases, do the regular single cell update.
    if (
      !selection ||
      selection.anchor.colId !== selection.head.colId ||
      selection.anchor.colId !== coord.colId
    ) {
      writeOne();
      return;
    }

    const displayed = displayedRowsRuntime.rows(path);
    const selectedRowIds = rowsInSelection(selection, displayed);
    if (selectedRowIds.length <= 1 || !selectedRowIds.includes(coord.rowId)) {
      writeOne();
      return;
    }

    // Every selected cell the user can edit takes the value. When none can,
    // the list is empty and `writeCells` still rejects a source that has
    // stopped being writable, as `writeCell` does.
    const column = schemaForPath(path).columns.find(
      (candidate) => candidate.id === coord.colId,
    );
    const cells = selectedRowIds.flatMap((rowId) => {
      if (editedCellUnchanged && rowId === coord.rowId) return [];
      const row = displayedRowById(displayed, rowId);
      return row && column && isCellEditable(path, row, column)
        ? [{ coord: { rowId, colId: coord.colId }, value }]
        : [];
    });
    if (editedCellUnchanged && cells.length === 0) return;
    writeCells(path, cells);
  }

  // Writes a block of text, such as cells pasted from a spreadsheet, into the
  // cells at and after the top-left of the selected range, or the active cell
  // when nothing is selected. The block's fields go across the columns in
  // `presentation`'s order, the order the user sees and Tab walks: in cards
  // the title field is drawn first, so a block pasted on it goes on into the
  // field drawn after it. When the selected range is a whole multiple of
  // the block in both directions, the block repeats to fill the range, so one
  // pasted value fills every selected cell. Each text goes through the
  // column's `edit.parseText`. Cells that cannot be edited, including the
  // cells of a draft that is saving, and cells whose text the column cannot
  // parse are skipped without shifting the rest of the block, and data-row
  // changes are sent as one batch.
  function pasteCells(
    path: GridPath,
    block: readonly (readonly string[])[],
    presentation: GridPresentation,
  ): void {
    if (interaction.mode !== "cell-grid") return;
    const blockHeight = block.length;
    const blockWidth = Math.max(0, ...block.map((line) => line.length));
    if (blockHeight === 0 || blockWidth === 0) return;

    const displayed = displayedRowsRuntime.rows(path);
    const columns = presentationColumnOrder(
      schemaForPath(path).columns,
      presentation,
    );
    const selection = controllerCursorPortFor(path).getState().cellSelection;
    const range = selection
      ? resolveCellSelectionRectangle(selection, displayed, columns)
      : null;
    const cursor = cursorManager.currentCellCursor();
    const originRowId =
      range?.rows[0]?.id ?? (cursor?.path === path ? cursor.rowId : null);
    const originColId =
      range?.columns[0]?.id ?? (cursor?.path === path ? cursor.colId : null);
    if (originRowId === null || originColId === null) return;
    const firstRow = displayed.rowIndexById.get(originRowId);
    const firstColumn = columns.findIndex(
      (column) => column.id === originColId,
    );
    if (firstRow === undefined || firstColumn < 0) return;

    const fillsRange =
      range !== null &&
      range.rows.length % blockHeight === 0 &&
      range.columns.length % blockWidth === 0;
    const height = fillsRange ? range.rows.length : blockHeight;
    const width = fillsRange ? range.columns.length : blockWidth;

    const cells: { coord: Coord; value: unknown }[] = [];
    for (let r = 0; r < height; r++) {
      const row = displayed.rows[firstRow + r];
      if (!row) break;
      for (let c = 0; c < width; c++) {
        const column = columns[firstColumn + c];
        if (!column) break;
        const text = block[r % blockHeight][c % blockWidth];
        if (text === undefined || !isCellEditable(path, row, column)) continue;
        const parsed: ParseResult = column.edit?.parseText
          ? column.edit.parseText(text, { row, column, path })
          : { ok: true, value: text };
        if (!parsed.ok) continue;
        cells.push({
          coord: { rowId: row.id, colId: column.id },
          value: parsed.value,
        });
      }
    }
    if (cells.length > 0) writeCells(path, cells);
  }

  const commitPhantomRow = drafts.commit;

  const applyChanges = mutations.applyChanges;
  const createRow = mutations.createRow;

  const cursorManager = createCursorManager({
    interaction,
    coordinator,
    controllerCursorPortFor: (path) => controllerCursorPortFor(path),
    existingControllerCursorPortFor: (path) =>
      interactionRuntime.existingController(path),
    displayedRowsFor: displayedRowsRuntime.rows,
    isRegistered: sourceRegistry.has,
    // The one place a cursor move ends an open edit it leaves: the edit is
    // saved with the value its editor last reported, then a draft the cursor
    // left is saved or dropped.
    leaveCell: (previous, next) => {
      commitEditsAwayFrom(next);
      phantomLifecycle.leaveDraft(previous, next);
    },
    leaveRow: phantomLifecycle.leaveDraft,
    behindQueued: mailbox.behindQueued,
  });
  interactionRuntime = createInteractionRuntime({
    coordinator,
    cursorManager,
    createController: createControllerForPath,
    onObserverError: args.onObserverError,
  });
  loadedBoundaryRuntime = createLoadedBoundaryRuntime({
    assertLive,
    sourceState: sourceRegistry.state,
    sourceExists: sourceRegistry.has,
    displayedRows: displayedRowsRuntime.rows,
    schemaAt: schemaForPath,
    load: args.onLoadedRowsBoundary,
    moveCell: (target, extend) => {
      if (extend) cursorManager.extendCellSelectionTo(target, "take");
      else cursorManager.moveCellCursorTo(target, "take");
    },
    revealCell: (target) =>
      controllerCursorPortFor(target.path).revealCell({
        rowId: target.rowId,
        colId: target.colId,
      }),
    moveRow: (target, extend) => {
      if (extend) cursorManager.extendRowSelectionToCursor(target, "take");
      else cursorManager.moveRowCursorTo(target, "take");
    },
    revealRow: (target) =>
      controllerCursorPortFor(target.path).revealRow(target.rowId),
    onObserverError: args.onObserverError,
  });
  cursorManagerRef = cursorManager;
  let cursorRevision = 0;
  const unsubscribeCursorRevision = coordinator.subscribe((state, previous) => {
    if (
      state.cellCursor !== previous.cellCursor ||
      state.rowCursor !== previous.rowCursor
    ) {
      cursorRevision += 1;
    }
    // A child-level collapse hides the levels under the row without changing
    // any displayed rows.
    if (state.expansion !== previous.expansion) closeEditorsOffDisplay();
  });

  function cursorContinuationRows(
    removalsByPath: ReadonlyMap<GridPath, ReadonlySet<RowId>>,
  ): CursorContinuationRow[] {
    if (!runtimeRef) {
      throw new Error(
        "GridRuntime: cursor continuation requested before runtime construction completed.",
      );
    }
    return Array.from(visibleRows(runtimeRef, root)).map(
      ({ path, rowId }) => {
        const displayed = displayedRowsRuntime.rows(path);
        return {
          path,
          rowId,
          survivesRemoval: rowSurvivesRemoval(path, rowId, removalsByPath),
          cellFocusable: canHoldCellCursor(displayed, rowId, capabilitiesFor),
          rowCursor: canHoldRowCursor(displayed, rowId, capabilitiesFor),
          colIds: schemaForPath(path).columns.map((column) => column.id),
        };
      },
    );
  }

  function rowSurvivesRemoval(
    path: GridPath,
    rowId: RowId,
    removalsByPath: ReadonlyMap<GridPath, ReadonlySet<RowId>>,
  ): boolean {
    if (removalsByPath.get(path)?.has(rowId)) return false;

    let currentPath = path;
    let edge = trailingEdge(currentPath);
    while (edge) {
      const parentRowId = makeRowId(edge.parentPath, edge.parentRowKey);
      if (removalsByPath.get(edge.parentPath)?.has(parentRowId)) return false;
      currentPath = edge.parentPath;
      edge = trailingEdge(currentPath);
    }
    return true;
  }

  function planCursorContinuationForRowRemoval(
    removals: readonly RowRemovalRef[],
  ): CursorContinuation {
    assertLive();
    const removalsByPath = new Map<GridPath, Set<RowId>>();
    for (const removal of removals) {
      const ids = removalsByPath.get(removal.path) ?? new Set<RowId>();
      ids.add(removal.rowId);
      removalsByPath.set(removal.path, ids);
    }
    const rows = cursorContinuationRows(removalsByPath);
    const state = coordinator.getState();
    return interaction.mode === "cell-grid"
      ? planCursorContinuation({
          mode: "cell-grid",
          rows,
          cellCursor: state.cellCursor,
          rowSelectionLead: state.rowSelectionLead,
          fallbackPath: root,
        })
      : planCursorContinuation({
          mode: "row-list",
          rows,
          rowCursor: state.rowCursor,
          rowSelectionLead: state.rowSelectionLead,
          fallbackPath: root,
        });
  }

  function applyCursorContinuation(continuation: CursorContinuation): void {
    assertLive();
    if (continuation.kind === "cell") {
      if (interaction.mode !== "cell-grid") {
        throw new Error(
          "GridRuntime.applyCursorContinuation: cell landing requires cell-grid interaction.",
        );
      }
      cursorManager.landCellCursor(continuation.target, "take");
      const controller = controllerCursorPortFor(continuation.target.path);
      controller.revealCell({
        rowId: continuation.target.rowId,
        colId: continuation.target.colId,
      });
      return;
    }
    if (continuation.kind === "row") {
      if (interaction.mode !== "row-list") {
        throw new Error(
          "GridRuntime.applyCursorContinuation: row landing requires row-list interaction.",
        );
      }
      cursorManager.applyRowCursor(continuation.target, "take");
      const controller = controllerCursorPortFor(continuation.target.path);
      controller.revealRow(continuation.target.rowId);
      return;
    }

    if (interaction.mode === "cell-grid") cursorManager.clearCellCursor();
    else cursorManager.clearRowCursor();
    controllerCursorPortFor(continuation.path).queueEffect({
      type: "focusContainer",
    });
  }

  function controllerCursorPortFor(path: GridPath): GridControllerStore {
    return interactionRuntime.controller(path);
  }

  function createControllerForPath(path: GridPath): {
    readonly controller: GridControllerStore;
    readonly cleanup: () => void;
  } {
    const controller = createGridController({
      path,
      interaction,
      getDisplayed: () => displayedRowsRuntime.rows(path),
      getSchema: () => schemaForPath(path).columns,
      // Asked at each primary action, not once: an identity error can disable
      // writes after the controller is created, and a later valid refresh can
      // restore them; the next primary action must see that state.
      isCellEditable: (row, column) => isCellEditable(path, row, column),
      getRowHeaderColumn: () => schemaForPath(path).rowHeaderColumn,
      onNavigateCell: (intent, presentation) => {
        coordinator.navigateCell(path, intent, presentation);
      },
      onSelectRows: (intent) => {
        coordinator.selectRows(path, intent);
      },
      onNavigateRow: (intent) => {
        coordinator.navigateRow(path, intent);
      },
      clearCellRange: (path) => cursorManager.clearCellRange(path),
      clearRowSelection: (path) => cursorManager.clearRowSelection(path),
      // Every edit close (the routes and the close-before-write order are
      // `closeEditAndWrite`'s, controller.ts) and the Delete key's clear
      // write here. A write that throws is reported, not thrown out of the
      // key press, and a change that closed the edit still completes.
      writeValue: (coord, newValue, editedCellUnchanged) => {
        try {
          writeCellOrSelectedColumnCells(
            path,
            coord,
            newValue,
            editedCellUnchanged,
          );
        } catch (error) {
          reportObserverError(error, args.onObserverError);
        }
      },
      activateCell: (coord, trigger) => {
        activateCell(path, coord, trigger);
      },
      activateRow: (rowId, trigger, coord) =>
        activateRow(path, rowId, trigger, coord),
    });
    const cleanup = controller.subscribe((s, prev) => {
      // An open editor holds its level's refresh, so rows don't move under
      // the user while they type.
      if (!!s.editing !== !!prev.editing && !shutdownRequested) {
        try {
          sourceRegistry.source(path)?.write?.editorOpen(!!s.editing);
        } catch (error) {
          reportObserverError(error, args.onObserverError);
        }
      }
      if (s.cellSelection !== prev.cellSelection) {
        emitter.emit("cellSelectionChanged", {
          path,
          selection: s.cellSelection,
        });
      }
      if (s.rowSelection !== prev.rowSelection) {
        emitter.emit("rowSelectionChanged", {
          path,
          selection: s.rowSelection,
        });
      }
    });
    return { controller, cleanup };
  }

  function controllerFor(path: GridPath): GridController {
    assertLive();
    return controllerCursorPortFor(path);
  }

  function activationActions(): CellActionApi {
    return {
      rowExpansion: {
        canToggle: ({ path, row }) => rowExpandsIntoChildLevels(path, row),
        isExpanded: ({ path, rowId }) => isChildLevelExpanded(path, rowId),
        toggle: ({ path, rowId }) => {
          const row = displayedRowById(displayedRowsRuntime.rows(path), rowId);
          if (!row) return;
          if (!activationActions().rowExpansion.canToggle({ path, row }))
            return;
          coordinator.toggleExpand(path, rowId);
        },
      },
      treeExpansion: {
        canToggle: ({ path, row }) =>
          schemaForPath(path).tree !== undefined &&
          row.kind === "data" &&
          (row.tree?.childCount ?? 0) > 0,
        isExpanded: ({ path, rowId }) =>
          displayedTreeExpansion.isExpanded(path, rowId),
        toggle: ({ path, rowId }) => displayedTreeExpansion.toggle(path, rowId),
      },
    };
  }

  function isTreeLevel(path: GridPath): boolean {
    return schemaForPath(path).tree !== undefined;
  }

  // What becomes of an open edit when the rows change (`editFate`), judged
  // on every route, whatever changed them:
  //
  //   - its row is still displayed: the editor stays open on it;
  //   - the grid took the row from view itself, by its own remove of the row
  //     or of a row above it, or by discarding the draft: the edit is
  //     cancelled;
  //   - otherwise the edit is committed, with the value its editor last
  //     reported. Leaving the view is not evidence: a host query, a refresh,
  //     a collapse or another client's change may have taken the row, and
  //     what a server does with a write to a row it no longer has is its
  //     answer.
  //
  // `removing` names rows a delete is about to remove, by path. The delete
  // closes their edits before it moves the cursor off them, because a cursor
  // move saves the edit it leaves.
  function closeEditorsOffDisplay(
    removing: ReadonlyMap<GridPath, ReadonlySet<RowId>> = new Map(),
  ): void {
    if (!interactionRuntime || shutdownRequested) return;
    for (const [path, controller] of interactionRuntime.editingControllers()) {
      // A commit earlier in this loop writes, and the nested pass that write
      // triggers may already have closed this edit.
      const editing = controller.getState().editing;
      if (!editing) continue;
      const rowId = editing.coord.rowId;
      const beingRemoved = isBeingRemoved(path, rowId, removing);
      if (
        !beingRemoved &&
        isLevelShown(path) &&
        displayedRowsRuntime.rows(path).rowIndexById.has(rowId)
      ) {
        continue;
      }
      const rowKey = rowKeyOfRowId(rowId);
      const isDraft = kindOfRowId(rowId) === "phantom";
      const draftKey = isDraft ? phantomKeyFromDisplayedRowId(rowId) : null;
      // A draft that left as a data row, under its saved key or its own.
      const savedKey =
        draftKey === null || phantoms.has(path, draftKey)
          ? undefined
          : (savedDraftKeys.get(path)?.get(draftKey) ??
            (sourceRegistry.locateNode(path, draftKey) ? draftKey : undefined));
      // Its editor goes with it when the saved row shows (the snapshot
      // causal design, "The runtime follows the rename in the same step").
      if (!beingRemoved && savedKey !== undefined && isLevelShown(path)) {
        const savedId = makeRowId(path, savedKey);
        if (displayedRowsRuntime.rows(path).rowIndexById.has(savedId)) {
          controller.dispatch({ type: "MOVE_EDIT", rowId: savedId });
          continue;
        }
      }
      // A draft that left without becoming a data row was discarded.
      const discarded =
        draftKey !== null && !phantoms.has(path, draftKey) && savedKey === undefined;
      if (beingRemoved || discarded || (!isDraft && rowRemovedByGrid(path, rowKey))) {
        controller.cancelEdit();
        continue;
      }
      if (displayedRowsRuntime.holdsRow(path, rowId)) {
        controller.commitPendingEdit();
        continue;
      }
      offDisplayEdit = { path, rowId, row: lastShownValues(path, rowId) };
      try {
        controller.commitPendingEdit();
      } finally {
        offDisplayEdit = null;
      }
    }
  }

  // A row is being removed with a delete: it is one of the delete's rows,
  // or below one, in its tree or in a detail level under it.
  function isBeingRemoved(
    path: GridPath,
    rowId: RowId,
    removing: ReadonlyMap<GridPath, ReadonlySet<RowId>>,
  ): boolean {
    if (removing.size === 0) return false;
    const parents = displayedRowsRuntime.tree(path)?.parentById;
    for (let id: RowId | null = rowId; id; id = parents?.get(id) ?? null) {
      if (removing.get(path)?.has(id)) return true;
    }
    for (let edge = trailingEdge(path); edge; edge = trailingEdge(edge.parentPath)) {
      if (isBeingRemoved(edge.parentPath, makeRowId(edge.parentPath, edge.parentRowKey), removing)) return true;
    }
    return false;
  }

  // The values a row last showed: from the level's last displayed rows,
  // which still hold a row that just left them while the cursor passes run.
  function lastShownValues(path: GridPath, rowId: RowId): Readonly<Record<string, unknown>> {
    const row = lastDisplayed.get(path)?.rows.find((r) => r.id === rowId);
    return row && "columns" in row ? row.columns : {};
  }
  // Each level's displayed rows before the change being handled.
  const lastDisplayed = new Map<GridPath, DisplayedRows>();

  // The controller whose open editor is on the draft, or null.
  function editOnDraft(
    path: GridPath,
    rowKey: RowKey,
  ): GridControllerStore | null {
    if (!interactionRuntime || shutdownRequested) return null;
    const rowId = makeLevelRowId(path, "phantom", rowKey);
    for (const [editingPath, controller] of interactionRuntime.editingControllers()) {
      if (editingPath !== path) continue;
      if (controller.getState().editing?.coord.rowId === rowId) return controller;
    }
    return null;
  }

  // Commits an editor open on the draft, with the value it last reported.
  function commitEditOnDraft(path: GridPath, rowKey: RowKey): void {
    const controller = editOnDraft(path, rowKey);
    if (controller) controller.commitPendingEdit();
  }

  // Saves every open edit except one on the cell the cursor is now on, with
  // the value its editor last reported.
  function commitEditsAwayFrom(cursor: CellCursor | null): void {
    if (!interactionRuntime || shutdownRequested) return;
    for (const [path, controller] of interactionRuntime.editingControllers()) {
      const coord = controller.getState().editing?.coord;
      if (!coord) continue;
      if (cursor && path === cursor.path && coordsEqual(coord, cursor)) {
        continue;
      }
      controller.commitPendingEdit();
    }
  }

  // Whether the level at `path` is rendered: the root always is; a child
  // level is when its parent row is displayed and expanded in a shown level
  // and its own source has loaded (the rule GridLevel renders by).
  function isLevelShown(path: GridPath): boolean {
    const edge = trailingEdge(path);
    if (!edge) return true;
    if (!sourceRegistry.has(path) || !hasLoaded(sourceRegistry.state(path))) {
      return false;
    }
    const { parentPath, parentRowKey } = edge;
    if (!sourceRegistry.has(parentPath)) return false;
    return (
      shownChildLevels(parentPath).has(makeRowId(parentPath, parentRowKey)) &&
      isLevelShown(parentPath)
    );
  }

  // A cursor on a draft that leaves for another row moves to that row: the
  // row the source returned when the draft is saved, the row or the draft
  // under a fresh key that takes over when a loaded row takes the draft's
  // key. The draft has not left yet, so the move runs before the
  // removed-row rule would send the cursor to a neighbour. A row the level
  // does not display (a filter hides it) leaves the cursor to that rule.
  function moveCursorOffDraft(
    path: GridPath,
    draftKey: RowKey,
    rowId: RowId,
  ): void {
    // A level registered while the runtime is built has no cursor yet.
    if (!interactionRuntime) return;
    const draftId = makeLevelRowId(path, "phantom", draftKey);
    const target = displayedRowsRuntime.row(path, rowId);
    if (!target) return;

    if (interaction.mode === "row-list") {
      const cursor = cursorManager.currentRowCursor();
      if (cursor?.path !== path || cursor.rowId !== draftId) return;
      if (!capabilitiesFor(target.kind).rowCursor) return;
      cursorManager.relocateRowCursor({ path, rowId: target.id });
      return;
    }

    const cursor = cursorManager.currentCellCursor();
    if (cursor?.path !== path || cursor.rowId !== draftId) return;
    cursorManager.relocateCellCursor({ ...cursor, rowId: target.id });
  }

  // A cursor on a draft whose insert was answered follows it to the saved
  // row, under the saved key, in the step that shows the row: it never sees
  // the draft's key leave and another arrive.
  function followSavedDrafts(path: GridPath): void {
    const cursor =
      interaction.mode === "row-list"
        ? cursorManager.currentRowCursor()
        : cursorManager.currentCellCursor();
    if (cursor?.path !== path || kindOfRowId(cursor.rowId) !== "phantom") return;
    if (displayedRowsRuntime.holdsRow(path, cursor.rowId)) return;
    const draftKey = phantomKeyFromDisplayedRowId(cursor.rowId);
    if (draftKey === null) return;
    const saved = savedDraftKeys.get(path)?.get(draftKey) ?? draftKey;
    moveCursorOffDraft(path, draftKey, makeRowId(path, saved));
  }

  // A cell range with an end on a row that leaves `path` is dropped: a row
  // that left (`keepCursorOffRemovedRows`), or one a removal is about to
  // take (`beginRemovalCursorContinuation`, before the source answers).
  function dropCellRangeOffRows(
    path: GridPath,
    leaves: (rowId: RowId) => boolean,
  ): void {
    const controller = controllerCursorPortFor(path);
    const range = controller.getState().cellSelection;
    if (range && (leaves(range.anchor.rowId) || leaves(range.head.rowId))) {
      controller.setCellSelection(null);
    }
  }

  // A filter, refresh or removal that takes the cursor's row out of its level
  // moves the cursor to the nearest row that survives: the next row in the
  // old order, else the previous one, in the same column. A cell range with
  // an end on a removed row is dropped. In a child level with no row it can
  // land on, the cursor moves onto the parent row, as when the parent row
  // leaves (`releaseRowsThatLeft`): a source may tell the emptied child level
  // before the parent level, and the parent level's own pass then moves the
  // cursor on if the parent row left too. Otherwise the cursor is cleared
  // only when the level has no row it can land on.
  //
  // A row the level still holds but no longer displays is under a collapsed
  // tree row; keepCursorInDisplayedTree, which runs next, moves the cursor to
  // its ancestor.
  // `previous` is the displayed rows this change replaced. A nested pass, run
  // by a write made while an outer pass closed an editor, replaced rows that
  // already lacked the cursor's row, so only the outer pass moves it.
  function keepCursorOffRemovedRows(
    path: GridPath,
    previous: DisplayedRows,
  ): void {
    const displayed = displayedRowsRuntime.rows(path);
    const removed = (rowId: RowId) =>
      !displayedRowsRuntime.holdsRow(path, rowId);

    if (interaction.mode === "row-list") {
      const cursor = cursorManager.currentRowCursor();
      if (cursor?.path !== path || !removed(cursor.rowId)) return;
      const originIndex = previous.rowIndexById.get(cursor.rowId);
      if (originIndex === undefined) return;
      const landing = survivingRowNear({
        previous: previous.rows,
        originIndex,
        current: displayed.rows,
        canLand: (row) => canHoldRowCursor(displayed, row.id, capabilitiesFor),
      });
      if (landing) cursorManager.relocateRowCursor({ path, rowId: landing.id });
      else moveCursorToParentRow(path);
      return;
    }

    dropCellRangeOffRows(path, removed);
    const cursor = cursorManager.currentCellCursor();
    if (cursor?.path !== path || !removed(cursor.rowId)) return;
    const originIndex = previous.rowIndexById.get(cursor.rowId);
    if (originIndex === undefined) return;
    const landing = survivingRowNear({
      previous: previous.rows,
      originIndex,
      current: displayed.rows,
      canLand: (row) => canHoldCellCursor(displayed, row.id, capabilitiesFor),
    });
    if (landing) cursorManager.relocateCellCursor({ ...cursor, rowId: landing.id });
    else moveCursorToParentRow(path);
  }

  // The coordinator moves a cursor in the parent row's child levels onto the
  // row, or clears it when the row cannot hold it; at the root, the cursor is
  // cleared.
  function moveCursorToParentRow(path: GridPath): void {
    const edge = trailingEdge(path);
    if (edge) {
      coordinator.moveCursorsOntoRow(
        edge.parentPath,
        makeRowId(edge.parentPath, edge.parentRowKey),
      );
      return;
    }
    if (interaction.mode === "row-list") cursorManager.relocateRowCursor(null);
    else cursorManager.relocateCellCursor(null);
  }

  // In a grouped level, a change to the rows or drafts (not to expansion) can
  // put the cursor's row in a collapsed group: an edit of a grouped value
  // moves the row to its new group, and a new grouping regroups every row.
  // The groups the row entered with this change are expanded, so the cursor
  // stays on it and the user sees where it went. A group the row was already
  // in stays as the user left it: a collapse that hid the row, and the write
  // of the editor that collapse closed, leave the cursor to
  // `keepCursorInDisplayedTree`, which moves it to the group row. A cursor on
  // a group row that no longer exists (a new grouping, an ungrouping, or its
  // last row left) moves to the first data row that group held, with every
  // group above that row expanded; with no such row it is left to the
  // removed-row rule.
  //
  // It runs in the displayed-rows store's `beforeNotify`. When it opens
  // groups it returns true, and the store derives the rows once more and
  // calls it again; the second time the row is displayed and the cursor
  // moves to it. `previousTree` is the structure before the change both
  // times.
  function keepCursorRowInOpenGroups(
    path: GridPath,
    previousTree: TreeStructure | null,
  ): boolean {
    if (isTreeLevel(path)) return false;
    const cursorRowId =
      interaction.mode === "row-list"
        ? cursorManager.currentRowCursor()?.path === path
          ? cursorManager.currentRowCursor()!.rowId
          : null
        : cursorManager.currentCellCursor()?.path === path
          ? cursorManager.currentCellCursor()!.rowId
          : null;
    if (!cursorRowId) return false;
    const displayed = displayedRowsRuntime.rows(path);
    if (displayed.rowIndexById.has(cursorRowId)) return false;
    const structure = displayedRowsRuntime.tree(path);
    if (structure?.parentById.has(cursorRowId)) {
      const groupsBefore = new Set(
        previousTree ? treeAncestors(previousTree, cursorRowId) : [],
      );
      return displayedTreeExpansion.openRows(
        path,
        treeAncestors(structure, cursorRowId)
          .reverse()
          .filter((group) => !groupsBefore.has(group)),
      );
    }
    if (kindOfRowId(cursorRowId) !== "group" || !previousTree) return false;
    // An ungrouped level has no structure: the rows it holds are displayed.
    const member = dataRowsInGroup(previousTree, cursorRowId).find((rowId) =>
      displayedRowsRuntime.holdsRow(path, rowId),
    );
    if (!member) return false;
    if (
      structure &&
      displayedTreeExpansion.openRows(
        path,
        treeAncestors(structure, member).reverse(),
      )
    ) {
      return true;
    }
    if (!displayed.rowIndexById.has(member)) return false;
    if (interaction.mode === "row-list") {
      cursorManager.relocateRowCursor({ path, rowId: member });
    } else {
      const cursor = cursorManager.currentCellCursor()!;
      cursorManager.relocateCellCursor({ ...cursor, rowId: member });
    }
    return false;
  }

  // A tree row is hidden when a collapse, or a refresh that moves it under a
  // collapsed row, puts it below a collapsed ancestor. A cursor on a hidden
  // row moves to the nearest displayed ancestor (the same column in a cell
  // grid), and a cell range that reaches into hidden rows is clamped the same
  // way. Row selection needs no step here: normalization drops hidden rows.
  function keepCursorInDisplayedTree(path: GridPath): void {
    const structure = displayedRowsRuntime.tree(path);
    if (!structure) return;
    const displayed = displayedRowsRuntime.rows(path);
    const nearestDisplayed = (rowId: RowId): RowId | null =>
      [rowId, ...treeAncestors(structure, rowId)].find((id) =>
        displayed.rowIndexById.has(id),
      ) ?? null;

    if (interaction.mode === "row-list") {
      const cursor = cursorManager.currentRowCursor();
      if (cursor?.path !== path || displayed.rowIndexById.has(cursor.rowId)) return;
      const rowId = nearestDisplayed(cursor.rowId);
      if (rowId) cursorManager.relocateRowCursor({ path, rowId });
      return;
    }

    const cursor = cursorManager.currentCellCursor();
    if (cursor?.path === path && !displayed.rowIndexById.has(cursor.rowId)) {
      const rowId = nearestDisplayed(cursor.rowId);
      if (rowId) {
        cursorManager.relocateCellCursor({ ...cursor, rowId });
      }
    }
    const controller = controllerCursorPortFor(path);
    const range = controller.getState().cellSelection;
    if (!range) return;
    const anchorRowId = nearestDisplayed(range.anchor.rowId);
    const headRowId = nearestDisplayed(range.head.rowId);
    if (!anchorRowId || !headRowId) return;
    if (anchorRowId === range.anchor.rowId && headRowId === range.head.rowId) {
      return;
    }
    controller.setCellSelection({
      anchor: { ...range.anchor, rowId: anchorRowId },
      head: { ...range.head, rowId: headRowId },
    });
  }

  // A child draft's add, made at the call: the parent checked and the key
  // chosen, then `run` adds the draft and reveals it.
  function treeChildAdd(
    path: GridPath,
    parentRowId: RowId,
    columns: Readonly<Record<ColId, unknown>> = {},
  ): { readonly rowId: RowId; readonly run: () => void } {
    const tree = schemaForPath(path).tree;
    if (!tree) {
      throw new Error(`GridRuntime: path "${path}" is not a tree level.`);
    }
    if (
      kindOfRowId(parentRowId) !== "data" ||
      !displayedRowsRuntime.tree(path)?.parentById.has(parentRowId)
    ) {
      throw new Error(
        `GridRuntime.tree.addChild: no data row "${parentRowId}" at path "${path}".`,
      );
    }
    const parentRowKey = rowKeyOfRowId(parentRowId);
    let parentKey: unknown = parentRowKey;
    if (tree.parentKeyValue) {
      // The parent may be hidden under a collapsed ancestor, so it is read
      // from the source snapshot rather than from the displayed rows.
      const parent = sourceRegistry.locateNode(path, parentRowKey)?.node;
      if (parent) parentKey = tree.parentKeyValue(parent);
      if (String(parentKey) !== parentRowKey) {
        throw new Error(
          `GridRuntime.tree.addChild: tree.parentKeyValue returned ${JSON.stringify(parentKey)} for row "${parentRowKey}" at path "${path}"; it must equal the row key as a string.`,
        );
      }
    }
    const rowKey = phantomLifecycle.nextDraftRowKey(path);
    const rowId = makeLevelRowId(path, "phantom", rowKey);
    const run = () => {
      drafts.add(path, rowKey, { [tree.parentKeyField]: parentKey, ...columns });
      // The draft shows once the log's publish is handled.
      mailbox.behindQueued(() => displayedTreeExpansion.reveal(path, rowId));
    };
    return { rowId, run };
  }

  function activateCell(
    path: GridPath,
    coord: Coord,
    trigger: CellActivationTrigger,
  ): void {
    assertLive();
    const target = activationTarget(path, coord, trigger);
    if (!target) return;
    const { activation, context } = target;
    const state = describeCellActivation(activation, context);
    if (state.availability.kind === "disabled") return;
    try {
      const result = activation.run(context);
      if (isPromiseLike(result)) {
        void result.catch((error: unknown) => {
          emitter.emit("cellActivationError", {
            path,
            coord,
            trigger,
            error,
          });
        });
      }
    } catch (error) {
      emitter.emit("cellActivationError", {
        path,
        coord,
        trigger,
        error,
      });
    }
  }

  // The `activation` prop `column.renderCell` receives, the public
  // `level.cellActivation`. Its `run` is a pointer click.
  function cellActivationFor(
    path: GridPath,
    coord: Coord,
  ): CellRenderActivation | null {
    const trigger: CellActivationTrigger = { kind: "pointer", gesture: "click" };
    const target = activationTarget(path, coord, trigger);
    if (!target) return null;
    const state = describeCellActivation(target.activation, target.context);
    return {
      label: state.label,
      availability: state.availability,
      run: () => activateCell(path, coord, trigger),
    };
  }

  // The column a cell cursor lands on when it moves onto a row of `path`: the
  // requested column, else the column the cursor already has on this path,
  // else the first column. Null when that column is not in the level.
  function cursorLandingColumn(path: GridPath, colId?: ColId): ColId | null {
    const columns = schemaForPath(path).columns;
    const current = coordinator.getState().cellCursor;
    const landing =
      colId ?? (current?.path === path ? current.colId : columns[0]?.id);
    return landing && columns.some((column) => column.id === landing)
      ? landing
      : null;
  }

  function activateRow(
    path: GridPath,
    rowId: RowId,
    trigger: RowActivationTrigger,
    coord?: Coord,
  ): boolean {
    assertLive();
    if (interaction.activeRow.kind === "none") return false;
    const displayed = displayedRowsRuntime.rows(path);
    // Only a row-selectable row activates, in either mode (types/
    // capabilities.ts). A press that already moved the cursor onto another
    // row leaves it there.
    if (!isSelectableRow(displayed, rowId)) return false;

    if (interaction.mode === "row-list") {
      // In a row list the row cursor marks the active row.
      // Activation keeps focus: the press that led here already took it, and
      // a `rowActivated` handler may focus something of its own.
      cursorManager.moveRowCursorTo({ path, rowId }, "keep");
    } else {
      if (!canHoldCellCursor(displayed, rowId, capabilitiesFor)) return false;
      const colId = cursorLandingColumn(
        path,
        coord?.rowId === rowId ? coord.colId : undefined,
      );
      if (!colId) return false;
      // Focus stays "keep": a `rowActivated` handler may focus something of
      // its own, and taking focus here would take it back.
      cursorManager.moveCellCursorTo({ path, rowId, colId }, "keep");
    }

    const active = activeRowForRuntime();
    if (!active || active.level.path !== path || active.row.id !== rowId) {
      return false;
    }
    emitter.emit("rowActivated", { activeRow: active, trigger });
    return true;
  }

  // Moves the cursor without activating the row: finding a row is not a
  // gesture, so no `rowActivated` handler (a detail sheet, a navigation) runs.
  function focusRow(path: GridPath, rowKey: RowKey, colId?: ColId): boolean {
    assertLive();
    if (!sourceRegistry.locateNode(path, rowKey)) return false;
    const rowId = makeLevelRowId(path, "data", rowKey);
    displayedTreeExpansion.reveal(path, rowId);
    const displayed = displayedRowsRuntime.rows(path);

    const controller = controllerCursorPortFor(path);
    if (interaction.mode === "row-list") {
      if (!isSelectableRow(displayed, rowId)) return false;
      cursorManager.moveRowCursorTo({ path, rowId }, "take");
      controller.revealRow(rowId);
      return true;
    }
    if (!canHoldCellCursor(displayed, rowId, capabilitiesFor)) return false;
    const landing = cursorLandingColumn(path, colId);
    if (!landing) return false;
    cursorManager.moveCellCursorTo({ path, rowId, colId: landing }, "take");
    controller.revealCell({ rowId, colId: landing });
    return true;
  }

  function activationTarget(
    path: GridPath,
    coord: Coord,
    trigger: CellActivationTrigger,
  ): {
    activation: NonNullable<LevelSchema["columns"][number]["activation"]>;
    context: CellActivationContext;
  } | null {
    const column = columnOf(path, coord.colId);
    if (!column?.activation) return null;
    const row = displayedRowById(displayedRowsRuntime.rows(path), coord.rowId);
    if (!row) return null;
    const activation = cellActivationOf(row, column);
    if (!activation) return null;
    const value = row.columns[column.id];
    return {
      activation,
      context: {
        trigger,
        value,
        row,
        column: {
          id: column.id,
          name: column.name,
          meta: column.meta,
        },
        path,
        coord,
        actions: activationActions(),
      },
    };
  }

  function activeRowForPath(path: GridPath): RowCursor | null {
    const controller = controllerCursorPortFor(path);
    const active = activeRowFor(
      interaction,
      coordinator.getState().cellCursor,
      controller.getState().liveRowFocus,
      path,
    );
    const next = active?.path === path ? active : null;
    const prev = interactionRuntime.activeRows.get(path) ?? null;
    if (rowCursorSnapshotEqual(prev, next)) return prev;
    interactionRuntime.activeRows.set(path, next);
    return next;
  }

  let runtimeActiveRowSnapshot: GridActiveRow | null = null;

  function activeRowCursorForRuntime(): RowCursor | null {
    const state = coordinator.getState();
    if (interaction.mode === "row-list") return state.rowCursor;
    return interaction.activeRow.kind === "from-active-cell" && state.cellCursor
      ? { path: state.cellCursor.path, rowId: state.cellCursor.rowId }
      : null;
  }

  function activeRowForRuntime(): GridActiveRow | null {
    assertLive();
    const cursor = activeRowCursorForRuntime();
    if (!cursor) {
      runtimeActiveRowSnapshot = null;
      return null;
    }
    const row = displayedRowsRuntime.row(cursor.path, cursor.rowId);
    if (!row) {
      runtimeActiveRowSnapshot = null;
      return null;
    }
    const level = levelRuntimeFor(cursor.path);
    if (
      runtimeActiveRowSnapshot?.level.path === cursor.path &&
      runtimeActiveRowSnapshot.row.id === cursor.rowId &&
      runtimeActiveRowSnapshot.row === row &&
      runtimeActiveRowSnapshot.level === level
    ) {
      return runtimeActiveRowSnapshot;
    }
    runtimeActiveRowSnapshot = createGridActiveRow(level, row);
    return runtimeActiveRowSnapshot;
  }

  function subscribeRuntimeActiveRow(fn: () => void): () => void {
    let prev = activeRowForRuntime();
    let unsubscribeRow = subscribeToRow(prev);

    function subscribeToRow(active: GridActiveRow | null): () => void {
      return active
        ? displayedRowsRuntime.subscribeRow(active.level.path, active.row.id, update)
        : () => {};
    }

    function update(): void {
      const next = activeRowForRuntime();
      if (
        prev?.level.path !== next?.level.path ||
        prev?.row.id !== next?.row.id
      ) {
        unsubscribeRow();
        unsubscribeRow = subscribeToRow(next);
      }
      if (prev === next) return;
      prev = next;
      fn();
    }

    const unsubscribeCursor = coordinator.subscribe(update);
    return () => {
      unsubscribeCursor();
      unsubscribeRow();
    };
  }

  function selectedRowsForPath(path: GridPath): RowSelection {
    const controller = controllerCursorPortFor(path);
    const next = selectedRowsFor(
      interaction,
      activeRowForPath(path),
      controller.getState().rowSelection,
    );
    const prev = interactionRuntime.selectedRows.get(path) ?? null;
    if (rowSelectionExactEqual(prev, next)) return prev;
    interactionRuntime.selectedRows.set(path, next);
    return next;
  }

  function selectedRowIds(path: GridPath): readonly RowId[] {
    const projected = rowIdsInRowSelection(
      selectedRowsForPath(path),
      displayedRowsRuntime.rows(path),
    );
    const next = projected.length === 0 ? emptyRowIds : projected;
    const prev = interactionRuntime.selectedRowIds.get(path) ?? emptyRowIds;
    if (rowIdSnapshotsEqual(prev, next)) return prev;
    interactionRuntime.selectedRowIds.set(path, next);
    return next;
  }

  function rowInteractionSnapshotForPath(
    path: GridPath,
  ): RowInteractionSnapshot {
    const active = activeRowForPath(path);
    const activeRowId = active?.rowId ?? null;
    const selectedIds = selectedRowIds(path);
    const prev = interactionRuntime.rowSnapshots.get(path);
    if (
      prev?.activeRowId === activeRowId &&
      prev.selectedRowIds === selectedIds
    ) {
      return prev;
    }
    const statusByRowId = new Map<RowId, RowInteractionStatus>();
    for (const rowId of selectedIds) {
      statusByRowId.set(rowId, "selected");
    }
    if (activeRowId) {
      statusByRowId.set(
        activeRowId,
        statusByRowId.has(activeRowId) ? "cursor-selected" : "cursor",
      );
    }
    const next = {
      activeRowId,
      selectedRowIds: selectedIds,
      statusByRowId,
    };
    interactionRuntime.rowSnapshots.set(path, next);
    return next;
  }

  function subscribeActiveRow(path: GridPath, fn: () => void): () => void {
    if (
      interaction.mode === "cell-grid" &&
      interaction.activeRow.kind === "from-active-cell"
    ) {
      let prev = activeRowForPath(path);
      return coordinator.subscribe(() => {
        const next = activeRowForPath(path);
        if (rowCursorSnapshotEqual(prev, next)) return;
        prev = next;
        fn();
      });
    }
    if (interaction.mode === "row-list") {
      const controller = controllerCursorPortFor(path);
      let prev = activeRowForPath(path);
      return controller.subscribe(() => {
        const next = activeRowForPath(path);
        if (rowCursorSnapshotEqual(prev, next)) return;
        prev = next;
        fn();
      });
    }
    return () => {};
  }

  function subscribeSelectedRows(path: GridPath, fn: () => void): () => void {
    const selectedRows = interaction.selectedRows;
    if (selectedRows.kind === "none") return () => {};
    let prev = selectedRowsForPath(path);
    const maybeNotify = () => {
      const next = selectedRowsForPath(path);
      if (rowSelectionExactEqual(prev, next)) return;
      prev = next;
      fn();
    };
    if (selectedRows.sync.kind === "follows-active-row") {
      return subscribeActiveRow(path, maybeNotify);
    }
    return controllerCursorPortFor(path).subscribe((s, previous) => {
      if (s.rowSelection !== previous.rowSelection) maybeNotify();
    });
  }

  function subscribeSelectedRowIds(path: GridPath, fn: () => void): () => void {
    const selectedRows = interaction.selectedRows;
    if (selectedRows.kind === "none") return () => {};
    let prev = selectedRowIds(path);
    const maybeNotify = () => {
      const next = selectedRowIds(path);
      if (rowIdSnapshotsEqual(prev, next)) return;
      prev = next;
      fn();
    };
    const unsubSelected = subscribeSelectedRows(path, maybeNotify);
    const unsubDisplayed = displayedRowsRuntime.subscribeSequence(path, maybeNotify);
    return () => {
      unsubSelected();
      unsubDisplayed();
    };
  }

  function subscribeRowInteractionSnapshot(
    path: GridPath,
    fn: () => void,
  ): () => void {
    let prev = rowInteractionSnapshotForPath(path);
    const maybeNotify = () => {
      const next = rowInteractionSnapshotForPath(path);
      if (prev === next) return;
      prev = next;
      fn();
    };
    const unsubs: Array<() => void> = [];
    const activeRowCanChange =
      interaction.mode === "row-list" ||
      (interaction.mode === "cell-grid" &&
        interaction.activeRow.kind === "from-active-cell");
    if (activeRowCanChange) {
      unsubs.push(subscribeActiveRow(path, maybeNotify));
    }
    const selectedRows = interaction.selectedRows;
    if (selectedRows.kind === "enabled") {
      if (selectedRows.sync.kind === "independent") {
        unsubs.push(subscribeSelectedRowIds(path, maybeNotify));
      } else {
        unsubs.push(displayedRowsRuntime.subscribeSequence(path, maybeNotify));
      }
    }
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }

  const rowInteraction: RowInteractionCommands = {
    selectRow(path, rowId) {
      cursorManager.setRowSelectionAnchoredAt(
        path,
        makeRowSelection([rowId]),
        rowId,
      );
    },
    setRowSelection(path, selection) {
      cursorManager.setRowSelection(path, selection);
    },
    toggleRowSelection(path, rowId) {
      cursorManager.toggleRowSelection(path, rowId);
    },
    extendRowSelectionTo(path, rowId) {
      // Pointer and checkbox Shift gestures do not move the row cursor. With
      // no extension on this path, the range starts at the pressed row.
      cursorManager.extendRowSelectionTo(path, rowId, rowId);
    },
    clearRowSelection(path) {
      cursorManager.clearRowSelection(path);
    },
  };

  function levelRuntimeFor(path: GridPath): GridLevelRuntime {
    const existing = levelsByPath.get(path);
    if (existing) return existing;
    const registration = sourceRegistry.handleFor(path);
    const canGroup = sourceRegistry.source(path)?.query?.group !== undefined;
    if (canGroup && isTreeLevel(path)) {
      throw new Error(
        `GridRuntime: level at path "${path}" declares \`tree\` and its source can group (\`query.group\`): a level is either a tree or grouped.`,
      );
    }

    const isLive = () => isRegistrationLive(registration);
    const level = createGridLevelRuntime({
      path,
      schema: schemaForPath(path),
      data: sourceFor(path),
      assertLive: () => assertLevelRegistrationLive(path, registration),
      mailbox,
      isLive,
      onObserverError: (error) =>
        reportObserverError(error, args.onObserverError),
      // The level runtime runs every port behind `assertLive` above, which
      // proves this registration of the path is live; ports do not ask again.
      // It also delivers every port subscription only while the registration
      // is live and reports a listener that throws, so the ports pass their
      // listeners to their stores as they are.
      ports: {
        displayedRows: () => displayedRowsRuntime.rows(path),
        displayedRowSequence: () => displayedRowsRuntime.sequence(path),
        displayedRow: (rowId) => {
          assertRowIdAtPath(path, rowId);
          return displayedRowsRuntime.row(path, rowId);
        },
        dataRowTarget: (rowId) => {
          const operations = requireRowOperationsController();
          return operations.targetForKind(path, rowId, "data");
        },
        subscribeDisplayedRows: (listener) =>
          displayedRowsRuntime.subscribeRows(path, listener),
        subscribeDisplayedRowSequence: (listener) =>
          displayedRowsRuntime.subscribeSequence(path, listener),
        subscribeDisplayedRow: (rowId, listener) => {
          assertRowIdAtPath(path, rowId);
          return displayedRowsRuntime.subscribeRow(path, rowId, listener);
        },
        activeRow: () => activeRowForPath(path),
        selectedRows: () => selectedRowsForPath(path),
        selectedRowIds: () => selectedRowIds(path),
        rowInteractionSnapshot: () => rowInteractionSnapshotForPath(path),
        subscribeActiveRow: (listener) => subscribeActiveRow(path, listener),
        subscribeSelectedRows: (listener) =>
          subscribeSelectedRows(path, listener),
        subscribeSelectedRowIds: (listener) =>
          subscribeSelectedRowIds(path, listener),
        subscribeRowInteractionSnapshot: (listener) =>
          subscribeRowInteractionSnapshot(path, listener),
        selectRow: (rowId) => {
          assertRowIdAtPath(path, rowId);
          rowInteraction.selectRow(path, rowId);
        },
        setRowSelection: (selection) => {
          rowInteraction.setRowSelection(path, selection);
        },
        toggleRowSelection: (rowId) => {
          assertRowIdAtPath(path, rowId);
          rowInteraction.toggleRowSelection(path, rowId);
        },
        extendRowSelectionTo: (rowId) => {
          assertRowIdAtPath(path, rowId);
          rowInteraction.extendRowSelectionTo(path, rowId);
        },
        clearRowSelection: () => {
          rowInteraction.clearRowSelection(path);
        },
        // It answers at the call whether a loaded row holds the key; made
        // while the runtime is busy, the move waits its turn.
        focusRow: (rowKey, options) =>
          mailbox.command(
            () => focusRow(path, rowKey, options?.colId),
            sourceRegistry.locateNode(path, rowKey) !== undefined,
          ),
        cellActivation: (coord) => {
          // Only cells with an activation pay for the row's path check.
          if (!columnOf(path, coord.colId)?.activation) return null;
          assertRowIdAtPath(path, coord.rowId);
          return cellActivationFor(path, coord);
        },
        writeCell: (coord, value) => {
          assertRowIdAtPath(path, coord.rowId);
          return writeCell(path, coord, value);
        },
        applyChanges: (changes) => {
          applyChanges(path, changes);
        },
        pasteCells: (block, presentation) => {
          pasteCells(path, block, presentation);
        },
        createRow: (node) => runOperation(() => createRow(path, node)),
        removeRow: (rowKey) => removeSingleRow(path, rowKey),
        drafts: Object.freeze({
          get: () => drafts.get(path),
          subscribe: (listener: () => void) => drafts.subscribe(path, listener),
          add: (
            rowKey: RowKey,
            columns: Readonly<Record<ColId, unknown>> = {},
          ) => {
            drafts.add(path, rowKey, columns);
          },
          remove: (rowKey: RowKey) => {
            drafts.remove(path, rowKey);
          },
          setCell: (rowKey: RowKey, colId: ColId, value: unknown) =>
            drafts.setCell(path, rowKey, colId, value),
          commit: (rowKey: RowKey) => commitPhantomRow(path, rowKey),
        }),
        childLevels:
          schemaForPath(path).childLevels.length > 0
            ? childLevelPorts(path, isLive)
            : null,
        tree: isTreeLevel(path) ? treeLevelPorts(path) : null,
        groups: canGroup ? groupLevelPorts(path) : null,
      },
    });
    sourceRegistry.addCleanup(registration, () =>
      disposeGridLevelRuntime(level),
    );
    levelsByPath.set(path, level);
    levelLiveness.set(level, isLive);
    return level;
  }

  function childLevelPorts(
    path: GridPath,
    isLive: () => boolean,
  ): GridLevelChildLevels {
    const guardRow = (rowId: RowId) => assertRowIdAtPath(path, rowId);
    const guardExpandableRow = (rowId: RowId) => {
      guardRow(rowId);
      const row = displayedRowById(displayedRowsRuntime.rows(path), rowId);
      if (!row || !rowExpandsIntoChildLevels(path, row)) {
        throw new Error(
          `GridRuntime: row "${rowId}" is not a loaded row of "${path}" that can expand into child levels.`,
        );
      }
    };
    return {
      isExpanded: (rowId) => {
        guardRow(rowId);
        return isChildLevelExpanded(path, rowId);
      },
      expand: (rowId) => {
        guardExpandableRow(rowId);
        coordinator.expand(path, rowId);
      },
      collapse: (rowId) => {
        guardExpandableRow(rowId);
        coordinator.collapse(path, rowId);
      },
      toggle: (rowId) => {
        guardExpandableRow(rowId);
        coordinator.toggleExpand(path, rowId);
      },
      expandAll: () => {
        coordinator.expandAll(path);
      },
      collapseAll: () => {
        coordinator.collapseAll(path);
      },
      shown: () => {
        return shownChildLevels(path);
      },
      subscribe: (listener) => {
        let previous = coordinator.expansionAt(path);
        return coordinator.subscribe(() => {
          const next = coordinator.expansionAt(path);
          if (next === previous) return;
          previous = next;
          listener();
        });
      },
      // `shown()` reads the level's expansion, its row sequence and its
      // registered child levels, so it is checked on each of their changes.
      // The cache answers a change elsewhere without recomputing. A cell
      // write keeps the sequence and does not wake it.
      subscribeShown: (listener) => {
        let previous = shownChildLevels(path);
        const check = () => {
          // Delivery is the level runtime's, but this check computes before
          // delivering, so it asks the same question first.
          if (!isLive()) return;
          const next = shownChildLevels(path);
          if (next === previous) return;
          previous = next;
          listener();
        };
        const offExpansion = coordinator.subscribe(check);
        const offRows = displayedRowsRuntime.subscribeSequence(path, check);
        const offRegistry = registryListeners.subscribe(check);
        return () => {
          offExpansion();
          offRows();
          offRegistry();
        };
      },
    };
  }

  function treeLevelPorts(path: GridPath): GridLevelTree {
    const guardRow = (rowId: RowId) => assertRowIdAtPath(path, rowId);
    return {
      isExpanded: (rowId) => {
        guardRow(rowId);
        return displayedTreeExpansion.isExpanded(path, rowId);
      },
      expand: (rowId) => {
        guardRow(rowId);
        displayedTreeExpansion.expand(path, rowId);
      },
      collapse: (rowId) => {
        guardRow(rowId);
        displayedTreeExpansion.collapse(path, rowId);
      },
      toggle: (rowId) => {
        guardRow(rowId);
        displayedTreeExpansion.toggle(path, rowId);
      },
      expandAll: () => {
        displayedTreeExpansion.expandAll(path);
      },
      collapseAll: () => {
        displayedTreeExpansion.collapseAll(path);
      },
      reveal: (rowId) => {
        guardRow(rowId);
        displayedTreeExpansion.reveal(path, rowId);
      },
      parentOf: (rowId) => {
        guardRow(rowId);
        return displayedTreeExpansion.parentOf(path, rowId);
      },
      childrenOf: (rowId) => {
        guardRow(rowId);
        return displayedTreeExpansion.childrenOf(path, rowId);
      },
      addChild: (parentRowId, columns) => {
        guardRow(parentRowId);
        // It answers at the call with the new draft's row id: the parent is
        // checked and the key chosen then, and the add is one step.
        const add = treeChildAdd(path, parentRowId, columns);
        mailbox.command(add.run, undefined);
        return add.rowId;
      },
      subscribe: (listener) => displayedTreeExpansion.subscribe(path, listener),
    };
  }

  function groupLevelPorts(path: GridPath): GridLevelGroups {
    const guardRow = (rowId: RowId) => assertRowIdAtPath(path, rowId);
    return {
      isExpanded: (rowId) => {
        guardRow(rowId);
        return displayedTreeExpansion.isExpanded(path, rowId);
      },
      expand: (rowId) => {
        guardRow(rowId);
        displayedTreeExpansion.expand(path, rowId);
      },
      collapse: (rowId) => {
        guardRow(rowId);
        displayedTreeExpansion.collapse(path, rowId);
      },
      toggle: (rowId) => {
        guardRow(rowId);
        displayedTreeExpansion.toggle(path, rowId);
      },
      expandAll: () => {
        displayedTreeExpansion.expandAll(path);
      },
      collapseAll: () => {
        displayedTreeExpansion.collapseAll(path);
      },
      reveal: (rowId) => {
        guardRow(rowId);
        displayedTreeExpansion.reveal(path, rowId);
      },
      groupOf: (rowId) => {
        guardRow(rowId);
        return displayedTreeExpansion.parentOf(path, rowId);
      },
      rowsOf: (groupRowId) => {
        guardRow(groupRowId);
        const structure = displayedRowsRuntime.tree(path);
        return structure ? dataRowsInGroup(structure, groupRowId) : [];
      },
      subscribe: (listener) => displayedTreeExpansion.subscribe(path, listener),
    };
  }

  // A host listener's subscription. A wake-up is an effect: the listener
  // hears of a step once it is done (`Mailbox.effect`), unless it has
  // unsubscribed by then; one that throws is reported. It hears nothing once
  // the runtime is disposed, or faulted unless `hearsFault` (a level's data,
  // which tells the host's view of the fault).
  function observe<Args extends readonly unknown[]>(
    subscribe: (observer: (...args: Args) => void) => () => void,
    listener: (...args: Args) => void,
    hearsFault = false,
  ): () => void {
    let active = true;
    const unsubscribe = subscribe((...listenerArgs) =>
      mailbox.effect(() => {
        if (!active || shutdownRequested) return;
        if (runtimeFault && !hearsFault) return;
        try {
          listener(...listenerArgs);
        } catch (error) {
          reportObserverError(error, args.onObserverError);
        }
      }),
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }

  function assertRowIdAtPath(path: GridPath, rowId: RowId): void {
    if (pathOfRowId(rowId) === path) return;
    throw new Error(
      `GridRuntime: row "${rowId}" does not belong to path "${path}".`,
    );
  }

  function requireRowOperationsController(): RowOperationsController {
    if (!rowOperationsController) {
      throw new Error(
        "GridRuntime: row operations were used before runtime construction completed.",
      );
    }
    return rowOperationsController;
  }

  async function removeSingleRow(
    path: GridPath,
    rowKey: RowKey,
  ): Promise<void> {
    const target = requireRowOperationsController().targetForKind(
      path,
      makeRowId(path, rowKey),
      "data",
    );
    if (!target) {
      throw new Error(
        `GridRuntime.removeRow: no current data row with rowKey '${rowKey}'`,
      );
    }
    const result = await requireRowOperationsController().public.remove([
      target,
    ]);
    if (result.kind === "partial") throw result.error;
  }

  function cellSelectedRowIds(path: GridPath): readonly RowId[] {
    const selection = controllerCursorPortFor(path).getState().cellSelection;
    return selection
      ? rowsInSelection(selection, displayedRowsRuntime.rows(path))
      : emptyRowIds;
  }

  // The rows each level's own removes took from view, until the remove is
  // refused: `editFate` cancels an edit on such a row.
  const removedByGrid = new Map<GridPath, Set<RowKey>>();

  function removeRows(path: GridPath, rowKeys: readonly RowKey[]) {
    const write = sourceRegistry.source(path)?.write;
    if (!write) throw new Error("Grid level is no longer registered.");
    let removed = removedByGrid.get(path);
    if (!removed) removedByGrid.set(path, (removed = new Set()));
    for (const key of rowKeys) removed.add(key);
    const outcomes = write.remove(rowKeys);
    void outcomes.then(
      // Answered: the row is gone, or back. The hold ends, and the row's
      // expansion is judged as a snapshot judges it: a row that is gone
      // loses it (`releaseRowsThatLeft`, `reconcileSnapshot`).
      (list) =>
        mailbox.post(() => {
          for (const o of list) removedByGrid.get(path)?.delete(o.rowKey);
          if (shutdownRequested || !sourceRegistry.has(path)) return;
          releaseRowsThatLeft(path);
          displayedTreeExpansion.reconcileSnapshot(
            path,
            sourceRegistry.state(path),
          );
        }),
      () => {},
    );
    return outcomes;
  }

  // Whether the grid's own remove took the row, or a row above it, from
  // view.
  function rowRemovedByGrid(path: GridPath, rowKey: RowKey): boolean {
    if (removedByGrid.get(path)?.has(rowKey)) return true;
    for (let edge = trailingEdge(path); edge; edge = trailingEdge(edge.parentPath)) {
      if (removedByGrid.get(edge.parentPath)?.has(edge.parentRowKey)) return true;
    }
    return false;
  }

  type RuntimeRemovalCursorToken = RowRemovalCursorToken & {
    readonly revision: number;
    readonly cellCursor: CellCursor | null;
    readonly rowCursor: RowCursor | null;
    readonly rowSelectionLead: RowCursor | null;
  };

  function beginRemovalCursorContinuation(
    targets: readonly RowOperationTarget<"data">[],
  ): RowRemovalCursorToken {
    const origin = coordinator.getState();
    // Edits on the rows being removed are cancelled before the cursor moves
    // off them; the move would otherwise save them into rows about to go.
    const removals = targets.map(({ row }) => ({
      path: pathOfRowId(row.id),
      rowId: row.id,
    }));
    const removalsByPath = new Map<GridPath, Set<RowId>>();
    for (const removal of removals) {
      const ids = removalsByPath.get(removal.path) ?? new Set<RowId>();
      ids.add(removal.rowId);
      removalsByPath.set(removal.path, ids);
    }
    closeEditorsOffDisplay(removalsByPath);
    // A range on the rows being removed goes now, on every source, as it
    // would when they leave.
    if (interaction.mode === "cell-grid") {
      for (const [path, rowIds] of removalsByPath) {
        dropCellRangeOffRows(path, (rowId) => rowIds.has(rowId));
      }
    }
    const continuation = planCursorContinuationForRowRemoval(removals);
    applyCursorContinuation(continuation);
    return Object.freeze({
      revision: cursorRevision,
      cellCursor: origin.cellCursor,
      rowCursor: origin.rowCursor,
      rowSelectionLead: origin.rowSelectionLead,
    });
  }

  function finishRemovalCursorContinuation(
    opaqueToken: RowRemovalCursorToken,
    removed: readonly RowOperationTarget<"data">[],
    complete: boolean,
  ): void {
    if (shutdownRequested) return;
    const token = opaqueToken as RuntimeRemovalCursorToken;
    // Every displayed-rows change keeps the cursor off rows that left, so a
    // completed removal, or a cursor that moved since `begin`, needs nothing.
    // What is left: a partial failure with the cursor where `begin` put it.
    // The cursor goes back to its origin if the origin was not removed.
    if (complete || cursorRevision !== token.revision) return;
    const removalsByPath = new Map<GridPath, Set<RowId>>();
    for (const { row } of removed) {
      const rowId = row.id;
      const path = pathOfRowId(rowId);
      const rowIds = removalsByPath.get(path) ?? new Set<RowId>();
      rowIds.add(rowId);
      removalsByPath.set(path, rowIds);
    }
    const rows = cursorContinuationRows(removalsByPath);
    const correction =
      interaction.mode === "cell-grid"
        ? planCursorContinuation({
            mode: "cell-grid",
            rows,
            cellCursor: token.cellCursor,
            rowSelectionLead: token.rowSelectionLead,
            fallbackPath: root,
          })
        : planCursorContinuation({
            mode: "row-list",
            rows,
            rowCursor: token.rowCursor,
            rowSelectionLead: token.rowSelectionLead,
            fallbackPath: root,
          });
    applyCursorContinuation(correction);
  }

  // A row that left the snapshot, such as on a page change or a removal,
  // loses its expansion toggle and releases its child levels; they are
  // fetched again if the row returns. The coordinator moves a cursor out of
  // the child levels first, while the row is still displayed.
  function releaseRowsThatLeft(path: GridPath): void {
    // The registry's membership: the rows of the snapshot it last cached.
    const isPresent = (rowKey: RowKey) =>
      sourceRegistry.membershipGenerationFor(path, rowKey) !== undefined;
    const leftRowKeys = new Set<RowKey>();
    for (const registered of sourceRegistry.paths()) {
      const edge = trailingEdge(registered);
      if (edge?.parentPath !== path) continue;
      if (!isPresent(edge.parentRowKey)) leftRowKeys.add(edge.parentRowKey);
    }
    // A row the grid's own remove holds out of view keeps its expansion:
    // if the remove is refused, the row comes back with the detail levels
    // that were open under it, each opened again.
    coordinator.releaseRows(
      path,
      Array.from(leftRowKeys, (rowKey) => makeRowId(path, rowKey)),
      (rowId) => {
        const key = rowKeyOfRowId(rowId);
        return isPresent(key) || rowRemovedByGrid(path, key);
      },
    );
    let registryChanged = false;
    for (const rowKey of leftRowKeys) {
      registryChanged =
        unregisterDescendantsOfRow(path, rowKey) || registryChanged;
    }
    if (registryChanged) notifyRegistryChanged();
  }

  // A row that is still displayed but that its source no longer lets expand,
  // such as a row whose new node has no children in a read-only child level,
  // releases its child levels as a row that left does. Its expansion toggle
  // stays, so the row reopens if it can expand again.
  function releaseRowsThatNoLongerExpand(path: GridPath): void {
    const displayed = displayedRowsRuntime.rows(path);
    const releasedRowIds = new Set<RowId>();
    for (const registered of sourceRegistry.paths()) {
      const edge = trailingEdge(registered);
      if (edge?.parentPath !== path) continue;
      const rowId = makeRowId(path, edge.parentRowKey);
      const row = displayedRowById(displayed, rowId);
      if (row && !rowExpandsIntoChildLevels(path, row)) {
        releasedRowIds.add(rowId);
      }
    }
    if (releasedRowIds.size === 0) return;
    for (const rowId of releasedRowIds) {
      coordinator.moveCursorsOntoRow(path, rowId);
    }
    let registryChanged = false;
    for (const rowId of releasedRowIds) {
      registryChanged =
        unregisterDescendantsOfRow(path, rowKeyOfRowId(rowId)) ||
        registryChanged;
    }
    if (registryChanged) notifyRegistryChanged();
  }

  function unregisterDescendantsOfRow(
    parentPath: GridPath,
    parentRowKey: RowKey,
  ): boolean {
    const descendants = sourceRegistry
      .paths()
      .filter((path) => isBelowParentRow(path, parentPath, parentRowKey))
      .sort(
        (left, right) =>
          decomposePath(right).edges.length - decomposePath(left).edges.length,
      );
    for (const path of descendants) unregisterLevel(path);
    return descendants.length > 0;
  }

  function isBelowParentRow(
    candidate: GridPath,
    parentPath: GridPath,
    parentRowKey: RowKey,
  ): boolean {
    let current = candidate;
    let edge = trailingEdge(current);
    while (edge) {
      if (
        edge.parentPath === parentPath &&
        edge.parentRowKey === parentRowKey
      ) {
        return true;
      }
      current = edge.parentPath;
      edge = trailingEdge(current);
    }
    return false;
  }

  function unregisterLevel(path: GridPath): void {
    // An open edit in a level that leaves the view is committed (`editFate`),
    // unless the grid's own remove took its master row or a row above it.
    const editing = interactionRuntime?.existingController(path);
    const edge = trailingEdge(path);
    if (
      editing?.getState().editing &&
      !shutdownRequested &&
      !(edge && rowRemovedByGrid(edge.parentPath, edge.parentRowKey))
    ) {
      try {
        editing.commitPendingEdit();
      } catch (error) {
        reportObserverError(error, args.onObserverError);
      }
    }
    const handle = sourceRegistry.deactivatePath(path);
    if (!handle) return;
    // Deactivation ran the registration cleanups, the level's disposer among
    // them, so its subscriptions (controller ones included) have ended before
    // the path's controller closes any edit and is dropped.
    interactionRuntime.unregister(path);
    displayedRowsRuntime.unregister(path);
    displayedTreeExpansion.unregister(path);
    cleanupSafely(() => phantoms.disposePath(path));
    sourceRegistry.disposeHandle(handle);
    phantomLifecycleSources.delete(path);
    levelsByPath.delete(path);
    shownChildLevelsCache.delete(path);
  }

  rowOperationsController = createRowOperations({
    registeredPaths: () => registeredPaths(),
    isRegistered: (path) => sourceRegistry.has(path),
    displayedRows: displayedRowsRuntime.rows,
    selectedRowIds,
    cellSelectedRowIds,
    membershipGeneration: sourceRegistry.membershipGenerationFor,
    isWritable: sourceRegistry.isWritable,
    removeRows,
    beginCursorContinuation: beginRemovalCursorContinuation,
    finishCursorContinuation: finishRemovalCursorContinuation,
    runOperation,
  });

  function dispose() {
    if (shutdownRequested) return;
    shutdownRequested = true;
    sourceRegistry.close();
    for (const level of levelsByPath.values()) {
      cleanupSafely(() => disposeGridLevelRuntime(level));
    }
    emitter.clear();
    registryListeners.clear();
    displayedRowsRuntime.dispose();
    displayedTreeExpansion.dispose();
    interactionRuntime.dispose();
    cleanupSafely(unsubscribeCursorRevision);
    loadedBoundaryRuntime?.dispose();
    cleanupSafely(offWrites);
    cleanupSafely(offRenames);
    // Closing drops what isn't sent, and waits for nothing: the data source
    // is released now, and every write promise left rejects with the reason
    // that the grid was closed.
    releaseRetainedResources();
  }

  function releaseRetainedResources(): void {
    if (retainedResourcesReleased) return;
    retainedResourcesReleased = true;
    cleanupSafely(() => dataSource.dispose());
    sourceRegistry.dispose();
    phantomLifecycleSources.clear();
    levelsByPath.clear();
    registeredLevelSnapshot = null;
    cleanupSafely(() => phantoms.dispose());
  }

  const internals: RuntimeKernel = {
    schema,
    schemaTopology,
    registeredPaths,
    subscribeRegistry,
    coordinator,
    cursorManager,
    interaction,
    activeRowFor: activeRowForPath,
    selectedRowsFor: selectedRowsForPath,
    selectedRowIds,
    rowInteractionSnapshotFor: rowInteractionSnapshotForPath,
    subscribeActiveRow,
    subscribeSelectedRows,
    subscribeSelectedRowIds,
    subscribeRowInteractionSnapshot,
    rowInteraction,
    displayedRowsFor: displayedRowsRuntime.rows,
    displayedRowSequenceFor: displayedRowsRuntime.sequence,
    displayedRowFor: displayedRowsRuntime.row,
    subscribeDisplayedRowSequence: displayedRowsRuntime.subscribeSequence,
    subscribeDisplayedRow: displayedRowsRuntime.subscribeRow,
    invalidateDisplayedRows: displayedRowsRuntime.invalidate,
    displayedTreeExpansion,
    sourceStateFor,
    controllerFor,
    schemaAt: schemaForPath,
    materializedChildren,
    shownChildLevels,
    rowExpandsIntoChildLevels,
    sourceFor,
    writeCell,
    applyChanges,
    createRow,
    planCursorContinuationForRowRemoval,
    applyCursorContinuation,
    commitPhantomRow,
    phantomBoundaryCellTarget: phantomLifecycle.boundaryCellTarget,
    phantomBoundaryRowTarget: phantomLifecycle.boundaryRowTarget,
    requestLoadedRowsBoundary,
    observe,
    command: mailbox.command,
    dispose,
    isDisposed: () => shutdownRequested,
    isLevelLive: (level) => levelLiveness.get(level)?.() ?? false,
  };
  runtimeRef = internals;
  // A root source that is ready at once publishes no snapshot change.
  for (const error of registerExpandedChildSources(
    root,
    initialExpansion(false),
    coordinator.expansionAt(root),
  )) {
    reportObserverError(error, args.onObserverError);
  }

  // A remove is a command: one step of the runtime's queue.
  function rowOperationsAsCommands(): GridRuntime["rowOperations"] {
    const operations = requireRowOperationsController().public;
    return Object.freeze({
      ...operations,
      remove: (targets: Parameters<typeof operations.remove>[0]) =>
        mailbox.asyncCommand(() => operations.remove(targets)),
    });
  }

  const publicRuntime: GridRuntime = Object.freeze({
    schema,
    interaction,
    root: levelRuntimeFor(root),
    level(path: GridPath) {
      assertLive();
      const level = levelsByPath.get(path);
      if (!level || !sourceRegistry.has(path)) {
        throw new Error("Grid level is no longer registered.");
      }
      return level;
    },
    registeredLevels,
    subscribeLevels: subscribeRegistry,
    activeRow: activeRowForRuntime,
    subscribeActiveRow(listener: () => void) {
      assertLive();
      return observe(subscribeRuntimeActiveRow, listener);
    },
    schemaAt: schemaForPath,
    rowOperations: rowOperationsAsCommands(),
    on<E extends keyof GridEvents>(
      event: E,
      listener: (payload: GridEvents[E]) => void,
    ) {
      assertLive();
      return emitter.on(event, listener);
    },
    hasUnsavedWork: () => (shutdownRequested ? false : dataSource.hasUnsavedWork?.() ?? false),
    dispose,
    isDisposed: () => shutdownRequested,
  });
  kernels.set(publicRuntime, internals);
  return publicRuntime;
}

function assertRowHeaderInteractionCompatibility(
  schema: GridSchema,
  interaction: GridInteractionConfig,
): void {
  if (interaction.mode !== "cell-grid") return;
  if (storedRowSelectionMode(interaction.selectedRows)) return;

  for (const [levelName, level] of Object.entries(schema.levels)) {
    if (level.rowHeaderColumn === "none") continue;
    throw new Error(
      `GridRuntime: level "${levelName}" declares a row header, but cell-grid row headers require independent row selection. Set rowHeaderColumn to "none" or configure interaction.selectedRows.sync as "independent".`,
    );
  }
}

// A tree level shows data rows as a tree. Structural rows and rollups have no
// place in it yet, so a source that sends them is refused like a source with
// broken row identity.
function assertTreeLevelNode(
  schema: LevelSchema,
  path: GridPath,
  node: TreeNode,
): void {
  if (!schema.tree) return;
  if (node.kind) {
    throw new Error(
      `GridRuntime: tree level "${schema.name}" at path "${path}" cannot show "${node.kind}" rows (row "${node.rowKey}").`,
    );
  }
  if (node.rollup) {
    throw new Error(
      `GridRuntime: tree level "${schema.name}" at path "${path}" cannot show rollup values (row "${node.rowKey}").`,
    );
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}


function snapshotGridSchema(schema: GridSchema): GridSchema {
  const levels: Record<string, LevelSchema> = {};
  for (const [name, level] of Object.entries(schema.levels)) {
    const columns = level.columns.map((column) =>
      Object.freeze({
        ...column,
        ...(column.edit
          ? {
              edit: Object.freeze({
                ...column.edit,
                startsOn: Object.freeze([...column.edit.startsOn]),
              }),
            }
          : {}),
        ...(column.group ? { group: Object.freeze({ ...column.group }) } : {}),
        ...(column.activation
          ? {
              activation: Object.freeze({
                ...column.activation,
                startsOn: Object.freeze([...column.activation.startsOn]),
              }),
            }
          : {}),
      }),
    );
    const rowHeaderColumn =
      typeof level.rowHeaderColumn === "object"
        ? Object.freeze({ ...level.rowHeaderColumn })
        : level.rowHeaderColumn;
    levels[name] = Object.freeze({
      ...level,
      columns: Object.freeze(columns),
      rowHeaderColumn,
      options: Object.freeze({ ...level.options }),
      childLevels: Object.freeze([...level.childLevels]),
      ...(level.tree ? { tree: Object.freeze({ ...level.tree }) } : {}),
      ...(level.grouping
        ? { grouping: Object.freeze({ ...level.grouping }) }
        : {}),
    });
  }
  return Object.freeze({
    rootLevel: schema.rootLevel,
    levels: Object.freeze(levels),
  });
}

function snapshotGridInteraction(
  interaction: GridInteractionConfig,
): GridInteractionConfig {
  if (interaction.mode === "cell-grid") {
    return Object.freeze({
      ...interaction,
      activeCell: Object.freeze({
        ...interaction.activeCell,
        keyboard: Object.freeze({
          arrows: Object.freeze({
            ...interaction.activeCell.keyboard.arrows,
          }),
        }),
      }),
      selectedCells: Object.freeze({ ...interaction.selectedCells }),
      activeRow:
        interaction.activeRow.kind === "none"
          ? Object.freeze({ kind: "none" as const })
          : interaction.activeRow.activation === undefined
            ? Object.freeze({ ...interaction.activeRow })
            : Object.freeze({
                ...interaction.activeRow,
                activation: Object.freeze({
                  startsOn: Object.freeze([
                    ...interaction.activeRow.activation.startsOn,
                  ]),
                }),
              }),
      selectedRows: snapshotSelectedRows(interaction.selectedRows),
    });
  }
  return Object.freeze({
    ...interaction,
    activeCell: Object.freeze({ ...interaction.activeCell }),
    selectedCells: Object.freeze({ ...interaction.selectedCells }),
    activeRow: Object.freeze({
      ...interaction.activeRow,
      keyboard: Object.freeze({ ...interaction.activeRow.keyboard }),
      ...(interaction.activeRow.activation
        ? {
            activation: Object.freeze({
              startsOn: Object.freeze([
                ...interaction.activeRow.activation.startsOn,
              ]),
            }),
          }
        : {}),
    }),
    selectedRows: snapshotSelectedRows(interaction.selectedRows),
  });
}

function snapshotSelectedRows(
  selectedRows: GridInteractionConfig["selectedRows"],
): GridInteractionConfig["selectedRows"] {
  if (selectedRows.kind === "none") {
    return Object.freeze({ kind: "none" });
  }
  return Object.freeze({
    ...selectedRows,
    sync: Object.freeze({ ...selectedRows.sync }),
  });
}

function errorOf(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function rowCursorSnapshotEqual(
  a: RowCursor | null,
  b: RowCursor | null,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.path === b.path && a.rowId === b.rowId;
}

function rowSelectionExactEqual(a: RowSelection, b: RowSelection): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.size !== b.size) return false;
  for (const rowId of a) {
    if (!b.has(rowId)) return false;
  }
  return true;
}

function rowIdSnapshotsEqual(
  a: readonly RowId[],
  b: readonly RowId[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
