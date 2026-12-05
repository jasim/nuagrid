import type { Coord, GridPath, RowId } from "../types/identity";
import { coordsEqual, cursorEqual } from "../types/identity";
import type { CursorFocus } from "../types/action";
import type { CellCursor } from "../types/identity";
import {
  shiftMoveExtendsCellSelection,
  type CellSelectionState,
} from "../types/selection";
import type { GridInteractionConfig } from "../types/interaction";
import type {
  RowCursor,
  RowSelection,
  RowSelectionExtension,
} from "../types/row-selection";
import {
  isSelectableRow,
  makeRowSelection,
  normalizeRowSelection,
  rowCursorEqual,
  rowSelectionExtendedTo,
  shiftMoveExtendsRowSelection,
  startRowSelectionExtension,
  storedRowSelectionMode,
  toggledRowSelection,
} from "../types/row-selection";
import type { GridCoordinatorStore } from "./coordinator";
import type { GridControllerCursorPort } from "./controller";
import type { DisplayedRows } from "../types/level-row";
import { capabilitiesFor } from "../types/capabilities";
import {
  canHoldCellCursor,
  canHoldRowCursor,
} from "../types/level-row-traversal";
import { survivingRowNear } from "./cursor-continuation";

// The cursor manager is the only place that writes the denormalized focus
// mirrors:
//
//   coordinator.cellCursor <-> controller(path).liveCellFocus
//   coordinator.rowCursor  <-> controller(path).liveRowFocus
//
// The coordinator needs one global cursor so navigation can cross paths. Each
// controller also needs a path-local mirror so visible cells/rows can subscribe
// narrowly. Writing both halves here keeps the invariant simple: a controller's
// live focus is non-null exactly when the matching global cursor is in that
// path.
//
// The manager also separates cursor commands from selection commands. Cursor
// commands move the keyboard target; selection commands choose operation
// targets. A row-selector checkbox therefore calls `setRowSelection` without
// moving the row cursor or changing keyboard routing.
export interface CursorManager {
  readonly moveCellCursorTo: (target: CellCursor) => void;
  readonly extendCellSelectionTo: (target: CellCursor) => void;
  readonly setCellRange: (path: GridPath, anchor: Coord, head: Coord) => void;
  readonly clearCellRange: (path: GridPath) => void;
  readonly clearCellCursor: () => void;
  readonly currentCellCursor: () => CellCursor | null;

  readonly moveRowCursorTo: (target: RowCursor) => void;
  readonly extendRowSelectionToCursor: (target: RowCursor) => void;
  // Replaces the selection. It has no gesture behind it, so it also ends any
  // Shift gesture on `path`: the next one starts from its fallback anchor.
  readonly setRowSelection: (path: GridPath, selection: RowSelection) => void;
  readonly clearRowSelection: (path: GridPath) => void;
  readonly clearRowCursor: () => void;
  readonly currentRowCursor: () => RowCursor | null;
  // The level the cursor is on, which the grid treats as active: the cell
  // cursor's in a cell grid, the row cursor's in a row list.
  readonly currentCursorPath: () => GridPath | null;
  // Calls `listener` after the cell cursor or the row cursor moves, by any
  // route: a key, a press, a host command, or the grid moving it off a row
  // that left. Returns the unsubscribe function.
  readonly subscribe: (listener: () => void) => () => void;
}

// The runtime's own cursor commands say whether they take DOM focus (see
// `applyCellCursor`). The public `CursorManager` is a host acting for the
// user, so its wrapper always passes "take".
type FocusedCursorCommand =
  | "moveCellCursorTo"
  | "extendCellSelectionTo"
  | "setCellRange"
  | "moveRowCursorTo"
  | "extendRowSelectionToCursor";

export type CursorManagerInternal = Omit<
  CursorManager,
  FocusedCursorCommand
