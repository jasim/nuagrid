// The transient channel — one store per `GridPath`.
//
// Holds five orthogonal pieces of per-path state:
//
//   - `liveCellFocus` — the per-path mirror of the global cell cursor. Non-null
//     iff this path is the path the cell cursor is in. Cells subscribe to this
//     for the focus indicator. Owned and written exclusively by the cursor
//     manager (via `setLiveCellFocus`); no reducer, movement code, or click
//     handler writes it directly.
//
//   - `cellSelection` — the per-path remembered cell range (`anchor` + `head`).
//     Updated only by genuinely range-changing operations: shift+arrow,
//     click+drag, explicit range API. Non-extending user movement clears
//     it through the cursor manager; the low-level cursor synchronisation
//     primitive does not rewrite it.
//
//   - `editing` — per-cell editor lifecycle, untouched by this design.
//
//   - `liveRowFocus` — the path-local mirror of the global row cursor. It is
//     meaningful only in row-list mode; cell-grid mode derives any active row
//     from the active cell instead.
//
//   - `rowSelection` — stored independent row operation targets. It is ignored
//     when selected rows are configured to follow the active row.
//
// State outlives DOM presence: collapsing and re-expanding a level
// preserves its focus mirrors and selections (the controller is lazily
// created by the runtime and cached for its lifetime, not tied to
// mount/unmount).
//
// A sibling `effects` store carries pure reducer outputs out to
// EffectRunner for DOM work — see `types/effects.ts`. Cursor moves use it for
// focus, and navigation explicitly requests reveal effects after it resolves a
// target.
//
// Selection changes never invalidate displayed rows. The displayed-rows store
// is the only source of body render input; it invalidates only on source,
// phantom, or future view-state changes. This is critical: focus and
// selection changes must not trigger displayed-row derivation.
//
// For the four-channel invariant this wires into, see `index.ts`.

import { createStore, type StoreApi } from "zustand/vanilla";
import {
  keyEventToCellIntent,
  keyEventToRowIntent,
  keyEventToRowSelectorIntent,
  pointerEventToCellIntent,
  pointerEventToRowIntent,
  rowSelectionGestureFromModifiers,
  type CellKeyboardPresentation,
} from "./key-handling";
import type {
  CellActivationTrigger,
  CellEditorProps,
  ColumnSchema,
  NonTypedCellEditGesture,
  RowHeaderColumn,
} from "../types/schema";
import {
  hasRowSelector,
  presentedRowHeaderColumn,
} from "../types/presentation";
import type { ControllerState } from "../types/controller-state";
import type { DisplayedRows, LevelRow } from "../types/level-row";
import { isEmptyCellValue } from "../types/level-row";
import type { Coord, GridPath, RowId } from "../types/identity";
import type {
  CommitTarget,
  CellNavigationIntent,
  CellRowSelectionIntent,
  GridAction,
  RowNavigationIntent,
} from "../types/action";
import type { GridEffect } from "../types/effects";
import type { CellSelectionState } from "../types/selection";
import type {
  GridPointerInput,
  GridInteractionConfig,
  RowActivationTrigger,
} from "../types/interaction";
import type { RowSelection } from "../types/row-selection";
import { isSelectableRow } from "../types/row-selection";
import { reduceController } from "./reducer";
import { displayedRowById } from "../types/level-row";
import { capabilitiesFor } from "../types/capabilities";
import { canHoldRowCursor } from "../types/level-row-traversal";

/**
 * A read-only external store: the current value, the initial value, and
 * change notifications. Zustand's `useStore` accepts it as is; with React's
 * `useSyncExternalStore`, pass `subscribe` and `getState`.
 */
export interface GridReadonlyStore<T> {
  readonly getState: () => T;
  readonly getInitialState: () => T;
  /** Calls `listener` after each change. Returns the unsubscribe function. */
  readonly subscribe: (listener: (state: T, previous: T) => void) => () => void;
}

/**
 * The interaction controller of one registered grid level: its cell and row
 * selection, live focus, and editor, plus the commands that change them.
 * Obtain it with `controllerFor(runtime, path)`.
 */
