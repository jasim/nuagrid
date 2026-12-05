// The structural channel — one store per runtime.
//
// Owns cross-path state: the global `cellCursor`, the global `rowCursor`, the
// latest independent-row-selection lead, and which rows are expanded. These
// are cross-path decisions because:
//
//   - A cursor is a single piece of state across the whole grid. The active
//     path is the path the cursor is on (`CursorManager.currentCursorPath`).
//     Active-ness determines whether a level is "live" or "ghost" — a visual
//     distinction that belongs to the grid as a whole.
//   - Expansion drives which GridLevels mount and how cross-level
//     keyboard routing works between levels. Toggling expand on path
//     "orders" affects what the user sees under path
//     "orders.ord-3.lines".
//
// The coordinator never tracks the visible-order projection itself —
// it reads runtime + coordinator state at call time through
// `resolveVisibleRowNavigation`. There is no cached projection, no "topology
// snapshot": render and navigation read the same live inputs and so
// cannot disagree.
//
// Interaction adapters emit a `CellNavigationIntent` or a
// `CellRowSelectionIntent` in a cell grid, and a `RowNavigationIntent` in a
// row list. The coordinator
// resolves keyboard and pointer intent from the canonical cursors, then
// dispatches through the cursor manager — the sole writer of global cursors
// and controller live-focus mirrors. The per-controller reducer is not in
// either cursor movement path.
//
// In cell-grid mode, the coordinator also owns the transition between cell
// ranges and independent row-operation selection. A cell press clears row
// selection before it moves the cell cursor. A row press clears cell ranges
// before it applies the row gesture. CursorManager and `rowInteraction` stay
// path-local; callers that use those lower-level commands retain explicit
// control over their own composition.
//
// `setCellCursor` and `setRowCursor` are invoked only by the cursor manager.
// Every other call site (movement, navigate, click) goes through the cursor
// manager so the denormalization invariant is maintained in lockstep.
//
// Expansion is stored as one `ExpansionView` per path: a default plus the
// rows the user toggled, so rows that load later follow the default. A path
// without a stored view reads the level's default (`levelDefaultExpanded`).
// Every reader goes through `expansionAt` and `isRowExpanded`.
//
// `beforeExpand(path, before, after)` is the seam the runtime uses to drive
// its child source registry: before a view that expands rows is written, the
// runtime registers the child levels of the rows it expands, so
// `resolveVisibleRowNavigation` can include them on the next traversal.
//
// For the four-channel invariant this wires into, see `index.ts`.

import { createStore, type StoreApi } from "zustand/vanilla";
import {
  trailingEdge,
  type CellCursor,
  type ColId,
  type GridPath,
  type RowId,
} from "../types/identity";
import type { RowCursor } from "../types/row-selection";
import type { LevelRowKind } from "../types/level-row";
import type { RowCapabilities } from "../types/capabilities";
import type {
  CommitTarget,
  CellNavigationIntent,
  CellRowSelectionIntent,
  RowNavigationIntent,
  RowDirection,
} from "../types/action";
import type { RuntimeKernel } from "../runtime/runtime";
import type { CursorManagerInternal } from "./cursor-manager";
import {
  resolveLandingColumn,
  resolveRowSelectableNavigation,
  resolveVisibleRowNavigation,
} from "./visible-order";
import {
  presentationColumnOrder,
  type GridPresentation,
} from "../types/presentation";
import {
  canHoldCellCursor,
  firstFocusableRow,
} from "../types/level-row-traversal";
import {
  initialExpansion,
  isRowExpanded,
  pruneExpansionView,
  withAllRowsExpanded,
  withRowExpanded,
  type ExpansionView,
} from "../types/expansion";
import { displayedRowById } from "../types/level-row";

export type CoordinatorState = {
  cellCursor: CellCursor | null;
  rowCursor: RowCursor | null;
  // Last row that a gesture made the lead of independent row selection. A
  // structural row selector has no cell coordinate, so deletion continuation
  // uses this value when neither interaction cursor identifies an origin.
  rowSelectionLead: RowCursor | null;
  // Paths whose expansion differs from their level's default, or was set by
  // `expandAll` / `collapseAll`. Read through `expansionAt`.
  expansion: Map<GridPath, ExpansionView>;
};

