// Command handles over a running grid: the cursor manager, which moves the
// cell and row cursors across paths, and the per-path controller, which owns
// selection, editing, and keyboard dispatch inside one level. Both are
// wrappers over runtime internals. Each command first checks that the runtime
// (and, for the controller, the level registration) is still live, so a
// handle kept past disposal or collapse fails loudly instead of acting on
// stale state.

import type {
  EditorCallbacks,
  GridController,
} from "../interaction/controller";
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
 * move would, and takes DOM focus for the grid. `subscribe` observes the
 * cursors themselves, whichever route moved them.
 *
 * Stability: part of the public API, covered by semver. Repeated calls with
 * the same runtime return the same object. Every command checks the runtime
 * first and throws after `runtime.dispose()`; a command that names a path
 * throws when that path is not registered. Commands that move the cell
 * cursor or change a cell range throw unless the runtime uses cell-grid
 * interaction, and throw for a cursor row that is not displayed or cannot
 * hold the cell cursor (a footer); commands that move the row cursor throw unless it uses
 * row-list interaction, and throw for a row that is not displayed and
 * row-selectable.
 */
export function cursorManagerFor(runtime: GridRuntime): CursorManager {
  runtime.registeredLevels();
  const existing = cursorWrappers.get(runtime);
  if (existing) return existing;
  const internals = runtimeInternalsFor(runtime);
  const raw = internals.cursorManager;
  // Every command is one step of the runtime's queue (`internals.command`).
  const assertRuntime = () => {
    runtime.registeredLevels();
  };
  const assertPath = (path: GridPath) => {
    runtime.level(path);
  };
  const wrapper: CursorManager = Object.freeze({
    moveCellCursorTo(target: CellCursor) {
      assertPath(target.path);
      internals.command(() => raw.moveCellCursorTo(target, "take"), undefined);
    },
    extendCellSelectionTo(target: CellCursor) {
      assertPath(target.path);
      internals.command(() => raw.extendCellSelectionTo(target, "take"), undefined);
    },
    setCellRange(path: GridPath, anchor: Coord, head: Coord) {
      assertPath(path);
      internals.command(() => raw.setCellRange(path, anchor, head, "take"), undefined);
    },
    clearCellRange(path: GridPath) {
      assertPath(path);
      internals.command(() => raw.clearCellRange(path), undefined);
    },
    clearCellCursor() {
      assertRuntime();
      internals.command(() => raw.clearCellCursor(), undefined);
    },
    currentCellCursor() {
      assertRuntime();
      return raw.currentCellCursor();
    },
    moveRowCursorTo(target: RowCursor) {
      assertPath(target.path);
      internals.command(() => raw.moveRowCursorTo(target, "take"), undefined);
    },
    extendRowSelectionToCursor(target: RowCursor) {
      assertPath(target.path);
      internals.command(() => raw.extendRowSelectionToCursor(target, "take"), undefined);
    },
    setRowSelection(path: GridPath, selection: RowSelection) {
      assertPath(path);
      internals.command(() => raw.setRowSelection(path, selection), undefined);
    },
    clearRowSelection(path: GridPath) {
      assertPath(path);
      internals.command(() => raw.clearRowSelection(path), undefined);
    },
    clearRowCursor() {
      assertRuntime();
      internals.command(() => raw.clearRowCursor(), undefined);
    },
    currentRowCursor() {
      assertRuntime();
      return raw.currentRowCursor();
    },
    currentCursorPath() {
      assertRuntime();
      return raw.currentCursorPath();
    },
    subscribe(listener: () => void) {
      assertRuntime();
      return internals.observe(raw.subscribe, listener);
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
 * leaves the loaded rows), or the runtime is disposed or faults, every
 * command and state read throws (the runtime's own "disposed" or "faulted"
 * refusal when that is the cause) and its subscriptions stop notifying; if
 * the path is registered again, a new call returns a controller for the new
 * registration. Two exceptions serve a renderer whose elements outlive the
 * level by a moment. The input ports
 * (`handleKey`, `handleCellPointer`, `handleRowPointer`,
 * `handleRowSelectorPointer`, `handleRowSelectorKey`) return false, handling
 * nothing: one DOM event can reach several handlers, and an earlier one can
 * end the level (a press that saves an edit whose value filters out the
 * level's parent row) before a later one, still mounted, reports the same
 * event. And on a controller already held, `effects.getState()` and
 * `flushEffects()` keep working, so a renderer that is still tearing down
 * can run and empty the DOM work it was handed.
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
  // Every command that can write or move the cursor is one step of the
  // runtime's queue (`internals.command`). An input port made while the
  // runtime is busy (an event dispatched from a step or a host listener)
  // waits its turn and answers true: the grid takes the event.
  // Whether this controller's level registration is still the live one. Read
  // at each call, so an input port sees a level that an earlier handler of
  // the same event ended (see Stability above).
  const registered = () => internals.isLevelLive(level);
  // `runtime.level` throws the runtime's own refusal when it is disposed or
  // faulted; otherwise the registration itself has ended.
  const assertLevel = () => {
    if (registered()) return;
    runtime.level(path);
    throw new Error("Grid level is no longer registered.");
  };

  function startEdit(coord: Coord, trigger: "type", initial: string): void;
  function startEdit(coord: Coord, trigger: NonTypedCellEditGesture): void;
  function startEdit(
    coord: Coord,
    trigger: "type" | NonTypedCellEditGesture,
    initial?: string,
  ): void {
    assertLevel();
    internals.command(() => {
      if (trigger === "type") raw.startEdit(coord, trigger, initial ?? "");
      else raw.startEdit(coord, trigger);
    }, undefined);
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
      // The level registration ends this subscription when it unregisters
      // (trackGridLevelSubscription).
      return trackGridLevelSubscription(
        level,
        internals.observe(raw.subscribe, listener),
      );
    },
    startEdit,
    activateCell(coord: Coord, trigger: CellActivationTrigger) {
      assertLevel();
      internals.command(() => raw.activateCell(coord, trigger), undefined);
    },
    handleCellPointer(
      coord: Coord,
      pointer: GridPointerInput,
      presentation: CellKeyboardPresentation,
    ) {
      if (!registered()) return false;
      return internals.command(
        () => raw.handleCellPointer(coord, pointer, presentation),
        true,
      );
    },
    handleRowPointer(rowId: RowId, pointer: GridPointerInput) {
      if (!registered()) return false;
      return internals.command(() => raw.handleRowPointer(rowId, pointer), true);
    },
    handleRowSelectorPointer(
      rowId: RowId,
      modifiers: Pick<GridPointerInput, "ctrlKey" | "metaKey" | "shiftKey">,
    ) {
      if (!registered()) return false;
      return internals.command(
        () => raw.handleRowSelectorPointer(rowId, modifiers),
        true,
      );
    },
    handleRowSelectorKey(rowId: RowId, event: KeyboardEvent) {
      if (!registered()) return false;
      return internals.command(() => raw.handleRowSelectorKey(rowId, event), true);
    },
    editorCallbacks(editId: number, presentation: CellKeyboardPresentation) {
      assertLevel();
      const callbacks = raw.editorCallbacks(editId, presentation);
      const stepped: EditorCallbacks = {
        ...callbacks,
        commit: (value, commit) =>
          internals.command(() => callbacks.commit(value, commit), undefined),
        cancel: () => internals.command(callbacks.cancel, undefined),
      };
      return stepped;
    },
    cancelEdit() {
      assertLevel();
      internals.command(raw.cancelEdit, undefined);
    },
    setEditValue(value: unknown) {
      assertLevel();
      raw.setEditValue(value);
    },
    clearEditValue() {
      assertLevel();
      raw.clearEditValue();
    },
    commitEdit(
      value: unknown,
      commit: CommitTarget,
      presentation: CellKeyboardPresentation,
    ) {
      assertLevel();
      internals.command(() => raw.commitEdit(value, commit, presentation), undefined);
    },
    clearCellSelection() {
      assertLevel();
      internals.command(raw.clearCellSelection, undefined);
    },
    clearRowSelection() {
      assertLevel();
      internals.command(raw.clearRowSelection, undefined);
    },
    focus() {
      assertLevel();
      raw.focus();
    },
    handleKey(
      event: KeyboardEvent,
      presentation: CellKeyboardPresentation,
      pageSize?: number,
    ) {
      if (!registered()) return false;
      return internals.command(
        () => raw.handleKey(event, presentation, pageSize),
        true,
      );
    },
    revealCell(coord: Coord) {
      assertLevel();
      raw.revealCell(coord);
    },
    revealRow(rowId: RowId) {
      assertLevel();
      raw.revealRow(rowId);
    },
    // The effects channel acts on the held registration's queue without the
    // level check (see Stability above).
    flushEffects() {
      raw.flushEffects();
    },
    effects: Object.freeze({
      getState() {
        return raw.effects.getState();
      },
      getInitialState() {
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
          internals.observe(raw.effects.subscribe, listener),
        );
      },
    }),
  });
  byPath.set(path, { level, controller: wrapper });
  return wrapper;
}