export interface GridController extends GridReadonlyStore<ControllerState> {
  readonly startEdit: {
    (coord: Coord, trigger: "type", initial: string): void;
    (coord: Coord, trigger: NonTypedCellEditGesture): void;
  };
  readonly activateCell: (coord: Coord, trigger: CellActivationTrigger) => void;
  // Pointer input on a cell of a cell grid, as the grid's own cells send it.
  // Only the primary button counts. A "press" places the cursor (Shift
  // extends the cell range), or on the level's row-header cell selects rows;
  // a press on a row that cannot hold the cursor, such as a footer, focuses
  // the level and changes nothing else. "click" and "doubleClick" activate or
  // edit the cell. Returns true if the input was consumed (the caller should
  // preventDefault).
  readonly handleCellPointer: (
    coord: Coord,
    pointer: GridPointerInput,
    presentation: CellKeyboardPresentation,
  ) => boolean;
  // Pointer input on a row itself. Only the primary button counts. In a row
  // list a "press" moves the row cursor there: Shift extends an independent
  // row selection, Ctrl or Cmd toggles the row. In a cell grid the cells take
  // the presses, so a press on the row returns false. "click" and
  // "doubleClick" run row activation. Returns true if the input was consumed.
  readonly handleRowPointer: (
    rowId: RowId,
    pointer: GridPointerInput,
  ) => boolean;
  // A click on a row's selector control: the control a cell grid draws on
  // each row of a level with `rowHeaderColumn: "empty-selectable-cell"`. It
  // clears the cell cursor and cell ranges and selects the row: Shift extends
  // the selection, Ctrl or Cmd toggles the row. Returns false on a level
  // without a selector or a row that cannot be selected.
  readonly handleRowSelectorPointer: (
    rowId: RowId,
    modifiers: Pick<GridPointerInput, "ctrlKey" | "metaKey" | "shiftKey">,
  ) => boolean;
  // A key on a row's selector control: Shift+Space toggles the row and
  // Escape clears row selection across the grid. Space with other modifiers,
  // or none, does nothing and is consumed too: a browser turns Space on a
  // button into a click, which would select the row through
  // `handleRowSelectorPointer`. Other keys, and every key on a level without
  // a selector, return false. Returns true if the key was consumed.
  readonly handleRowSelectorKey: (rowId: RowId, e: KeyboardEvent) => boolean;
  readonly cancelEdit: () => void;
  // Records the value the open editor would commit now. Editors report it
  // when they mount and on every change, so the grid can commit the edit
  // when it closes the editor on its own.
  readonly setEditValue: (value: unknown) => void;
  // Withdraws the reported value: the editor holds nothing to commit now.
  readonly clearEditValue: () => void;
  // Closes the editor, writes the cell, and (when `commit !== "stay"`) moves
  // focus in the promised direction, in `presentation`'s column order.
  readonly commitEdit: (
    value: unknown,
    commit: CommitTarget,
    presentation: CellKeyboardPresentation,
  ) => void;
  // The callbacks to hand the editor of edit `editId` (`EditingState.id`).
  // They act on that edit only: once it has closed or another edit has
  // replaced it, they do nothing, so a late blur from an editor that is
  // unmounting cannot commit into the next edit.
  readonly editorCallbacks: (
    editId: number,
    presentation: CellKeyboardPresentation,
  ) => EditorCallbacks;
  readonly clearCellSelection: () => void;
  readonly clearRowSelection: () => void;
  // Return browser focus to this grid without changing its cursor, selection,
  // editing state, or viewport.
  readonly focus: () => void;
  // host I/O — stable; bound once to DOM by Grid.tsx. Returns true if the
  // event was consumed (caller should preventDefault), false otherwise.
  readonly handleKey: (
    e: KeyboardEvent,
    presentation: CellKeyboardPresentation,
    // Rows PageUp and PageDown move; omitted, a fixed 10.
    pageSize?: number,
  ) => boolean;
  // Explicit viewport reveal. This is deliberately not part of cursor
  // placement: pointer clicks should be able to move focus without moving
  // visible content, while keyboard-style navigation can reveal its resolved
  // destination after choosing a target.
  readonly revealCell: (coord: Coord) => void;
  readonly revealRow: (rowId: RowId) => void;
  readonly flushEffects: () => void;
  // Sibling channel for queued effects. EffectRunner subscribes to this and
  // calls flushEffects() after running them.
  readonly effects: GridReadonlyStore<readonly GridEffect[]>;
}

export interface GridControllerCursorPort {
  getState: StoreApi<ControllerState>["getState"];
  setLiveCellFocus: (focus: Coord | null) => void;
  setCellSelection: (selection: CellSelectionState | null) => void;
  setLiveRowFocus: (rowId: RowId | null) => void;
  setRowSelection: (selection: RowSelection) => void;
  queueEffect: (effect: GridEffect) => void;
}

