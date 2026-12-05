import type { RowId } from "../types/identity";
import type { ColumnSchema } from "../types/schema";
import type { ControllerState } from "../types/controller-state";
import type { DisplayedRows, LevelRow } from "../types/level-row";
import type {
  CellNavigationIntent,
  CellRowSelectionIntent,
  NavigationDirection,
  RowNavigationIntent,
} from "../types/action";
import type {
  CellGridInteractionConfig,
  GridPointerInput,
  GridInteractionConfig,
  RowSelectionGesture,
  RowListInteractionConfig,
} from "../types/interaction";
import { activationStartsOn, cellActivationOf, editStartsOn } from "../types/schema";
import { shiftMoveExtendsCellSelection } from "../types/selection";
import {
  shiftMoveExtendsRowSelection,
  storedRowSelectionMode,
} from "../types/row-selection";
import type { GridPresentation } from "../types/presentation";
import { displayedRowById } from "../types/level-row";
import { capabilitiesFor } from "../types/capabilities";

// Keyboard parsing is intentionally split by interaction domain.
//
// In cell-grid mode, arrows, Tab, Enter, editing triggers, and cell-range
// extension are all interpreted relative to `liveCellFocus`.
//
// In row-list mode, editing keys are ignored and arrows move `liveRowFocus`.
// Shift only means "extend row selection" when the row-list config opts into
// that behavior and selected rows are independent.
//
// This avoids a subtle UI bug class: clicking a row selector checkbox must not
// make ArrowUp suddenly behave like row navigation in a spreadsheet-style grid.
const PAGE_SIZE = 10;

export type CellKeyboardPresentation = GridPresentation;
export type KeyEventLike = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey"
>;

export function rowSelectionGestureFromModifiers(modifiers: {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): RowSelectionGesture {
  // The platform toggle modifier takes precedence over Shift. A combined
  // Ctrl/Cmd+Shift gesture changes one row's membership; it does not rebuild a
  // range from the current anchor.
  if (modifiers.ctrlKey || modifiers.metaKey) return "toggle";
  return modifiers.shiftKey ? "extend" : "replace";
}

function directionForKey(e: KeyEventLike): NavigationDirection | null {
  const ctrl = e.ctrlKey || e.metaKey;
  switch (e.key) {
    case "ArrowUp":
      return ctrl ? "start" : "up";
    case "ArrowDown":
      return ctrl ? "end" : "down";
    case "ArrowLeft":
      // Let keyboard users go back in the browser with Cmd+Left.
      if (e.metaKey) return null;
      return e.ctrlKey ? "rowStart" : "left";
    case "ArrowRight":
      // Let keyboard users go forward in the browser with Cmd+Right.
      if (e.metaKey) return null;
      return e.ctrlKey ? "rowEnd" : "right";
    case "Home":
      return ctrl ? "start" : "rowStart";
    case "End":
      return ctrl ? "end" : "rowEnd";
    case "PageUp":
      return "pageUp";
    case "PageDown":
      return "pageDown";
    case "Tab":
      return e.shiftKey ? "prev" : "next";
    default:
      return null;
  }
}

function isPrintableKey(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">,
): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  return e.key.length === 1;
}

function isPlainEnter(e: KeyEventLike): boolean {
  return (
    e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey
  );
}

function isPlainSpace(e: KeyEventLike): boolean {
  return e.key === " " && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
}

// Both keys clear, as in Google Sheets and Numbers. The key labelled Delete on
// a Mac keyboard reports "Backspace", and full-size keyboards add a forward
// "Delete" key. Treating the two keys alike means the command works for users
// of either keyboard. Modified presses stay free for browser and app shortcuts.
function isPlainClearKey(e: KeyEventLike): boolean {
  return (
    (e.key === "Delete" || e.key === "Backspace") &&
    !e.shiftKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey
  );
}

function isShiftSpace(e: KeyEventLike): boolean {
  return e.key === " " && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
}

// Keys on a row's own selector control in a cell grid, which has no cell
// coordinate: Shift+Space toggles the row, as Shift+Space on a cell toggles
// the active row, and Escape clears row selection across the grid. Space
// with other modifiers, or none, is `"consume"`: it does nothing, and the
// control keeps it (see `GridController.handleRowSelectorKey`).
export function keyEventToRowSelectorIntent(
  e: KeyEventLike,
  rowId: RowId,
): CellRowSelectionIntent | "consume" | null {
  if (e.key === "Escape") return { type: "clearRowSelection" };
  if (isShiftSpace(e)) {
    return {
      type: "rowPressed",
      target: rowId,
      origin: { kind: "row-control" },
      gesture: "toggle",
    };
  }
  if (e.key === " ") return "consume";
  return null;
}

