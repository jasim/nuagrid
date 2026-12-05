import type { ColumnSchema } from "../types/schema";
import { editStartsOn } from "../types/schema";
import type { ControllerState } from "../types/controller-state";
import type { DisplayedRows, LevelRow } from "../types/level-row";
import type { GridAction } from "../types/action";
import type { GridEffect } from "../types/effects";
import { displayedRowById } from "../types/level-row";

// Pure reducer for path-local edit lifecycle.
//
// Cursor motion and per-path `liveCellFocus` writes do NOT pass through this
// reducer — those flow through the cursor manager, which is the sole
// writer of `coordinator.cellCursor` and every controller's `liveCellFocus`.
// Cell range writes on Shift+arrow extension also bypass this reducer; they
// are the cursor manager's `extendCellSelectionTo` responsibility.
//
// What this reducer still owns:
//
//   - START_EDIT / SET_EDIT_VALUE / CLEAR_EDIT_VALUE / MOVE_EDIT /
//     CANCEL_EDIT / COMMIT_EDIT — the editor lifecycle is a path-local concern and the
//     only DOM effect is `focusCellEditor` on open. Returning focus when the
//     editor closes is the editor overlay's job: it holds the editor's DOM.

export type ReducerContext = {
  displayed: DisplayedRows;
  schema: readonly ColumnSchema[];
  isCellEditable: (row: LevelRow, column: ColumnSchema) => boolean;
};

export type ReducerOutcome = {
  state: ControllerState;
  effects: GridEffect[];
} | null;

// `ctx` is read only by START_EDIT, which checks the cell against the live
// rows. Closing an edit reads nothing, so it works on a disposed runtime.
export function reduceController(
  state: ControllerState,
  action: GridAction,
  ctx: () => ReducerContext,
): ReducerOutcome {
  const transition = transitionFor(state, action, ctx);
  if (!transition) return null;
  return {
    state: transition,
    effects: deriveEffects(state, transition),
  };
}

type Next = ControllerState;

function transitionFor(
  state: ControllerState,
  action: GridAction,
  readContext: () => ReducerContext,
): Next | null {
  switch (action.type) {
    case "START_EDIT": {
      const ctx = readContext();
      const row = displayedRowById(ctx.displayed, action.coord.rowId);
      if (!row) return null;
      const column = ctx.schema.find((c) => c.id === action.coord.colId);
      // Keyboard parsing is not the only way to request an edit: applications
      // can call controller.startEdit directly. Recheck the shared live
      // predicate here so every entry point honors readonly sources,
      // non-editable row kinds, and columns without an editor.
      if (!column || !ctx.isCellEditable(row, column)) return null;
      if (!editStartsOn(column, action.trigger)) return null;
      const editStart =
        action.trigger === "type"
          ? { trigger: action.trigger, typedSeed: action.initial }
          : { trigger: action.trigger };
      return {
        liveCellFocus: state.liveCellFocus,
        cellSelection: state.cellSelection,
        liveRowFocus: state.liveRowFocus,
        rowSelection: state.rowSelection,
        editing: {
          id: action.id,
          coord: action.coord,
          editStart,
          startValue: row.columns[column.id],
        },
      };
    }

    case "SET_EDIT_VALUE": {
      if (!state.editing) return null;
      return {
        liveCellFocus: state.liveCellFocus,
        cellSelection: state.cellSelection,
        liveRowFocus: state.liveRowFocus,
        rowSelection: state.rowSelection,
        editing: { ...state.editing, pending: { value: action.value } },
      };
    }

    case "CLEAR_EDIT_VALUE": {
      if (!state.editing) return null;
      return {
        liveCellFocus: state.liveCellFocus,
        cellSelection: state.cellSelection,
        liveRowFocus: state.liveRowFocus,
        rowSelection: state.rowSelection,
        editing: {
          id: state.editing.id,
          coord: state.editing.coord,
          editStart: state.editing.editStart,
          startValue: state.editing.startValue,
        },
      };
    }

    case "MOVE_EDIT": {
      if (!state.editing) return null;
      return {
        liveCellFocus: state.liveCellFocus,
        cellSelection: state.cellSelection,
        liveRowFocus: state.liveRowFocus,
        rowSelection: state.rowSelection,
        editing: {
          ...state.editing,
          coord: { ...state.editing.coord, rowId: action.rowId },
        },
      };
    }

    case "CANCEL_EDIT": {
      if (!state.editing) return null;
      return {
        liveCellFocus: state.liveCellFocus,
        cellSelection: state.cellSelection,
        liveRowFocus: state.liveRowFocus,
        rowSelection: state.rowSelection,
        editing: null,
      };
    }

    case "COMMIT_EDIT": {
      if (!state.editing) return null;
      // Reducer produces only the state change here — the actual data write
      // and the directional follow-up come from `commitEdit` on the
      // controller (see controller.ts), which calls `writeValue` (the runtime
      // emits `mutationCommitted` from there) and then issues a
      // movement intent through the cursor manager.
      return {
        liveCellFocus: state.liveCellFocus,
        cellSelection: state.cellSelection,
        liveRowFocus: state.liveRowFocus,
        rowSelection: state.rowSelection,
        editing: null,
      };
    }
  }
}

// Edit-lifecycle effects only. Cursor focus effects are queued by the cursor
// manager, and keyboard navigation requests reveal effects after resolving a
// movement target. Closing an edit queues nothing: the editor overlay returns
// focus to the container as the editor leaves the DOM, so a level that is not
// mounted when its edit closes does not take focus when it mounts again.
function deriveEffects(prev: ControllerState, next: Next): GridEffect[] {
  // Entered an edit: cursor placement inside the editor.
  if (next.editing && !prev.editing) {
    return [
      {
        type: "focusCellEditor",
        cursor:
          next.editing.editStart.trigger === "type" ? "atEnd" : "selectAll",
      },
    ];
  }
  return [];
}