type GridControllerVerbs = Omit<
  GridController,
  keyof GridReadonlyStore<ControllerState>
>;

type MutableGridControllerVerbs = {
  -readonly [Key in keyof GridControllerVerbs]: GridControllerVerbs[Key];
};

export type GridControllerStore = StoreApi<ControllerState> &
  MutableGridControllerVerbs &
  GridControllerCursorPort & {
    dispatch: (action: GridAction) => void;
    // Closes the open edit on the grid's own initiative: commits the value
    // the editor last reported, in place, or cancels the edit when the
    // editor never reported one.
    commitPendingEdit: () => void;
  };

export type EditorCallbacks = Pick<
  CellEditorProps,
  "commit" | "cancel" | "setValue" | "clearValue"
>;

export type CreateControllerArgs = {
  path: GridPath;
  interaction: GridInteractionConfig;
  // These values are intentionally read when an input is handled. A controller
  // can outlive row refreshes and source-state changes, so a captured snapshot
  // could make the next Enter key act on a row or write capability that is no
  // longer current.
  getDisplayed: () => DisplayedRows;
  getSchema: () => readonly ColumnSchema[];
  /**
   * Whether the user can edit this cell now (the runtime's rule: writable
   * source, a row with somewhere to write, a column with an editor). Keyboard,
   * pointer and direct `startEdit` all ask it, so they choose the same action.
   */
  isCellEditable: (row: LevelRow, column: ColumnSchema) => boolean;
  // The level's declared row header. Pointer input reads it to tell a
  // row-header press from a cell press, and selector input to know whether
  // the rows have a selector. Omitted: the level has no row header.
  getRowHeaderColumn?: () => RowHeaderColumn;
  // `presentation` names the column order movement resolves against.
  onNavigateCell?: (
    intent: CellNavigationIntent,
    presentation: CellKeyboardPresentation,
  ) => void;
  onSelectRows?: (intent: CellRowSelectionIntent) => void;
  onNavigateRow?: (intent: RowNavigationIntent) => void;
  clearCellRange?: (path: GridPath) => void;
  clearRowSelection?: (path: GridPath) => void;
  // Cell value writer — invoked from commitEdit and the clearCell intent. The
  // runtime wires this to `writeCell`, where it calls the path source's write
  // capability and emits `mutationCommitted`. `editedCellUnchanged`: the
  // write commits an edit whose value equals its `EditingState.startValue`.
  writeValue?: (
    coord: Coord,
    newValue: unknown,
    editedCellUnchanged: boolean,
  ) => void;
  activateCell?: (coord: Coord, trigger: CellActivationTrigger) => void;
  activateRow?: (
    rowId: RowId,
    trigger: RowActivationTrigger,
    coord?: Coord,
  ) => boolean;
};

const INITIAL: ControllerState = {
  liveCellFocus: null,
  cellSelection: null,
  editing: null,
  liveRowFocus: null,
  rowSelection: null,
};

const EMPTY_EFFECTS: GridEffect[] = [];

