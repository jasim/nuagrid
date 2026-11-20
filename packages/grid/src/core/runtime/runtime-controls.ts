// Command handles over a running grid: the cursor manager, which moves the
// cell and row cursors across paths, and the per-path controller, which owns
// selection, editing, and keyboard dispatch inside one level. Both are
// wrappers over runtime internals. Each command first checks that the runtime
// (and, for the controller, the level registration) is still live, so a
// handle kept past disposal or collapse fails loudly instead of acting on
// stale state.

import type { GridController } from "../interaction/controller";
import type { CursorManager } from "../interaction/cursor-manager";
import type { CellKeyboardPresentation } from "../interaction/key-handling";
import type { CommitTarget } from "../types/action";
import type { ControllerState } from "../types/controller-state";
import type { GridEffect } from "../types/effects";
import type { CellCursor, Coord, GridPath, RowId } from "../types/identity";
import type { GridPointerInput } from "../types/interaction";
import type { RowCursor, RowSelection } from "../types/row-selection";
import type {
  CellActivationTrigger,
  NonTypedCellEditGesture,
} from "../types/schema";
import { trackGridLevelSubscription } from "./grid-level-runtime";
import { runtimeInternalsFor, type GridRuntime } from "./runtime";

const cursorWrappers = new WeakMap<GridRuntime, CursorManager>();
const controllerWrappers = new WeakMap<
  GridRuntime,
  Map<
    GridPath,
    {
      readonly level: ReturnType<GridRuntime["level"]>;
      readonly controller: GridController;
    }
  >
>();

/**
 * Returns the cursor commands of a runtime: move or clear the cell cursor and
 * the row cursor, and set or clear cell ranges and row selections on any
 * registered path.
 *
 * Use it to drive the grid from outside its cells, for example to place the
 * cursor after a host-side load or to select rows from a toolbar. The
 * commands are the ones the grid's own keyboard and pointer handling use, so
 * a programmatic move updates focus, selection, and events exactly as a user
 * move would.
 *
 * Stability: part of the public API, covered by semver. Repeated calls with
 * the same runtime return the same object. Every command checks the runtime
 * first and throws after `runtime.dispose()`; a command that names a path
 * throws when that path is not registered. Commands that move the cell
 * cursor or change a cell range throw unless the runtime uses cell-grid
 * interaction; commands that move the row cursor throw unless it uses
 * row-list interaction.
 */
export function cursorManagerFor(runtime: GridRuntime): CursorManager {
  runtime.registeredLevels();
  const existing = cursorWrappers.get(runtime);
  if (existing) return existing;
  const raw = runtimeInternalsFor(runtime).cursorManager;
  const assertRuntime = () => {
    runtime.registeredLevels();
  };
  const assertPath = (path: GridPath) => {
    runtime.level(path);
  };
  const wrapper: CursorManager = Object.freeze({
    moveCellCursorTo(target: CellCursor) {
      assertPath(target.path);
      raw.moveCellCursorTo(target);
    },
    extendCellSelectionTo(target: CellCursor) {
      assertPath(target.path);
      raw.extendCellSelectionTo(target);
    },
    setCellRange(path: GridPath, anchor: Coord, head: Coord) {
      assertPath(path);
      raw.setCellRange(path, anchor, head);
    },
    clearCellRange(path: GridPath) {
      assertPath(path);
      raw.clearCellRange(path);
    },
    clearCellCursor() {
      assertRuntime();
      raw.clearCellCursor();
    },
    currentCellCursor() {
      assertRuntime();
      return raw.currentCellCursor();
    },
    moveRowCursorTo(target: RowCursor) {
      assertPath(target.path);
      raw.moveRowCursorTo(target);
    },
    extendRowSelectionToCursor(target: RowCursor) {
      assertPath(target.path);
      raw.extendRowSelectionToCursor(target);
    },
    setRowSelection(path: GridPath, selection: RowSelection) {
      assertPath(path);
      raw.setRowSelection(path, selection);
    },
    clearRowSelection(path: GridPath) {
      assertPath(path);
      raw.clearRowSelection(path);
    },
    clearRowCursor() {
      assertRuntime();
      raw.clearRowCursor();
    },
    currentRowCursor() {
      assertRuntime();
      return raw.currentRowCursor();
    },
  });
  cursorWrappers.set(runtime, wrapper);
  return wrapper;
}