export interface GridCoordinatorVerbs {
  // Identity-stable while the path's expansion does not change.
  expansionAt: (path: GridPath) => ExpansionView;
  expand: (path: GridPath, rowId: RowId) => void;
  collapse: (path: GridPath, rowId: RowId) => void;
  toggleExpand: (path: GridPath, rowId: RowId) => void;
  expandAll: (path: GridPath) => void;
  collapseAll: (path: GridPath) => void;
  // `presentation` is call-time render state, never stored: column movement
  // resolves against the order the caller renders.
  navigateCell: (
    fromPath: GridPath,
    intent: CellNavigationIntent,
    presentation: GridPresentation,
  ) => void;
  // A cell grid's row-selection commands: a row press (on a row-header cell
  // or a row's selector) and the grid-wide clear.
  selectRows: (fromPath: GridPath, intent: CellRowSelectionIntent) => void;
  navigateRow: (fromPath: GridPath, intent: RowNavigationIntent) => void;
}

type ReadonlyCoordinatorStore = Pick<
  StoreApi<CoordinatorState>,
  "getState" | "getInitialState" | "subscribe"
>;

export type GridCoordinatorPublic = ReadonlyCoordinatorStore &
  GridCoordinatorVerbs;

export type GridCoordinatorStore = StoreApi<CoordinatorState> &
  GridCoordinatorVerbs & {
    // Internal: only the cursor manager writes the cursor.
    setCellCursor: (cursor: CellCursor | null) => void;
    setRowCursor: (cursor: RowCursor | null) => void;
    setRowSelectionLead: (lead: RowCursor | null) => void;
    // Internal: rows left the loaded rows of `path`. Moves a cursor out of
    // the child levels of `leftRowIds` while those rows are still displayed,
    // and drops the toggles of rows that `isPresent` rejects.
    releaseRows: (
      path: GridPath,
      leftRowIds: readonly RowId[],
      isPresent: (rowId: RowId) => boolean,
    ) => void;
    // Internal: moves a cursor inside the child levels of `rowId` onto the
    // row, or clears it when the row cannot hold it. Toggles are kept.
    moveCursorsOntoRow: (path: GridPath, rowId: RowId) => void;
  };

export type CreateCoordinatorArgs = {
  // Live runtime reference. The coordinator does not hold any derived
  // view; it queries the runtime each call so a freshly resolved child
  // source or a freshly applied sort is reflected immediately.
  getRuntime: () => RuntimeKernel;
  // Cursor manager reference, bound after construction (the cursor manager
  // depends on the coordinator and the controllerFor lookup). The coordinator
  // never writes cursors itself — it asks the cursor manager to apply targets,
  // and the cursor manager reaches back to `setCellCursor` / `setRowCursor` to
  // write the global half of the denormalisation.
  getCursorManager: () => CursorManagerInternal;
  capabilitiesFor: (kind: LevelRowKind) => RowCapabilities;
  // The default expansion of the level at `path`, read when the path has no
  // stored view.
  defaultExpandedAt: (path: GridPath) => boolean;
  // Invoked just before the coordinator writes `after`, a view that expands
  // rows `before` does not. The runtime registers those rows' child levels so
  // that downstream readers (GridLevel mount, visible-order traversal) see
  // the new paths on the next sample. A throw leaves the expansion unchanged.
  beforeExpand?: (
    path: GridPath,
    before: ExpansionView,
    after: ExpansionView,
  ) => void;
};

type LoadedRowsBoundaryEvent = Parameters<
  RuntimeKernel["requestLoadedRowsBoundary"]
>[0];
type LoadedRowsBoundaryRequest =
  | Omit<Extract<LoadedRowsBoundaryEvent, { kind: "cell" }>, "loadPath">
  | Omit<Extract<LoadedRowsBoundaryEvent, { kind: "row" }>, "loadPath">;