export function createGridController(
  args: CreateControllerArgs,
): GridControllerStore {
  const store = createStore<ControllerState>(
    () => INITIAL,
  ) as GridControllerStore;
  const effects = createStore<GridEffect[]>(() => EMPTY_EFFECTS);
  store.effects = effects;

  function ctx() {
    return {
      displayed: args.getDisplayed(),
      schema: args.getSchema(),
      isCellEditable: args.isCellEditable,
    };
  }

  function pushEffects(toAppend: GridEffect[]): void {
    if (toAppend.length === 0) return;
    const cur = effects.getState();
    effects.setState(cur.length === 0 ? toAppend : [...cur, ...toAppend], true);
  }

  function dispatch(action: GridAction): void {
    const outcome = reduceController(store.getState(), action, ctx);
    if (!outcome) return;
    store.setState(outcome.state, true);
    pushEffects(outcome.effects);
  }

  store.dispatch = dispatch;

  // Cursor-manager-owned writers. Path-local idempotence is the only
  // short-circuit here; cross-path clearing and global cursor writes are
  // handled in the cursor manager.
  store.setLiveCellFocus = (focus) => {
    const cur = store.getState();
    const same =
      (cur.liveCellFocus === null && focus === null) ||
      (!!cur.liveCellFocus &&
        !!focus &&
        cur.liveCellFocus.rowId === focus.rowId &&
        cur.liveCellFocus.colId === focus.colId);
    if (same) return;
    store.setState({ ...cur, liveCellFocus: focus }, true);
  };

  store.setCellSelection = (selection) => {
    const cur = store.getState();
    if (cur.cellSelection === selection) return;
    store.setState({ ...cur, cellSelection: selection }, true);
  };

  store.setLiveRowFocus = (rowId) => {
    const cur = store.getState();
    if (cur.liveRowFocus === rowId) return;
    store.setState({ ...cur, liveRowFocus: rowId }, true);
  };

  store.setRowSelection = (selection) => {
    const cur = store.getState();
    if (cur.rowSelection === selection) return;
    store.setState({ ...cur, rowSelection: selection }, true);
  };

  store.queueEffect = (effect) => {
    pushEffects([effect]);
  };

  // Every edit gets a new id (see `EditingState.id`).
  let nextEditId = 0;
  store.startEdit = (coord, trigger, initial?: string) => {
    if (args.interaction.mode !== "cell-grid") return;
    if (trigger === "type") {
      if (initial === undefined) return;
      dispatch({
        type: "START_EDIT",
        id: nextEditId++,
        coord,
        trigger,
        initial,
      });
      return;
    }
    dispatch({ type: "START_EDIT", id: nextEditId++, coord, trigger });
  };
  store.activateCell = (coord, trigger) => {
    args.activateCell?.(coord, trigger);
  };
  store.handleCellPointer = (coord, pointer, presentation) => {
    if (pointer.button !== 0) return false;
    if (args.interaction.mode !== "cell-grid") return false;
    const row = displayedRowById(args.getDisplayed(), coord.rowId);
    const column = args.getSchema().find((c) => c.id === coord.colId);
    if (!row || !column) return false;
    const rowHeader = presentedRowHeaderColumn(
      args.interaction.mode,
      args.getRowHeaderColumn?.() ?? "none",
      presentation,
    );
    const onRowHeader =
      typeof rowHeader === "object" && rowHeader.column === column.id;
    // Every cell press this pointer sends, the mousedown's and the one a
    // click sends again, extends the range when Shift is held
    // (`shiftMoveExtendsCellSelection`), whatever the column's activation.
    const press = (focus: "take" | "keep"): CellNavigationIntent => ({
      type: "cellPressed",
      target: coord,
      extend: pointer.shiftKey,
      focus,
    });
    if (pointer.gesture === "press") {
      if (onRowHeader) {
        if (!args.onSelectRows) return false;
        args.onSelectRows({
          type: "rowPressed",
          target: coord.rowId,
          origin: { kind: "cell", target: coord },
          gesture: rowSelectionGestureFromModifiers(pointer),
        });
        return true;
      }
      if (!args.onNavigateCell) return false;
      args.onNavigateCell(press("take"), presentation);
      return true;
    }
    // A row-header cell selects rows. Its press did that; a click on it
    // activates and edits nothing.
    if (onRowHeader) return false;
    const intent = pointerEventToCellIntent({
      column,
      row,
      editable: args.isCellEditable(row, column),
      gesture: pointer.gesture,
    });
    // The press is sent again so the cursor is in place even when no
    // mousedown placed it (a keyboard or assistive-technology click, a host
    // call). It keeps focus: the mousedown already took it, and an activation
    // may focus something of its own.
    if (intent) {
      args.onNavigateCell?.(press("keep"), presentation);
      return applyCellIntent(intent, presentation);
    }
    const rowIntent = pointerEventToRowIntent({
      config: args.interaction,
      rowId: coord.rowId,
      gesture: pointer.gesture,
      modifiers: pointer,
    });
    if (!rowIntent || rowIntent.type !== "activateRow" || !args.activateRow) {
      return false;
    }
    args.onNavigateCell?.(press("keep"), presentation);
    return args.activateRow(rowIntent.rowId, rowIntent.trigger, coord);
  };
  store.handleRowPointer = (rowId, pointer) => {
    if (pointer.button !== 0) return false;
    if (pointer.gesture === "press") {
      // A press on the row of a row list. Only a row the row cursor can land
      // on can be pressed; the selection part of the press leaves a row that
      // is not row selectable (a group row) alone.
      if (args.interaction.mode !== "row-list") return false;
      if (!canHoldRowCursor(args.getDisplayed(), rowId, capabilitiesFor)) {
        return false;
      }
      if (!args.onNavigateRow) return false;
      args.onNavigateRow({
        type: "rowPressed",
        target: rowId,
        gesture: rowSelectionGestureFromModifiers(pointer),
      });
      return true;
    }
    const intent = pointerEventToRowIntent({
      config: args.interaction,
      rowId,
      gesture: pointer.gesture,
      modifiers: pointer,
    });
    return intent ? applyRowIntent(intent) : false;
  };
  // Selector input has no cell coordinate. Only a row-selectable row's
  // selector selects it.
  function rowsHaveSelector(): boolean {
    return hasRowSelector(
      args.interaction.mode,
      args.getRowHeaderColumn?.() ?? "none",
    );
  }
  function selectFromRowSelector(intent: CellRowSelectionIntent): boolean {
    if (!rowsHaveSelector()) return false;
    if (
      intent.type === "rowPressed" &&
      !isSelectableRow(args.getDisplayed(), intent.target)
    ) {
      return false;
    }
    if (!args.onSelectRows) return false;
    args.onSelectRows(intent);
    return true;
  }
  store.handleRowSelectorPointer = (rowId, modifiers) =>
    selectFromRowSelector({
      type: "rowPressed",
      target: rowId,
      origin: { kind: "row-control" },
      gesture: rowSelectionGestureFromModifiers(modifiers),
    });
  store.handleRowSelectorKey = (rowId, e) => {
    const intent = keyEventToRowSelectorIntent(e, rowId);
    if (intent === "consume") return rowsHaveSelector();
    return intent ? selectFromRowSelector(intent) : false;
  };
  store.cancelEdit = () => dispatch({ type: "CANCEL_EDIT" });
  store.setEditValue = (value) => dispatch({ type: "SET_EDIT_VALUE", value });
  store.clearEditValue = () => dispatch({ type: "CLEAR_EDIT_VALUE" });
  store.clearCellSelection = () => {
    args.clearCellRange?.(args.path);
  };
  store.clearRowSelection = () => args.clearRowSelection?.(args.path);
  store.focus = () => {
    store.queueEffect({ type: "focusContainer" });
  };
  store.revealCell = (coord) => {
    store.queueEffect({ type: "scrollFocusIntoView", coord });
  };
  store.revealRow = (rowId) => {
    store.queueEffect({ type: "scrollRowIntoView", rowId });
  };

  function applyCellIntent(
    intent: CellNavigationIntent | { readonly type: "clearRowSelection" },
    presentation: CellKeyboardPresentation,
  ): boolean {
    const focus = store.getState().liveCellFocus;
    switch (intent.type) {
      case "clearCellSelection": {
        // Controllers created by GridRuntime have a navigation callback. The
        // callback keeps keyboard clearing on the same coordinator path as
        // pointer selection. A standalone controller with a cursor port can
        // still clear its own path when no coordinator is attached.
        if (args.onNavigateCell) {
          args.onNavigateCell(intent, presentation);
        } else {
          store.clearCellSelection();
        }
        return true;
      }
      case "clearRowSelection":
        args.onSelectRows?.(intent);
        return !!args.onSelectRows;
      case "focusFirstCell": {
        args.onNavigateCell?.(intent, presentation);
        return !!args.onNavigateCell;
      }
      case "toggleActiveRowSelection":
      case "toggleRowExpansion": {
        args.onNavigateCell?.(intent, presentation);
        return !!args.onNavigateCell;
      }
      case "clearCell":
        if (!args.writeValue) return false;
        args.writeValue(intent.coord, null, false);
        return true;
      case "activateCell":
        args.activateCell?.(intent.coord, intent.trigger);
        return !!args.activateCell;
      case "activateRow":
        if (!args.activateRow) return false;
        return args.activateRow(intent.rowId, intent.trigger, intent.coord);
      case "closeEditAndMove":
        closeEditWithPendingValue(intent.target);
        args.onNavigateCell?.(
          { type: "commitMove", target: intent.target },
          presentation,
        );
        // Consumed even without a navigator: Tab never leaves a cell grid.
        return true;
      case "startEdit":
        if (intent.trigger === "type") {
          store.startEdit(intent.coord, intent.trigger, intent.initial);
        } else {
          store.startEdit(intent.coord, intent.trigger);
        }
        return true;
      case "moveColumn":
      case "moveRow":
      case "moveRowDelta":
      case "moveGridEdge":
      case "commitMove":
      case "cellPressed":
        args.onNavigateCell?.(intent, presentation);
        return !!args.onNavigateCell;
    }
    return false;
  }

  function applyRowIntent(intent: RowNavigationIntent): boolean {
    switch (intent.type) {
      case "clearRowSelection": {
        // Row-list Escape is path-scoped, but the coordinator remains the
        // runtime authority for resolving that scope. The fallback preserves
        // the path-local controller contract outside a GridRuntime.
        if (args.onNavigateRow) {
          args.onNavigateRow(intent);
        } else {
          store.clearRowSelection();
        }
        return true;
      }
      case "focusFirstRow":
      case "rowPressed":
      case "moveActiveRow":
      case "moveActiveRowDelta":
      case "moveActiveRowEdge":
      case "toggleActiveRowSelection":
      case "expandActiveRow":
      case "collapseActiveRow":
      case "toggleActiveRowExpansion":
        args.onNavigateRow?.(intent);
        return !!args.onNavigateRow;
      case "activateRow":
        if (!args.activateRow) return false;
        return args.activateRow(intent.rowId, intent.trigger);
    }
    return false;
  }

  // Closes the editor, then writes. The write notifies the level, and
  // anything that reacts to that notification sees the edit already closed
  // rather than an edit whose value is mid-write. A write that throws leaves
  // the edit closed. Every commit route ends here: the editor's Enter, Tab
  // and blur, and the grid's own closes.
  function closeEditAndWrite(value: unknown, commit: CommitTarget): void {
    const editing = store.getState().editing;
    if (!editing) return;
    dispatch({ type: "COMMIT_EDIT", value, commit });
    args.writeValue?.(
      editing.coord,
      value,
      sameCellValue(value, editing.startValue),
    );
  }

  store.commitEdit = (value, commit, presentation) => {
    if (!store.getState().editing) return;
    closeEditAndWrite(value, commit);
    // Directional follow-up: the editor promised a focus move (Enter's "down").
    if (commit !== "stay") {
      applyCellIntent({ type: "commitMove", target: commit }, presentation);
    }
  };

  // Closes the edit with the value the editor last reported, or cancels it
  // when the editor reported none (nothing chosen, so nothing is written).
  function closeEditWithPendingValue(commit: CommitTarget): void {
    const pending = store.getState().editing?.pending;
    if (pending) closeEditAndWrite(pending.value, commit);
    else dispatch({ type: "CANCEL_EDIT" });
  }

  store.commitPendingEdit = () => closeEditWithPendingValue("stay");

  store.editorCallbacks = (editId, presentation) => {
    const isOpen = () => store.getState().editing?.id === editId;
    return {
      commit: (value, commit) => {
        if (isOpen()) store.commitEdit(value, commit ?? "stay", presentation);
      },
      cancel: () => {
        if (isOpen()) store.cancelEdit();
      },
      setValue: (value) => {
        if (isOpen()) store.setEditValue(value);
      },
      clearValue: () => {
        if (isOpen()) store.clearEditValue();
      },
    };
  };

  store.handleKey = (e, presentation, pageSize) => {
    const state = store.getState();
    // Mode owns keyboard routing. The controller does not ask which UI element
    // was touched last; a cell-grid runtime always parses keys as cell intents,
    // and a row-list runtime always parses keys as row intents.
    if (args.interaction.mode === "cell-grid") {
      const intent = keyEventToCellIntent(
        e,
        args.interaction,
        state,
        args.getDisplayed(),
        args.getSchema(),
        args.isCellEditable,
        presentation,
        pageSize,
      );
      return intent ? applyCellIntent(intent, presentation) : false;
    }
    const intent = keyEventToRowIntent(
      e,
      args.interaction,
      state,
      pageSize,
    );
    return intent ? applyRowIntent(intent) : false;
  };

  store.flushEffects = () => {
    if (effects.getState().length === 0) return;
    effects.setState(EMPTY_EFFECTS, true);
  };

  return store;
}

// Whether two cell values are the same: `Object.is`, or both empty.
export function sameCellValue(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || (isEmptyCellValue(a) && isEmptyCellValue(b));
}

// Cursor placement hint for editor mounts. The trigger that opened the editor
// determines what the cursor should do: a typed open positions at the end
// (the keystroke is the initial value), every other trigger selects all.
export function cursorForTrigger(
  trigger: "type" | NonTypedCellEditGesture,
): "atEnd" | "selectAll" {
  return trigger === "type" ? "atEnd" : "selectAll";
}

export type { GridEffect };