> & {
  readonly moveCellCursorTo: (target: CellCursor, focus: CursorFocus) => void;
  readonly extendCellSelectionTo: (
    target: CellCursor,
    focus: CursorFocus,
  ) => void;
  readonly setCellRange: (
    path: GridPath,
    anchor: Coord,
    head: Coord,
    focus: CursorFocus,
  ) => void;
  readonly moveRowCursorTo: (target: RowCursor, focus: CursorFocus) => void;
  readonly extendRowSelectionToCursor: (
    target: RowCursor,
    focus: CursorFocus,
  ) => void;
  // Selection writes that keep or set the Shift anchor, unlike
  // `setRowSelection`, which ends the Shift gesture. `extendRowSelectionTo`
  // and `toggleRowSelection` ignore a row that is not displayed and
  // row-selectable.
  //
  // Every Shift gesture (pointer, checkbox, keyboard) goes through
  // `extendRowSelectionTo`.
  readonly extendRowSelectionTo: (
    path: GridPath,
    headRowId: RowId,
    fallbackAnchorRowId: RowId,
  ) => void;
  // A tick, Cmd-click or Shift+Space: toggles `rowId` and anchors the next
  // Shift gesture on it.
  readonly toggleRowSelection: (path: GridPath, rowId: RowId) => void;
  // A click: writes `selection` and anchors the next Shift gesture on the row
  // the gesture acted on. A row that cannot anchor ends the Shift gesture.
  readonly setRowSelectionAnchoredAt: (
    path: GridPath,
    selection: RowSelection,
    anchorRowId: RowId,
  ) => void;
  // Drops rows that are no longer displayed or selectable, from the selection
  // and from the Shift gesture's kept rows. The Shift gesture continues; if
  // its anchor was dropped, the gesture ends.
  readonly pruneRowSelection: (path: GridPath) => void;
  // The level at `path` left the runtime: its Shift gesture ends with it, so
  // a level registered again under the same path starts without one.
  readonly releaseLevel: (path: GridPath) => void;
  // `apply*` moves the cursor for a command. With "take" it takes DOM focus
  // for the level the cursor lands in (the cell cursor: where the save the
  // write ran left it; the row cursor: the target's level), whether or not
  // it moved: a press on the cell that already holds the cursor still sends
  // the keyboard to the grid.
  // `relocate*` moves it without taking DOM focus: the grid moved it itself,
  // such as when a filter removes the cursor's row or a collapse unmounts its
  // level.
  // `landCellCursor` lands the cell cursor where the grid decided it goes for
  // a cause of its own, such as a removal's continuation (see there).
  landCellCursor: (target: CellCursor, focus: CursorFocus) => void;
  relocateCellCursor: (target: CellCursor | null) => void;
  applyRowCursor: (target: RowCursor | null, focus: CursorFocus) => void;
  relocateRowCursor: (target: RowCursor | null) => void;
};

export type CursorManagerDeps = {
  interaction: GridInteractionConfig;
  coordinator: GridCoordinatorStore;
  controllerCursorPortFor: (path: GridPath) => GridControllerCursorPort;
  // The controller at `path` if one exists, never creating one: for a level
  // that a save may have unregistered.
  existingControllerCursorPortFor: (
    path: GridPath,
  ) => GridControllerCursorPort | undefined;
  displayedRowsFor: (path: GridPath) => DisplayedRows;
  // Whether a level is registered: a save can unregister the level a move
  // was headed for.
  isRegistered: (path: GridPath) => boolean;
  // Saves what a cursor move from `previous` to `next` leaves: the open edits
  // and the draft it moves off. A move runs it before it writes the cursor
  // (`Move`); the grid's own landing, after the cell cursor's write.
  leaveCell?: (previous: CellCursor | null, next: CellCursor | null) => void;
  leaveRow?: (previous: RowCursor | null, next: RowCursor | null) => void;
  // Runs `run` behind the inputs queued so far (`Mailbox.behindQueued`).
  behindQueued?: <T>(run: () => T) => T;
};