/**
 * Returns the controller of one registered level: its interaction state
 * (live focus, cell and row selection, editing) and the commands that change
 * it — start, commit, or cancel an edit, activate a cell, dispatch a key or a
 * pointer event, and reveal a cell or row.
 *
 * Use it when a custom renderer or host control needs to act on one level,
 * for example to open an editor from a toolbar button or to forward key
 * events from an element outside the grid. The controller exposes two
 * read-only stores: the controller itself holds interaction state, and
 * `effects` holds DOM work (focus, scroll) waiting for a mounted level to
 * run it.
 *
 * Stability: part of the public API, covered by semver. The call throws when
 * `path` is not registered. Repeated calls return the same object while the
 * same level registration is live. Collapsing the parent row keeps the
 * registration. After the level unregisters (its parent row is removed or
 * leaves the loaded rows), every command throws and its subscriptions stop
 * notifying; if the path is registered again, a new call returns a controller
 * for the new registration.
 */
export function controllerFor(
  runtime: GridRuntime,
  path: GridPath,
): GridController {
  const level = runtime.level(path);
  let byPath = controllerWrappers.get(runtime);
  if (!byPath) {
    byPath = new Map();
    controllerWrappers.set(runtime, byPath);
  }
  const existing = byPath.get(path);
  if (existing?.level === level) return existing.controller;
  const internals = runtimeInternalsFor(runtime);
  const raw = internals.controllerFor(path);
  const assertLevel = () => {
    if (runtime.level(path) !== level) {
      throw new Error("Grid level is no longer registered.");
    }
  };
  const isCurrentLevel = () => runtime.registeredLevels().includes(level);

  function startEdit(coord: Coord, trigger: "type", initial: string): void;
  function startEdit(coord: Coord, trigger: NonTypedCellEditGesture): void;
  function startEdit(
    coord: Coord,
    trigger: "type" | NonTypedCellEditGesture,
    initial?: string,
  ): void {
    assertLevel();
    if (trigger === "type") raw.startEdit(coord, trigger, initial ?? "");
    else raw.startEdit(coord, trigger);
  }

  const wrapper: GridController = Object.freeze({
    getState() {
      assertLevel();
      return raw.getState();
    },
    getInitialState() {
      assertLevel();
      return raw.getInitialState();
    },
    subscribe(
      listener: (state: ControllerState, previous: ControllerState) => void,
    ) {
      assertLevel();
      return trackGridLevelSubscription(
        level,
        raw.subscribe(
          internals.observe((state, previous) => {
            if (isCurrentLevel()) listener(state, previous);
          }),
        ),
      );
    },
    startEdit,
    activateCell(coord: Coord, trigger: CellActivationTrigger) {
      assertLevel();
      raw.activateCell(coord, trigger);
    },
    handleCellPointer(
      coord: Coord,
      pointer: GridPointerInput,
      presentation: CellKeyboardPresentation,
    ) {
      assertLevel();
      return raw.handleCellPointer(coord, pointer, presentation);
    },
    handleRowPointer(rowId: RowId, pointer: GridPointerInput) {
      assertLevel();
      return raw.handleRowPointer(rowId, pointer);
    },
    cancelEdit() {
      assertLevel();
      raw.cancelEdit();
    },
    commitEdit(
      value: unknown,
      commit: CommitTarget,
      presentation: CellKeyboardPresentation,
    ) {
      assertLevel();
      raw.commitEdit(value, commit, presentation);
    },
    clearCellSelection() {
      assertLevel();
      raw.clearCellSelection();
    },
    clearRowSelection() {
      assertLevel();
      raw.clearRowSelection();
    },
    focus() {
      assertLevel();
      raw.focus();
    },
    handleKey(event: KeyboardEvent, presentation: CellKeyboardPresentation) {
      assertLevel();
      return raw.handleKey(event, presentation);
    },
    revealCell(coord: Coord) {
      assertLevel();
      raw.revealCell(coord);
    },
    revealRow(rowId: RowId) {
      assertLevel();
      raw.revealRow(rowId);
    },
    flushEffects() {
      assertLevel();
      raw.flushEffects();
    },
    effects: Object.freeze({
      getState() {
        assertLevel();
        return raw.effects.getState();
      },
      getInitialState() {
        assertLevel();
        return raw.effects.getInitialState();
      },
      subscribe(
        listener: (
          state: readonly GridEffect[],
          previous: readonly GridEffect[],
        ) => void,
      ) {
        assertLevel();
        return trackGridLevelSubscription(
          level,
          raw.effects.subscribe(
            internals.observe((state, previous) => {
              if (isCurrentLevel()) listener(state, previous);
            }),
          ),
        );
      },
    }),
  });
  byPath.set(path, { level, controller: wrapper });
  return wrapper;
}