export function createGridCoordinator(
  args: CreateCoordinatorArgs,
): GridCoordinatorStore {
  const initial: CoordinatorState = {
    cellCursor: null,
    rowCursor: null,
    rowSelectionLead: null,
    expansion: new Map(),
  };
  const store = createStore<CoordinatorState>(
    () => initial,
  ) as GridCoordinatorStore;

  const coordinatorStore = store;

  store.setCellCursor = (cursor) => {
    const cur = store.getState();
    if (cur.cellCursor === cursor) return;
    store.setState({ ...cur, cellCursor: cursor }, true);
  };

  store.setRowCursor = (cursor) => {
    const cur = store.getState();
    if (cur.rowCursor === cursor) return;
    store.setState({ ...cur, rowCursor: cursor }, true);
  };

  store.setRowSelectionLead = (lead) => {
    const cur = store.getState();
    const previous = cur.rowSelectionLead;
    if (
      (!previous && !lead) ||
      (previous &&
        lead &&
        previous.path === lead.path &&
        previous.rowId === lead.rowId)
    ) {
      return;
    }
    store.setState({ ...cur, rowSelectionLead: lead }, true);
  };

  function expansionAt(path: GridPath): ExpansionView {
    return (
      store.getState().expansion.get(path) ??
      initialExpansion(args.defaultExpandedAt(path))
    );
  }
  store.expansionAt = expansionAt;

  store.expand = (path, rowId) => {
    setExpanded(path, rowId, true);
  };

  store.collapse = (path, rowId) => {
    setExpanded(path, rowId, false);
  };

  store.toggleExpand = (path, rowId) => {
    setExpanded(path, rowId, !isRowExpanded(expansionAt(path), rowId));
  };

  store.releaseRows = (path, leftRowIds, isPresent) => {
    const cur = store.getState();
    for (const rowId of leftRowIds) {
      moveCursorsOutOfCollapsedRow(cur, path, rowId);
    }
    const current = store.getState().expansion.get(path);
    if (!current) return;
    const next = pruneExpansionView(current, isPresent);
    if (next !== current) writeExpansion(path, next);
  };

  store.moveCursorsOntoRow = (path, rowId) => {
    moveCursorsOutOfCollapsedRow(store.getState(), path, rowId);
  };

  store.expandAll = (path) => setAllExpanded(path, true);
  store.collapseAll = (path) => setAllExpanded(path, false);

  function writeExpansion(path: GridPath, next: ExpansionView): void {
    const cur = store.getState();
    const nextExpansion = new Map(cur.expansion);
    nextExpansion.set(path, next);
    store.setState({ ...cur, expansion: nextExpansion }, true);
  }

  function setAllExpanded(path: GridPath, expanded: boolean): void {
    const current = expansionAt(path);
    const next = withAllRowsExpanded(current, expanded);
    if (next === current) return;
    if (expanded) args.beforeExpand?.(path, current, next);
    const cur = store.getState();
    writeExpansion(path, next);
    if (!expanded) {
      for (const row of args.getRuntime().displayedRowsFor(path).rows) {
        if (isRowExpanded(current, row.id)) {
          moveCursorsOutOfCollapsedRow(cur, path, row.id);
        }
      }
    }
  }

  function setExpanded(path: GridPath, rowId: RowId, expanded: boolean): void {
    const current = expansionAt(path);
    const next = withRowExpanded(current, rowId, expanded);
    if (next === current) return;

    // Resolve child sources BEFORE we mutate state — readers of the shown
    // child levels (`runtime.shownChildLevels`) see the expansion and the
    // registered children together, and the runtime's beforeExpand is what
    // populates the registry with the new child paths.
    if (expanded) args.beforeExpand?.(path, current, next);
    const cur = store.getState();
    writeExpansion(path, next);
    if (!expanded) moveCursorsOutOfCollapsedRow(cur, path, rowId);
  }

  // Moves a cursor that was inside a collapsed row's child levels onto the
  // row itself, or clears it. `cur` is the state before the collapse.
  // Focus inside a child level that unmounts is handled in
  // react/internal/level-roots.ts.
  function moveCursorsOutOfCollapsedRow(
    cur: CoordinatorState,
    path: GridPath,
    rowId: RowId,
  ): void {
    const runtime = args.getRuntime();
    const cursorManager = args.getCursorManager();
    const cellCursor = cur.cellCursor;
    const rowCursor = cur.rowCursor;
    const collapsedChildPaths = runtime.materializedChildren(path, rowId);
    const parentRow = displayedRowById(runtime.displayedRowsFor(path), rowId);
    const parentSchema = runtime.schemaAt(path);
    if (cellCursor) {
      const cellCursorIsInCollapsedSubtree = collapsedChildPaths.some(
        (cp) => cellCursor.path === cp || cellCursor.path.startsWith(`${cp}.`),
      );
      if (cellCursorIsInCollapsedSubtree) {
        const parentCol =
          parentSchema.columns.find((c) => c.id === cellCursor.colId)?.id ??
          parentSchema.columns[0]?.id;
        if (
          parentCol &&
          canHoldCellCursor(
            runtime.displayedRowsFor(path),
            rowId,
            args.capabilitiesFor,
          )
        ) {
          cursorManager.relocateCellCursor({ path, rowId, colId: parentCol });
        } else {
          cursorManager.clearCellCursor();
        }
      }
    }
    if (rowCursor) {
      const rowCursorIsInCollapsedSubtree = collapsedChildPaths.some(
        (cp) => rowCursor.path === cp || rowCursor.path.startsWith(`${cp}.`),
      );
      // Row cursor fallback is row-selectability based, not cell-focusability
      // based. The row cursor exists to drive row operations, so it must only
      // land where row selection could also land.
      if (
        rowCursorIsInCollapsedSubtree &&
        parentRow &&
        args.capabilitiesFor(parentRow.kind).rowCursor
      ) {
        cursorManager.relocateRowCursor({ path, rowId });
      } else if (rowCursorIsInCollapsedSubtree) {
        cursorManager.clearRowCursor();
      }
    }
  }

  function rowMoveFor(intent: CellNavigationIntent): {
    direction: RowDirection;
    colPolicy: "preserve" | "first" | "last";
    extend: boolean;
  } | null {
    switch (intent.type) {
      case "moveRow":
        return {
          direction: intent.direction,
          colPolicy: intent.colPolicy,
          extend: intent.extend,
        };
      case "moveRowDelta":
        return {
          direction: { delta: intent.delta },
          colPolicy: intent.colPolicy,
          extend: intent.extend,
        };
      case "moveGridEdge":
        return {
          direction: intent.edge,
          colPolicy: intent.colPolicy,
          extend: intent.extend,
        };
      default:
        return null;
    }
  }

  function nextColForDirection(
    schema: readonly { id: ColId }[],
    fromColId: ColId,
    direction: "left" | "right" | "rowStart" | "rowEnd",
  ): ColId | null {
    const idx = schema.findIndex((c) => c.id === fromColId);
    if (idx < 0) return null;
    let nextIdx: number;
    switch (direction) {
      case "left":
        nextIdx = Math.max(0, idx - 1);
        break;
      case "right":
        nextIdx = Math.min(schema.length - 1, idx + 1);
        break;
      case "rowStart":
        nextIdx = 0;
        break;
      case "rowEnd":
        nextIdx = schema.length - 1;
        break;
    }
    return schema[nextIdx]?.id ?? null;
  }

  function loadedRowsBoundaryCandidatePaths(path: GridPath): GridPath[] {
    // When focus is inside expanded detail rows, the loaded window the user can
    // extend may belong to an ancestor table. Example: a book row is expanded
    // and focus is on that book's last quote. Pressing Down should first give
    // the quote list a chance to load more rows if it owns that boundary, then
    // give the books table a chance to load more books.
    const paths: GridPath[] = [];
    let current: GridPath | null = path;
    while (current) {
      paths.push(current);
      current = trailingEdge(current)?.parentPath ?? null;
    }
    return paths;
  }

  function requestLoadedRowsBoundary(
    runtime: RuntimeKernel,
    navigation: LoadedRowsBoundaryRequest,
  ): boolean {
    // Ask nearest-to-farthest so nested tables keep their own loading policy.
    // If the focused detail list cannot load more rows, the request climbs to
    // the parent table instead of falling through to append-row behavior too
    // early.
    for (const loadPath of loadedRowsBoundaryCandidatePaths(
      navigation.origin.path,
    )) {
      if (runtime.requestLoadedRowsBoundary({ ...navigation, loadPath })) {
        return true;
      }
    }
    return false;
  }

  function navigationColumns(
    runtime: RuntimeKernel,
    path: GridPath,
    presentation: GridPresentation,
  ) {
    return presentationColumnOrder(
      runtime.schemaAt(path).columns,
      presentation,
    );
  }

  function intentForCommit(
    target: Exclude<CommitTarget, "stay">,
    current: CellCursor,
    runtime: RuntimeKernel,
    presentation: GridPresentation,
  ): CellNavigationIntent {
    switch (target) {
      case "up":
      case "down":
        return {
          type: "moveRow",
          direction: target,
          colPolicy: "preserve",
          extend: false,
        };
      case "pageUp":
        return {
          type: "moveRowDelta",
          delta: -10,
          colPolicy: "preserve",
          extend: false,
        };
      case "pageDown":
        return {
          type: "moveRowDelta",
          delta: 10,
          colPolicy: "preserve",
          extend: false,
        };
      case "start":
      case "end":
        return {
          type: "moveGridEdge",
          edge: target === "start" ? "first" : "last",
          colPolicy: "preserve",
          extend: false,
        };
      case "next": {
        const columns = navigationColumns(runtime, current.path, presentation);
        const idx = columns.findIndex((c) => c.id === current.colId);
        return idx >= 0 && idx < columns.length - 1
          ? { type: "moveColumn", direction: "right", extend: false }
          : {
              type: "moveRow",
              direction: "down",
              colPolicy: "first",
              extend: false,
            };
      }
      case "prev": {
        const columns = navigationColumns(runtime, current.path, presentation);
        const idx = columns.findIndex((c) => c.id === current.colId);
        return idx > 0
          ? { type: "moveColumn", direction: "left", extend: false }
          : {
              type: "moveRow",
              direction: "up",
              colPolicy: "last",
              extend: false,
            };
      }
      case "left":
      case "right":
      case "rowStart":
      case "rowEnd":
        return { type: "moveColumn", direction: target, extend: false };
    }
  }

  function resolveMovement(
    intent: CellNavigationIntent,
    fromPath: GridPath,
    cursor: CellCursor | null,
    runtime: RuntimeKernel,
    presentation: GridPresentation,
  ): CellCursor | null {
    if (intent.type === "focusFirstCell") {
      const first = firstFocusableRow(
        runtime.displayedRowsFor(fromPath),
        args.capabilitiesFor,
      );
      const colId = navigationColumns(runtime, fromPath, presentation)[0]?.id;
      return first && colId ? { path: fromPath, rowId: first.id, colId } : null;
    }

    if (!cursor || cursor.path !== fromPath) return null;

    if (intent.type === "commitMove") {
      return resolveMovement(
        intentForCommit(intent.target, cursor, runtime, presentation),
        fromPath,
        cursor,
        runtime,
        presentation,
      );
    }

    if (intent.type === "moveColumn") {
      const nextColId = nextColForDirection(
        navigationColumns(runtime, fromPath, presentation),
        cursor.colId,
        intent.direction,
      );
      return nextColId
        ? { path: fromPath, rowId: cursor.rowId, colId: nextColId }
        : null;
    }

    const move = rowMoveFor(intent);
    if (!move) return null;
    const result = resolveVisibleRowNavigation(
      runtime,
      { path: fromPath, rowId: cursor.rowId, colId: cursor.colId },
      move.direction,
      move.colPolicy,
      { capabilitiesFor: args.capabilitiesFor, presentation },
    );
    if (result.target) return result.target;
    // A table may show footer or subtotal rows that are not real keyboard
    // targets. Treat those rows the same for in-window movement and boundary
    // loads, so pressing Down at the last editable row behaves predictably.
    // Creating a phantom row is the fallback only when the app declines the
    // boundary load.
    if (
      result.overflow &&
      requestLoadedRowsBoundary(runtime, {
        kind: "cell",
        direction: result.overflow === "next" ? "after" : "before",
        origin: cursor,
        colPolicy: move.colPolicy,
        extend: move.extend,
      })
    ) {
      return null;
    }
    if (result.overflow !== "next") return null;
    // The phantom channel mints the add-row target; the landing column is
    // resolved here, in rendered order.
    const landingColId = resolveLandingColumn(
      navigationColumns(runtime, fromPath, presentation),
      cursor.colId,
      move.colPolicy,
    );
    return landingColId
      ? runtime.phantomBoundaryCellTarget(fromPath, landingColId)
      : null;
  }

  function clearCellRangesAcrossGrid(
    runtime: RuntimeKernel,
    cursorManager: CursorManagerInternal,
  ): void {
    if (runtime.interaction.mode !== "cell-grid") return;
    // Controllers and child sources survive collapse. A range in a collapsed
    // child table is still live state and will reappear when that child mounts
    // again. `registeredPaths()` includes those materialized children, so a
    // row interaction clears every retained range rather than only visible
    // levels. `clearCellRange` leaves the global cell cursor unchanged.
    for (const path of runtime.registeredPaths()) {
      cursorManager.clearCellRange(path);
    }
  }

  function clearRowSelectionAcrossGrid(
    runtime: RuntimeKernel,
    exceptPath?: GridPath,
  ): void {
    // Row selection is stored per path and outlives DOM presence. Replace and
    // extend leave the current path for the final write; extend can therefore
    // reuse that path's anchor, while replace overwrites its selection. Cell
    // presses and explicit whole-grid clears omit the exception and remove
    // operation targets from every materialized level.
    for (const path of runtime.registeredPaths()) {
      if (path !== exceptPath) runtime.rowInteraction.clearRowSelection(path);
    }
  }

  function applyRowPress(
    runtime: RuntimeKernel,
    cursorManager: CursorManagerInternal,
    fromPath: GridPath,
    intent: Extract<CellRowSelectionIntent, { type: "rowPressed" }>,
  ): void {
    // Ordering is observable. Cell ranges disappear before row-selection
    // subscribers run. The origin then establishes the correct logical focus:
    // a data-backed row header remains the active cell, while a structural
    // control leaves its button as the interaction target and clears the cell
    // cursor. Row selection is written last so subscribers see the completed
    // cell-to-row transition.
    clearCellRangesAcrossGrid(runtime, cursorManager);
    if (intent.origin.kind === "cell") {
      // A mouse press on a row-header cell sends a cell origin; selectRows
      // has already made a press on a row that cannot hold the cursor inert.
      cursorManager.moveCellCursorTo(
        { path: fromPath, ...intent.origin.target },
        "take",
      );
    } else {
      cursorManager.clearCellCursor();
    }

    if (intent.gesture === "toggle") {
      // Toggle supports multi-selection across parent and child tables. It
      // changes one path without discarding selected rows in other paths.
      runtime.rowInteraction.toggleRowSelection(fromPath, intent.target);
      return;
    }

    // Replace and extend establish one active row-selection path. Clearing
    // other paths first prevents subscribers from briefly observing the new
    // selection together with stale operation targets elsewhere in the grid.
    clearRowSelectionAcrossGrid(runtime, fromPath);
    if (intent.gesture === "extend") {
      runtime.rowInteraction.extendRowSelectionTo(fromPath, intent.target);
    } else {
      runtime.rowInteraction.selectRow(fromPath, intent.target);
    }
  }

  // A press on a row that cannot hold the cell cursor (a footer) is inert:
  // the cursor, any cell range and the row selection stay as they were. The
  // cell's mousedown prevents the browser's own focus move, so the press
  // focuses the pressed level here, unless an editor is open anywhere in the
  // grid: the press moves no cursor, so nothing would commit that edit, and
  // the editor keeps the keyboard.
  function focusLevelForInertPress(runtime: RuntimeKernel, path: GridPath) {
    const editorOpen = runtime
      .registeredPaths()
      .some((registered) => runtime.controllerFor(registered).getState().editing);
    if (!editorOpen) runtime.controllerFor(path).focus();
  }

  store.selectRows = (fromPath, intent) => {
    const runtime = args.getRuntime();
    if (intent.type === "clearRowSelection") {
      clearRowSelectionAcrossGrid(runtime);
      return;
    }
    if (
      intent.origin.kind === "cell" &&
      !canHoldCellCursor(
        runtime.displayedRowsFor(fromPath),
        intent.target,
        args.capabilitiesFor,
      )
    ) {
      focusLevelForInertPress(runtime, fromPath);
      return;
    }
    applyRowPress(runtime, args.getCursorManager(), fromPath, intent);
  };

  store.navigateCell = (fromPath, intent, presentation) => {
    const runtime = args.getRuntime();
    const cursorManager = args.getCursorManager();
    if (intent.type === "cellPressed") {
      if (
        !canHoldCellCursor(
          runtime.displayedRowsFor(fromPath),
          intent.target.rowId,
          args.capabilitiesFor,
        )
      ) {
        if (intent.focus === "take") focusLevelForInertPress(runtime, fromPath);
        return;
      }
      // A cell press starts cell interaction for the whole grid. Explicit row
      // operation targets are cleared before the cursor move publishes new
      // live focus. The cursor manager deliberately does not mutate row
      // selection, so this coordination belongs at this boundary.
      clearRowSelectionAcrossGrid(runtime);
      const target = { path: fromPath, ...intent.target };
      if (intent.extend) {
        cursorManager.extendCellSelectionTo(target, intent.focus);
      } else {
        cursorManager.moveCellCursorTo(target, intent.focus);
      }
      return;
    }
    if (intent.type === "clearCellSelection") {
      cursorManager.clearCellRange(fromPath);
      return;
    }
    if (intent.type === "toggleRowExpansion") {
      runtime.displayedTreeExpansion.toggle(fromPath, intent.rowId);
      return;
    }
    if (intent.type === "toggleActiveRowSelection") {
      // In cell-grid mode the active row is derived from the cell cursor.
      // Resolve it before any selection writes, clear remembered ranges, and
      // keep the cursor in place so the keyboard selection command toggles an
      // operation target without moving keyboard focus.
      const active = runtime.activeRowFor(fromPath);
      if (!active) return;
      clearCellRangesAcrossGrid(runtime, cursorManager);
      runtime.rowInteraction.toggleRowSelection(active.path, active.rowId);
      return;
    }
    const current = cursorManager.currentCellCursor();
    const target = resolveMovement(
      intent,
      fromPath,
      current,
      runtime,
      presentation,
    );
    if (!target) return;
    const extend = "extend" in intent && intent.extend;
    if (extend && current && target.path === current.path) {
      cursorManager.extendCellSelectionTo(target, "take");
    } else {
      cursorManager.moveCellCursorTo(target, "take");
    }
    // Navigation may resolve to a cell outside the current viewport. Reveal is
    // requested here, not by the cursor manager, so pointer-originated cursor
    // placement can update focus without unexpectedly moving visible content.
    // It reveals where the move landed: a save the move set off can take the
    // target away, its level with it (`applyCellCursor`).
    const landed = cursorManager.currentCellCursor();
    if (!landed) return;
    runtime
      .controllerFor(landed.path)
      .revealCell({ rowId: landed.rowId, colId: landed.colId });
  };

  function resolveRowMovement(
    intent: RowNavigationIntent,
    fromPath: GridPath,
    rowCursor: RowCursor | null,
    runtime: RuntimeKernel,
  ): RowCursor | null {
    if (intent.type === "focusFirstRow") {
      // Row-list focus starts on the first row that can be an operation target.
      // Synthetic subtotal/footer rows may still render, but the row cursor
      // should not land on them.
      const first = runtime
        .displayedRowsFor(fromPath)
        .rows.find((row) => args.capabilitiesFor(row.kind).rowCursor);
      return first ? { path: fromPath, rowId: first.id } : null;
    }
    if (!rowCursor || rowCursor.path !== fromPath) return null;
    if (intent.type === "moveActiveRow") {
      // Row traversal is deliberately column-free. It uses the same
      // rowSelectable gate as row selection so keyboard focus and operation
      // selection cannot disagree about which rows are valid.
      const result = resolveRowSelectableNavigation(
        runtime,
        rowCursor,
        intent.direction,
      );
      if (result.target) return result.target;
      // In a row-list, keyboard focus follows rows the app can operate on.
      // A visible footer at the edge should not block a boundary load, and it
      // should not become the row cursor's landing target.
      if (
        result.overflow &&
        requestLoadedRowsBoundary(runtime, {
          kind: "row",
          direction: result.overflow === "next" ? "after" : "before",
          origin: rowCursor,
          extend: intent.extend,
        })
      ) {
        return null;
      }
      return result.overflow === "next"
        ? runtime.phantomBoundaryRowTarget(fromPath)
        : null;
    }
    if (intent.type === "moveActiveRowEdge") {
      return resolveRowSelectableNavigation(
        runtime,
        rowCursor,
        intent.edge === "first" ? "first" : "last",
      ).target;
    }
    if (intent.type === "moveActiveRowDelta") {
      const result = resolveRowSelectableNavigation(
        runtime,
        rowCursor,
        {
          delta: intent.delta,
        },
      );
      if (result.target) return result.target;
      // Page-sized row-list jumps should not skip the rest of the current
      // page. First land on the nearest selectable edge row; a later jump from
      // that edge can ask the app for the adjacent page.
      if (
        result.overflow &&
        requestLoadedRowsBoundary(runtime, {
          kind: "row",
          direction: result.overflow === "next" ? "after" : "before",
          origin: rowCursor,
          extend: intent.extend,
        })
      ) {
        return null;
      }
      return result.overflow === "next"
        ? runtime.phantomBoundaryRowTarget(fromPath)
        : null;
    }
    return null;
  }

  // Row-list keys in a tree level, and on the group rows of a grouped level,
  // follow the WAI-ARIA treegrid pattern: Right expands a collapsed parent
  // and otherwise moves to its first child, Left collapses an expanded parent
  // and otherwise moves to the parent, and Space toggles. A leaf does nothing
  // on Right or Space.
  function applyTreeRowIntent(
    runtime: RuntimeKernel,
    cursorManager: CursorManagerInternal,
    active: RowCursor,
    type: "expandActiveRow" | "collapseActiveRow" | "toggleActiveRowExpansion",
  ): void {
    const { path, rowId } = active;
    const tree = runtime.displayedTreeExpansion;
    const hasChildren = tree.hasChildren(path, rowId);
    const expanded = tree.isExpanded(path, rowId);
    if (type === "toggleActiveRowExpansion") {
      tree.toggle(path, rowId);
      return;
    }
    if (type === "expandActiveRow") {
      if (!hasChildren) return;
      if (!expanded) {
        tree.expand(path, rowId);
        return;
      }
      moveRowCursorWithinTree(
        runtime,
        cursorManager,
        path,
        tree.childrenOf(path, rowId)[0] ?? null,
      );
      return;
    }
    if (expanded) {
      tree.collapse(path, rowId);
      return;
    }
    moveRowCursorWithinTree(
      runtime,
      cursorManager,
      path,
      tree.parentOf(path, rowId),
    );
  }

  function moveRowCursorWithinTree(
    runtime: RuntimeKernel,
    cursorManager: CursorManagerInternal,
    path: GridPath,
    target: RowId | null,
  ): void {
    if (!target) return;
    const row = displayedRowById(runtime.displayedRowsFor(path), target);
    if (!row || !args.capabilitiesFor(row.kind).rowCursor) return;
    cursorManager.moveRowCursorTo({ path, rowId: target }, "take");
    runtime.controllerFor(path).revealRow(target);
  }

  store.navigateRow = (fromPath, intent) => {
    const runtime = args.getRuntime();
    const cursorManager = args.getCursorManager();
    if (
      intent.type === "expandActiveRow" ||
      intent.type === "collapseActiveRow" ||
      intent.type === "toggleActiveRowExpansion"
    ) {
      const active = runtime.activeRowFor(fromPath);
      if (!active) return;
      // Every row of a tree level follows the tree keys, leaves included
      // (Left on a leaf moves to its parent). In a grouped level only group
      // rows do; a data row inside a group expands into child levels below.
      if (runtime.schemaAt(active.path).tree !== undefined) {
        applyTreeRowIntent(runtime, cursorManager, active, intent.type);
        return;
      }
      // A group row is a parent in its level's group tree.
      const groups = runtime.displayedTreeExpansion;
      if (groups.hasChildren(active.path, active.rowId)) {
        applyTreeRowIntent(runtime, cursorManager, active, intent.type);
        return;
      }
      const row = displayedRowById(
        runtime.displayedRowsFor(active.path),
        active.rowId,
      );
      if (!row) return;
      const canExpand = runtime.rowExpandsIntoChildLevels(active.path, row);
      const expanded =
        canExpand && isRowExpanded(expansionAt(active.path), active.rowId);
      // Left on a row inside a group whose child levels are not open moves
      // to its group row, as Left on a tree leaf moves to its parent.
      if (intent.type === "collapseActiveRow" && !expanded) {
        moveRowCursorWithinTree(
          runtime,
          cursorManager,
          active.path,
          groups.parentOf(active.path, active.rowId),
        );
        return;
      }
      if (!canExpand) return;
      if (intent.type === "expandActiveRow" && expanded) return;
      store.toggleExpand(active.path, active.rowId);
      return;
    }
    if (intent.type === "rowPressed") {
      // A press moves the row cursor before a toggle, so a following
      // Shift-press extends from the toggled row. The toggle command decides
      // whether the configuration has a stored selection to change.
      const target = { path: fromPath, rowId: intent.target };
      if (intent.gesture === "extend") {
        cursorManager.extendRowSelectionToCursor(target, "take");
        return;
      }
      cursorManager.moveRowCursorTo(target, "take");
      if (intent.gesture === "toggle") {
        runtime.rowInteraction.toggleRowSelection(fromPath, intent.target);
      }
      return;
    }
    if (intent.type === "toggleActiveRowSelection") {
      const active = runtime.activeRowFor(fromPath);
      if (active)
        runtime.rowInteraction.toggleRowSelection(active.path, active.rowId);
      return;
    }
    if (intent.type === "clearRowSelection") {
      runtime.rowInteraction.clearRowSelection(fromPath);
      return;
    }
    const current = cursorManager.currentRowCursor();
    const target = resolveRowMovement(intent, fromPath, current, runtime);
    if (!target) return;
    if ("extend" in intent && intent.extend) {
      // Keyboard shift-extension is a row-cursor command: it moves the active
      // row and, when the interaction config allows it, extends independent
      // row selection from the old row cursor.
      cursorManager.extendRowSelectionToCursor(target, "take");
    } else {
      cursorManager.moveRowCursorTo(target, "take");
    }
    // Same rule as cell navigation: resolved navigation targets should be
    // brought into view, while direct pointer cursor placement remains
    // focus-only.
    runtime.controllerFor(target.path).revealRow(target.rowId);
  };

  return store;
}