export function createCursorManager(
  deps: CursorManagerDeps,
): CursorManagerInternal {
  // What the next Shift gesture in each level extends from. One per level, so
  // a tick in one level leaves another level's anchor alone. Only the entry
  // points below read or write it; it lives as long as its level is
  // registered (`releaseLevel`). See `RowSelectionExtension`.
  const rowSelectionExtensions = new Map<GridPath, RowSelectionExtension>();

  function assertCellGrid(command: string): boolean {
    if (deps.interaction.mode === "cell-grid") return true;
    throw new Error(
      `CursorManager.${command}: cell cursor commands require cell-grid interaction.`,
    );
  }

  function assertRowList(command: string): boolean {
    if (deps.interaction.mode === "row-list") return true;
    throw new Error(
      `CursorManager.${command}: row cursor commands require row-list interaction.`,
    );
  }

  // Moves the cursor and returns where it landed (`moveCellCursor`). The save
  // of the edit it leaves can take the target's row out of the display, or
  // its parent row and with it the target's whole level. Everything a cursor
  // command does after the move acts on the landing, never on `target`,
  // whose level may no longer be registered.
  function applyCellCursor(
    target: CellCursor | null,
    focus: CursorFocus,
  ): CellCursor | null {
    assertCellGrid("applyCellCursor");
    const landed = moveCellCursor(target);
    if (!target || !landed || focus === "keep") return landed;
    const ctrl = deps.controllerCursorPortFor(landed.path);
    // An editor open on the cursor's cell holds the keyboard; the grid root
    // must not take focus from it.
    const editing = ctrl.getState().editing?.coord;
    if (editing && coordsEqual(editing, landed)) return landed;
    ctrl.queueEffect({ type: "focusContainer" });
    return landed;
  }

  // The grid's own landing, in a pass over a change it is handling: the
  // target is already resolved against the state, so it is written at once,
  // and what it leaves is saved after (`leaveCell`).
  function relocateCellCursor(target: CellCursor | null): void {
    assertCellGrid("relocateCellCursor");
    assertCanHoldCellCursor(target);
    const prev = deps.coordinator.getState().cellCursor;
    if (cursorEqual(prev, target)) return;
    writeCellCursor(prev, target);
    deps.leaveCell?.(prev, target);
  }

  // A cursor move is two messages (the design's "Run to completion"). `Move`
  // saves what the move leaves (`leaveCell`). `ResolveMove` waits behind the
  // inputs those saves raised (`behindQueued`), so it resolves the target
  // against the state after the save (`resolveTarget`) and writes the cursor
  // there. Returns where the cursor is.
  function moveCellCursor(target: CellCursor | null): CellCursor | null {
    assertCanHoldCellCursor(target);
    const prev = deps.coordinator.getState().cellCursor;
    if (cursorEqual(prev, target)) return prev;
    const before = target ? deps.displayedRowsFor(target.path) : null;
    deps.leaveCell?.(prev, target);
    return behindQueued(() => {
      const landing = target
        ? resolveTarget(target, before!, canHoldCellCursor)
        : null;
      const current = deps.coordinator.getState().cellCursor;
      if (landing !== undefined && !cursorEqual(current, landing)) {
        writeCellCursor(current, landing);
      }
      return deps.coordinator.getState().cellCursor;
    });
  }

  // Where a move lands, against the state after the saves it set off: the
  // target, while it can hold the cursor; when a save took the target's row
  // away, the nearest row that survives from its place in `before`, as for a
  // row that leaves under the cursor; and nowhere (undefined: the cursor
  // stays where the saves left it) when a save took the target's level away,
  // or no row survives.
  function resolveTarget<
    T extends { readonly path: GridPath; readonly rowId: RowId },
  >(
    target: T,
    before: DisplayedRows,
    canHold: typeof canHoldCellCursor,
  ): T | undefined {
    if (!deps.isRegistered(target.path)) return undefined;
    const displayed = deps.displayedRowsFor(target.path);
    if (displayed === before) return target;
    if (canHold(displayed, target.rowId, capabilitiesFor)) return target;
    const originIndex = before.rowIndexById.get(target.rowId);
    if (originIndex === undefined) return undefined;
    const landing = survivingRowNear({
      previous: before.rows,
      originIndex,
      current: displayed.rows,
      canLand: (row) => canHold(displayed, row.id, capabilitiesFor),
    });
    return landing ? { ...target, rowId: landing.id } : undefined;
  }

  function behindQueued<T>(run: () => T): T {
    return deps.behindQueued ? deps.behindQueued(run) : run();
  }

  // The cell cursor only lands on a displayed row that can hold it (not a
  // footer). Searches skip other rows and a press on one is inert, so a
  // caller that names such a row is a bug.
  function assertCanHoldCellCursor(target: CellCursor | null): void {
    if (
      target &&
      !canHoldCellCursor(
        deps.displayedRowsFor(target.path),
        target.rowId,
        capabilitiesFor,
      )
    ) {
      throw new Error(
        `CursorManager: row ${target.rowId} at path "${target.path}" is not a displayed row that can hold the cell cursor.`,
      );
    }
  }

  // Writes the cell cursor and its path-local mirror.
  function writeCellCursor(
    prev: CellCursor | null,
    target: CellCursor | null,
  ): void {

    // When the cell cursor leaves a path, clear that path's live mirror before
    // installing the new cursor. This prevents two levels from rendering as
    // active during the same store tick.
    if (prev && (!target || prev.path !== target.path)) {
      deps.controllerCursorPortFor(prev.path).setLiveCellFocus(null);
    }

    deps.coordinator.setCellCursor(target);

    if (target) {
      deps
        .controllerCursorPortFor(target.path)
        .setLiveCellFocus({ rowId: target.rowId, colId: target.colId });
    }
  }

  function moveCellCursorTo(target: CellCursor, focus: CursorFocus): void {
    assertCellGrid("moveCellCursorTo");
    const prev = deps.coordinator.getState().cellCursor;
    const landed = applyCellCursor(target, focus);
    // Plain movement starts a new cell interaction, so any remembered range is
    // discarded, in the level the cursor leaves and the one it lands in.
    // `applyCellCursor` is lower-level and intentionally does not touch
    // ranges. The ranges are cleared after the write: the save it runs fills
    // a single-column range the edit was opened in. That save can also
    // unregister the level the cursor left, which then has no controller and
    // no range left to clear.
    if (prev) {
      deps.existingControllerCursorPortFor(prev.path)?.setCellSelection(null);
    }
    if (landed && (!prev || prev.path !== landed.path)) {
      deps.controllerCursorPortFor(landed.path).setCellSelection(null);
    }
  }

  // A landing on the cell that already holds the cursor is no move: the cell
  // range stays and only focus is applied. A landing anywhere else is a plain
  // move (`moveCellCursorTo`), so the range goes with it at once. Unlike a
  // press, which starts a new cell interaction even on the cursor's own cell,
  // the grid's landing has no gesture behind it.
  function landCellCursor(target: CellCursor, focus: CursorFocus): void {
    assertCellGrid("landCellCursor");
    if (cursorEqual(deps.coordinator.getState().cellCursor, target)) {
      applyCellCursor(target, focus);
      return;
    }
    moveCellCursorTo(target, focus);
  }

  function extendCellSelectionTo(
    target: CellCursor,
    focus: CursorFocus,
  ): void {
    assertCellGrid("extendCellSelectionTo");
    // A grid without selected cells stores no range, so a Shift move there is
    // a plain cursor move.
    if (!shiftMoveExtendsCellSelection(deps.interaction)) {
      moveCellCursorTo(target, focus);
      return;
    }
    const prev = deps.coordinator.getState().cellCursor;
    // A save the move set off can take the target's row, and the cursor,
    // away (`applyCellCursor`). A range then has nothing to end on.
    if (!cursorEqual(applyCellCursor(target, focus), target)) return;
    const ctrl = deps.controllerCursorPortFor(target.path);
    const cur = ctrl.getState().cellSelection;
    const head = { rowId: target.rowId, colId: target.colId };
    // Shift-extension keeps the old anchor when possible. Crossing paths starts
    // a new range at the target, because ranges are path-local.
    const anchor = anchorForCellExtension(prev, cur, target);
    if (
      cur &&
      cur.anchor.rowId === anchor.rowId &&
      cur.anchor.colId === anchor.colId &&
      cur.head.rowId === head.rowId &&
      cur.head.colId === head.colId
    ) {
      return;
    }
    ctrl.setCellSelection({ anchor, head });
  }

  function setCellRange(
    path: GridPath,
    anchor: Coord,
    head: Coord,
    focus: CursorFocus,
  ): void {
    assertCellGrid("setCellRange");
    if (!shiftMoveExtendsCellSelection(deps.interaction)) {
      throw new Error(
        'CursorManager.setCellRange: this grid has selectedCells "none", so it stores no cell range.',
      );
    }
    const target = { path, rowId: head.rowId, colId: head.colId };
    // As in `extendCellSelectionTo`: a save the move set off can take the
    // head's row, and the cursor, away.
    if (!cursorEqual(applyCellCursor(target, focus), target)) return;
    deps.controllerCursorPortFor(path).setCellSelection({ anchor, head });
  }

  function clearCellRange(path: GridPath): void {
    assertCellGrid("clearCellRange");
    deps.controllerCursorPortFor(path).setCellSelection(null);
  }

  // Moves the row cursor as `applyCellCursor` moves the cell cursor, and
  // returns where it landed.
  function applyRowCursor(
    target: RowCursor | null,
    focus: CursorFocus,
  ): RowCursor | null {
    assertRowList("applyRowCursor");
    const landed = moveRowCursor(target);
    if (!target || !landed || focus === "keep") return landed;
    deps
      .controllerCursorPortFor(landed.path)
      .queueEffect({ type: "focusContainer" });
    return landed;
  }

  function moveRowCursor(target: RowCursor | null): RowCursor | null {
    const prev = deps.coordinator.getState().rowCursor;
    if (rowCursorEqual(prev, target)) return prev;
    const before = target ? deps.displayedRowsFor(target.path) : null;
    deps.leaveRow?.(prev, target);
    return behindQueued(() => {
      const landing = target
        ? resolveTarget(target, before!, canHoldRowCursor)
        : null;
      const current = deps.coordinator.getState().rowCursor;
      if (landing !== undefined && !rowCursorEqual(current, landing)) {
        writeRowCursor(current, landing);
      }
      return deps.coordinator.getState().rowCursor;
    });
  }

  // The grid's own landing (`relocateCellCursor`). What the row cursor
  // leaves is saved before it is written.
  function relocateRowCursor(target: RowCursor | null): void {
    assertRowList("relocateRowCursor");
    const prev = deps.coordinator.getState().rowCursor;
    if (rowCursorEqual(prev, target)) return;
    deps.leaveRow?.(prev, target);
    writeRowCursor(prev, target);
  }

  // Writes the row cursor and its path-local mirror.
  function writeRowCursor(
    prev: RowCursor | null,
    target: RowCursor | null,
  ): void {

    // Same denormalization rule as cells: one global row cursor, plus a
    // path-local liveRowFocus only on the path that owns it.
    if (prev && (!target || prev.path !== target.path)) {
      deps.controllerCursorPortFor(prev.path).setLiveRowFocus(null);
    }

    deps.coordinator.setRowCursor(target);

    if (target) {
      deps.controllerCursorPortFor(target.path).setLiveRowFocus(target.rowId);
    }
  }

  // The row cursor only lands on displayed rows that can hold it
  // (`RowCapabilities.rowCursor`). Callers that search for a target skip
  // other rows; one that names such a row is a bug.
  function assertRowCursorTarget(command: string, target: RowCursor): void {
    if (
      canHoldRowCursor(
        deps.displayedRowsFor(target.path),
        target.rowId,
        capabilitiesFor,
      )
    ) {
      return;
    }
    throw new Error(
      `CursorManager.${command}: row ${target.rowId} is not a displayed row that can hold the row cursor.`,
    );
  }

  function moveRowCursorTo(target: RowCursor, focus: CursorFocus): void {
    assertRowList("moveRowCursorTo");
    assertRowCursorTarget("moveRowCursorTo", target);
    // Plain row movement does not write stored row selection. If selection
    // follows the active row, the path-bound level derives that on read. A
    // save the move set off can take the target's row away
    // (`applyRowCursor`); the anchor then stays.
    if (!rowCursorEqual(applyRowCursor(target, focus), target)) return;
    // It does move the anchor, the way a plain arrow does in a file list: the
    // next Shift gesture extends from where the cursor now is, and keeps the
    // rows that were selected before.
    anchorRowSelectionAt(target.path, target.rowId);
  }

  function extendRowSelectionToCursor(
    target: RowCursor,
    focus: CursorFocus,
  ): void {
    assertRowList("extendRowSelectionToCursor");
    const interaction = deps.interaction;
    if (interaction.mode !== "row-list") return;
    // The keyboard policy can say "Shift+arrows still just move", and a
    // derived selection cannot be extended. Then this is a plain cursor move,
    // which also moves the anchor.
    if (!shiftMoveExtendsRowSelection(interaction)) {
      moveRowCursorTo(target, focus);
      return;
    }
    assertRowCursorTarget("extendRowSelectionToCursor", target);
    const prev = deps.coordinator.getState().rowCursor;
    if (!rowCursorEqual(applyRowCursor(target, focus), target)) return;
    // The cursor is the head of a keyboard extension, never its anchor. Only
    // when the target level has no extension does the gesture anchor on the
    // row the cursor left, so Shift+Down from row 10 selects rows 10 and 11,
    // not just 11.
    const fallbackAnchorRowId =
      prev && prev.path === target.path ? prev.rowId : target.rowId;
    extendRowSelectionTo(target.path, target.rowId, fallbackAnchorRowId);
  }

  function extendRowSelectionTo(
    path: GridPath,
    headRowId: RowId,
    fallbackAnchorRowId: RowId,
  ): void {
    const mode = storedRowSelectionMode(deps.interaction.selectedRows);
    if (!mode) return;
    const displayed = deps.displayedRowsFor(path);
    if (!isSelectableRow(displayed, headRowId)) return;
    // `pruneRowSelection` keeps the stored extension valid, and
    // `releaseLevel` drops it with its level, so it needs no check here.
    const extension =
      rowSelectionExtensions.get(path) ??
      startRowSelectionExtension(
        fallbackAnchorRowId,
        null,
        mode,
        displayed,
      );
    if (!extension) return;
    rowSelectionExtensions.set(path, extension);
    writeRowSelection(
      path,
      rowSelectionExtendedTo(extension, headRowId, displayed, mode),
      headRowId,
    );
  }

  function anchorRowSelectionAt(path: GridPath, anchorRowId: RowId): void {
    const mode = storedRowSelectionMode(deps.interaction.selectedRows);
    if (!mode) return;
    const extension = startRowSelectionExtension(
      anchorRowId,
      deps.controllerCursorPortFor(path).getState().rowSelection,
      mode,
      deps.displayedRowsFor(path),
    );
    if (extension) rowSelectionExtensions.set(path, extension);
    else rowSelectionExtensions.delete(path);
  }

  function toggleRowSelection(path: GridPath, rowId: RowId): void {
    const mode = storedRowSelectionMode(deps.interaction.selectedRows);
    if (!mode) return;
    if (!isSelectableRow(deps.displayedRowsFor(path), rowId)) return;
    // The toggled row anchors the next Shift gesture, which keeps every other
    // row selected now. That is what lets ticks and Shift-ranges be combined:
    // tick 3, tick 7, Shift-tick 10 selects 3 and 7 to 10.
    setRowSelectionAnchoredAt(
      path,
      toggledRowSelection(
        deps.controllerCursorPortFor(path).getState().rowSelection,
        rowId,
        mode,
      ),
      rowId,
    );
  }

  function setRowSelectionAnchoredAt(
    path: GridPath,
    selection: RowSelection,
    anchorRowId: RowId,
  ): void {
    writeRowSelection(path, selection, anchorRowId);
    anchorRowSelectionAt(path, anchorRowId);
  }

  function setRowSelection(path: GridPath, selection: RowSelection): void {
    // Copy the caller's set, so changing it afterwards cannot change the
    // stored selection behind the grid's back.
    writeRowSelection(path, selection && new Set(selection), null);
    rowSelectionExtensions.delete(path);
  }

  function pruneRowSelection(path: GridPath): void {
    const ctrl = deps.controllerCursorPortFor(path);
    writeRowSelection(path, ctrl.getState().rowSelection, null);
    const mode = storedRowSelectionMode(deps.interaction.selectedRows);
    const extension = rowSelectionExtensions.get(path);
    if (!mode || !extension) return;
    // The rows the Shift gesture keeps must still be selected, or the next
    // Shift step would select rows the prune just dropped.
    const selection = ctrl.getState().rowSelection;
    const next = startRowSelectionExtension(
      extension.anchorRowId,
      makeRowSelection(
        [...extension.alreadySelectedRowIds].filter((rowId) =>
          selection?.has(rowId),
        ),
      ),
      mode,
      deps.displayedRowsFor(path),
    );
    // `next` keeps a subset of the old rows, so equal sizes mean nothing was
    // pruned and the stored extension stays as it is.
    if (
      next &&
      next.alreadySelectedRowIds.size === extension.alreadySelectedRowIds.size
    ) {
      return;
    }
    if (next) rowSelectionExtensions.set(path, next);
    else rowSelectionExtensions.delete(path);
  }

  // The one write to the stored selection, and to its lead. It never touches
  // the extension; each entry point above decides what happens to it.
  //
  // `actedOnRowId` is the row the gesture acted on, or null for a write with
  // no gesture behind it (a host write, a prune).
  function writeRowSelection(
    path: GridPath,
    selection: RowSelection,
    actedOnRowId: RowId | null,
  ): void {
    const mode = storedRowSelectionMode(deps.interaction.selectedRows);
    // Disabled or derived row selection has no stored value to mutate.
    if (!mode) return;
    // Normalize at the write boundary. Controller state should never contain
    // rows that are filtered out, missing after a data refresh, or not valid
    // operation targets for their row kind.
    const next = normalizeRowSelection(
      selection,
      deps.displayedRowsFor(path),
      mode,
    );
    const ctrl = deps.controllerCursorPortFor(path);
    if (ctrl.getState().rowSelection !== next) ctrl.setRowSelection(next);

    // The lead is the row a gesture last acted on, while it stays selected.
    // Cursor continuation after a delete starts from it. It is never
    // reconstructed from selection membership.
    if (actedOnRowId !== null && next?.has(actedOnRowId)) {
      deps.coordinator.setRowSelectionLead({ path, rowId: actedOnRowId });
      return;
    }
    const currentLead = deps.coordinator.getState().rowSelectionLead;
    if (currentLead?.path === path && !next?.has(currentLead.rowId)) {
      deps.coordinator.setRowSelectionLead(null);
    }
  }

  function clearRowSelection(path: GridPath): void {
    setRowSelection(path, null);
  }

  return {
    landCellCursor,
    relocateCellCursor,
    moveCellCursorTo,
    extendCellSelectionTo,
    setCellRange,
    clearCellRange,
    // Clearing the cursor is a cursor move: the level it leaves keeps no
    // range, as with `moveCellCursorTo`. The range is cleared after the
    // write, whose save can unregister that level.
    clearCellCursor: () => {
      const prev = deps.coordinator.getState().cellCursor;
      applyCellCursor(null, "keep");
      if (prev) {
        deps.existingControllerCursorPortFor(prev.path)?.setCellSelection(null);
      }
    },
    currentCellCursor: () => deps.coordinator.getState().cellCursor,
    applyRowCursor,
    relocateRowCursor,
    moveRowCursorTo,
    extendRowSelectionToCursor,
    extendRowSelectionTo,
    toggleRowSelection,
    setRowSelectionAnchoredAt,
    pruneRowSelection,
    releaseLevel: (path) => {
      rowSelectionExtensions.delete(path);
    },
    setRowSelection,
    clearRowSelection,
    clearRowCursor: () => applyRowCursor(null, "keep"),
    currentRowCursor: () => deps.coordinator.getState().rowCursor,
    // A cell grid holds only a cell cursor and a row list only a row cursor
    // (`assertCellGrid`, `assertRowList`).
    currentCursorPath: () => {
      const state = deps.coordinator.getState();
      return state.cellCursor?.path ?? state.rowCursor?.path ?? null;
    },
    subscribe: (listener) =>
      deps.coordinator.subscribe((state, previous) => {
        if (
          state.cellCursor !== previous.cellCursor ||
          state.rowCursor !== previous.rowCursor
        ) {
          listener();
        }
      }),
  };
}

function anchorForCellExtension(
  prev: CellCursor | null,
  cur: CellSelectionState | null,
  target: CellCursor,
): Coord {
  const sameLevel = !!prev && prev.path === target.path;
  if (sameLevel && cur) return cur.anchor;
  if (sameLevel && prev) return { rowId: prev.rowId, colId: prev.colId };
  return { rowId: target.rowId, colId: target.colId };
}