export function keyEventToCellIntent(
  e: KeyEventLike,
  config: CellGridInteractionConfig,
  state: ControllerState,
  displayed: DisplayedRows,
  schema: readonly ColumnSchema[],
  isCellEditable: (row: LevelRow, column: ColumnSchema) => boolean,
  presentation: CellKeyboardPresentation,
  // Rows one PageUp or PageDown moves. A virtualized grid passes the rows
  // one viewport holds; the default is a fixed 10.
  pageSize: number = PAGE_SIZE,
): CellNavigationIntent | { readonly type: "clearRowSelection" } | null {
  // While an editor is open, the editor owns every key except Tab: Tab never
  // leaves a cell grid, so the grid closes the edit and moves on. An editor
  // that says it handles Tab (`CellEditor.handlesTab`) owns Tab too.
  if (state.editing) {
    const direction = directionForKey(e);
    if (direction !== "next" && direction !== "prev") return null;
    const editedColId = state.editing.coord.colId;
    const editedColumn = schema.find((c) => c.id === editedColId);
    return editedColumn?.edit?.editor.handlesTab
      ? null
      : { type: "closeEditAndMove", target: direction };
  }

  if (e.key === "Escape") {
    if (state.cellSelection) return { type: "clearCellSelection" };
    return state.rowSelection ? { type: "clearRowSelection" } : null;
  }

  const direction = directionForKey(e);
  if (!state.liveCellFocus) {
    if (!direction) return null;
    return { type: "focusFirstCell" };
  }

  const focus = state.liveCellFocus;
  const focusedRow = displayedRowById(displayed, focus.rowId as RowId);
  const column = schema.find((c) => c.id === focus.colId);

  // Shift+Space toggles only a stored selection. Without one the key is left
  // unhandled, so the browser keeps its default and no cell range is cleared
  // for a toggle that would do nothing.
  if (isShiftSpace(e)) {
    return storedRowSelectionMode(config.selectedRows)
      ? { type: "toggleActiveRowSelection" }
      : null;
  }

  if (direction) {
    if (
      config.activeCell.keyboard.arrows[presentation] === "field-list" &&
      !e.ctrlKey &&
      !e.metaKey &&
      (e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight")
    ) {
      return {
        type: "commitMove",
        target: e.key === "ArrowUp" || e.key === "ArrowLeft" ? "prev" : "next",
      };
    }

    // `extend` reaches apps through LoadedRowsBoundaryEvent, so it is true only
    // when the move really extends the selection.
    const extend =
      !!e.shiftKey &&
      direction !== "next" &&
      direction !== "prev" &&
      shiftMoveExtendsCellSelection(config);
    switch (direction) {
      case "left":
      case "right":
      case "rowStart":
      case "rowEnd":
        return { type: "moveColumn", direction, extend };
      case "up":
      case "down":
        return { type: "moveRow", direction, colPolicy: "preserve", extend };
      case "start":
        return {
          type: "moveGridEdge",
          edge: "first",
          colPolicy: "preserve",
          extend,
        };
      case "end":
        return {
          type: "moveGridEdge",
          edge: "last",
          colPolicy: "preserve",
          extend,
        };
      case "pageUp":
        return {
          type: "moveRowDelta",
          delta: -pageSize,
          colPolicy: "preserve",
          extend,
        };
      case "pageDown":
        return {
          type: "moveRowDelta",
          delta: pageSize,
          colPolicy: "preserve",
          extend,
        };
      case "next":
      case "prev":
        return { type: "commitMove", target: direction };
    }
  }

  if (!focusedRow) return null;

  // A group row expands and collapses from any of its cells, on Space and on
  // Enter: none of its cells can be edited, so Enter has nothing else to do.
  if (
    (isPlainSpace(e) || isPlainEnter(e)) &&
    capabilitiesFor(focusedRow.kind).togglesExpansion
  ) {
    return { type: "toggleRowExpansion", rowId: focusedRow.id };
  }

  const activation = column && cellActivationOf(focusedRow, column);

  // Space is the expansion command for a column that exposes row expansion.
  // Resolve it before printable-key editing because the browser reports Space
  // as a one-character key. Shift+Space has already been reserved for row
  // selection above, so these two commands cannot start the same interaction.
  if (isPlainSpace(e) && activationStartsOn(activation, "space")) {
    return {
      type: "activateCell",
      coord: focus,
      trigger: { kind: "keyboard", gesture: "space" },
    };
  }

  if (isPlainEnter(e)) {
    // Enter means "perform this cell's primary action." Keep this order: a
    // writable data cell opens its editor; the same column on a readonly source
    // or structural row runs the cell's activation, if the cell has one; row
    // activation is the final fallback. Expansion columns intentionally declare
    // both edit and Enter activation so this decision can follow the focused
    // cell's live state.
    if (
      column &&
      isCellEditable(focusedRow, column) &&
      editStartsOn(column, "enter")
    ) {
      return { type: "startEdit", coord: focus, trigger: "enter" };
    }
    if (activationStartsOn(activation, "enter")) {
      return {
        type: "activateCell",
        coord: focus,
        trigger: { kind: "keyboard", gesture: "enter" },
      };
    }
    return rowActivationStartsOn(config, "enter")
      ? {
          type: "activateRow",
          rowId: focus.rowId,
          coord: focus,
          trigger: { kind: "keyboard", gesture: "enter" },
        }
      : null;
  }

  if (!column || !isCellEditable(focusedRow, column)) return null;
  if (!column.disableBackspaceCellClear && isPlainClearKey(e)) {
    return { type: "clearCell", coord: focus };
  }
  if (isPrintableKey(e) && editStartsOn(column, "type")) {
    return {
      type: "startEdit",
      coord: focus,
      trigger: "type",
      initial: e.key,
    };
  }

  return null;
}

export function pointerEventToCellIntent(args: {
  column: ColumnSchema;
  row: LevelRow;
  editable: boolean;
  gesture: "click" | "doubleClick";
}): CellNavigationIntent | null {
  const coord = { rowId: args.row.id, colId: args.column.id };
  if (activationStartsOn(cellActivationOf(args.row, args.column), args.gesture)) {
    return {
      type: "activateCell",
      coord,
      trigger: { kind: "pointer", gesture: args.gesture },
    };
  }
  if (
    args.gesture === "doubleClick" &&
    args.editable &&
    args.column.edit &&
    editStartsOn(args.column, "doubleClick")
  ) {
    return { type: "startEdit", coord, trigger: "doubleClick" };
  }
  return null;
}

// A primary-button click or double-click on a row; the pointer verbs have
// already dropped other buttons and handled the press.
export function pointerEventToRowIntent(args: {
  config: GridInteractionConfig;
  rowId: RowId;
  gesture: "click" | "doubleClick";
  modifiers: Pick<
    GridPointerInput,
    "altKey" | "ctrlKey" | "metaKey" | "shiftKey"
  >;
}): RowNavigationIntent | null {
  const { modifiers, gesture } = args;
  if (
    modifiers.altKey ||
    modifiers.ctrlKey ||
    modifiers.metaKey ||
    modifiers.shiftKey ||
    !rowActivationStartsOn(args.config, gesture)
  ) {
    return null;
  }
  return {
    type: "activateRow",
    rowId: args.rowId,
    trigger: { kind: "pointer", gesture },
  };
}

export function rowActivationStartsOn(
  config: GridInteractionConfig,
  gesture: "enter" | "click" | "doubleClick",
): boolean {
  return (
    config.activeRow.kind !== "none" &&
    (config.activeRow.activation?.startsOn.includes(gesture) ?? false)
  );
}

export function keyEventToRowIntent(
  e: KeyEventLike,
  config: RowListInteractionConfig,
  state: ControllerState,
  pageSize: number = PAGE_SIZE,
): RowNavigationIntent | null {
  if (e.key === "Escape") {
    return state.rowSelection ? { type: "clearRowSelection" } : null;
  }

  // Shift+Space toggles only a stored selection; see keyEventToCellIntent.
  if (isShiftSpace(e)) {
    return storedRowSelectionMode(config.selectedRows)
      ? { type: "toggleActiveRowSelection" }
      : null;
  }

  const direction = directionForKey(e);
  if (!state.liveRowFocus) {
    if (!direction) return null;
    return { type: "focusFirstRow" };
  }
  // A row list has no focused cell whose primary action needs resolving:
  // Space owns expansion, while Enter remains available for the app's row
  // activation command.
  if (isPlainSpace(e)) {
    return config.activeRow.keyboard.expansion === "enabled"
      ? { type: "toggleActiveRowExpansion" }
      : null;
  }
  if (isPlainEnter(e)) {
    if (rowActivationStartsOn(config, "enter")) {
      return {
        type: "activateRow",
        rowId: state.liveRowFocus,
        trigger: { kind: "keyboard", gesture: "enter" },
      };
    }
    return null;
  }
  if (!direction) return null;

  // `extend` reaches apps through LoadedRowsBoundaryEvent, so it is true only
  // when the move really extends the selection.
  const extend = !!e.shiftKey && shiftMoveExtendsRowSelection(config);

  switch (direction) {
    case "right":
      return config.activeRow.keyboard.expansion === "enabled"
        ? { type: "expandActiveRow" }
        : null;
    case "left":
      return config.activeRow.keyboard.expansion === "enabled"
        ? { type: "collapseActiveRow" }
        : null;
    case "up":
    case "down":
      return { type: "moveActiveRow", direction, extend };
    case "start":
      return { type: "moveActiveRowEdge", edge: "first", extend };
    case "end":
      return { type: "moveActiveRowEdge", edge: "last", extend };
    case "pageUp":
      return { type: "moveActiveRowDelta", delta: -pageSize, extend };
    case "pageDown":
      return { type: "moveActiveRowDelta", delta: pageSize, extend };
    default:
      return null;
  }
}
