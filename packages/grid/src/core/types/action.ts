import type { Coord, RowId } from "./identity";
import type {
  CellActivationTrigger,
  CellEditGesture,
  NonTypedCellEditGesture,
} from "./schema";
import type { RowActivationTrigger, RowSelectionGesture } from "./interaction";

// Whether a cursor command takes DOM focus for its target level. "take": the
// user (or a host acting for the user) sent the keyboard there, so the grid
// gets focus even when the cursor was already there. "keep": the command only
// makes sure the cursor is in place, and something else owns focus.
export type CursorFocus = "take" | "keep";

export type NavigationDirection =
  | "up"
  | "down"
  | "left"
  | "right"
  | "next"
  | "prev"
  | "rowStart"
  | "rowEnd"
  | "start"
  | "end"
  | "pageUp"
  | "pageDown";

// What target a commit should move to. "stay" keeps focus on the same cell.
export type CommitTarget = NavigationDirection | "stay";

// Reducer-level actions. Verbs on the controller (startEdit, commitEdit, ...)
// fan out to one of these. Cursor motion does NOT — it goes through the cursor
// manager (see `interaction/cursor-manager.ts`); the reducer only handles edit
// lifecycle.
// `id` names the edit START_EDIT opens (see `EditingState.id`).
export type StartEditAction =
  | {
      readonly type: "START_EDIT";
      readonly id: number;
      readonly coord: Coord;
      readonly trigger: "type";
      readonly initial: string;
    }
  | {
      readonly type: "START_EDIT";
      readonly id: number;
      readonly coord: Coord;
      readonly trigger: NonTypedCellEditGesture;
      readonly initial?: never;
    };

export type GridAction =
  | StartEditAction
  | { readonly type: "CANCEL_EDIT" }
  | { readonly type: "SET_EDIT_VALUE"; readonly value: unknown }
  | { readonly type: "CLEAR_EDIT_VALUE" }
  // The edit's row took another id: a draft whose insert was answered is
  // its saved row now, and the open editor goes with it.
  | { readonly type: "MOVE_EDIT"; readonly rowId: RowId }
  | {
      readonly type: "COMMIT_EDIT";
      readonly value: unknown;
      readonly commit: CommitTarget;
    };

export type RowDirection =
  "up" | "down" | "first" | "last" | { readonly delta: number };

// "preserve" — prefer the source colId on the target if present;
// otherwise fall back to the target's first focusable column.
// "first" — always use the target's first focusable column.
// "last" — always use the target's last focusable column.
export type ColPolicy = "preserve" | "first" | "last";

// Interaction intents are split by the runtime's keyboard-routing domain. A
// cell-grid may still expose row-selection controls, but using one does not
// switch Arrow-key routing to the row-list domain. Controllers and pointer
// adapters emit the matching intent; the coordinator applies it using the
// canonical cursors and path-local selection state.
export type CellNavigationIntent =
  | {
      readonly type: "commitMove";
      readonly target: Exclude<CommitTarget, "stay">;
    }
  // Tab or Shift+Tab in an open editor: close the edit (commit the value the
  // editor reported, or cancel when it reported none) and move on.
  | {
      readonly type: "closeEditAndMove";
      readonly target: "next" | "prev";
    }
  | {
      readonly type: "moveColumn";
      readonly direction: "left" | "right" | "rowStart" | "rowEnd";
      readonly extend: boolean;
    }
  | {
      readonly type: "moveRow";
      readonly direction: "up" | "down";
      readonly colPolicy: ColPolicy;
      readonly extend: boolean;
    }
  | {
      readonly type: "moveRowDelta";
      readonly delta: number;
      readonly colPolicy: "preserve";
      readonly extend: boolean;
    }
  | {
      readonly type: "moveGridEdge";
      readonly edge: "first" | "last";
      readonly colPolicy: "preserve";
      readonly extend: boolean;
    }
  | {
      readonly type: "startEdit";
      readonly coord: Coord;
      readonly trigger: "type";
      readonly initial: string;
    }
  | {
      readonly type: "startEdit";
      readonly coord: Coord;
      readonly trigger: NonTypedCellEditGesture;
      readonly initial?: never;
    }
  | {
      readonly type: "activateCell";
      readonly coord: Coord;
      readonly trigger: CellActivationTrigger;
    }
  | {
      readonly type: "activateRow";
      readonly rowId: RowId;
      readonly coord: Coord;
      readonly trigger: RowActivationTrigger;
    }
  // Pointer selection enters through the same coordinator as keyboard
  // navigation. The coordinator can therefore apply one cross-path selection
  // rule before the cursor manager updates path-local focus and ranges.
  | {
      readonly type: "cellPressed";
      readonly target: Coord;
      readonly extend: boolean;
      // A mouse press takes focus. The click or double-click that follows
      // sends the press again so the cursor is in place before an activation
      // runs; it keeps focus, so it cannot pull focus back from whatever the
      // activation focuses.
      readonly focus: CursorFocus;
    }
  // Delete and Backspace write `null` into the focused cell of an editable
  // column, unless the column sets `disableBackspaceCellClear`.
  // The write goes through the same path as an edit, so a selection within
  // the column is cleared as well.
  | { readonly type: "clearCell"; readonly coord: Coord }
  | { readonly type: "clearCellSelection" }
  | { readonly type: "focusFirstCell" }
  | { readonly type: "toggleActiveRowSelection" }
  // Space or Enter on a cell of a row that expands and collapses from any of
  // its cells (`RowCapabilities.togglesExpansion`, a group row).
  | { readonly type: "toggleRowExpansion"; readonly rowId: RowId };

// The row-selection commands of a cell grid: a row press (on a row-header
// cell or a row's selector) and the grid-wide clear. Neither moves by column,
// so unlike the cell intents they resolve without a presentation.
export type CellRowSelectionIntent =
  | {
      readonly type: "rowPressed";
      readonly target: RowId;
      // A data-backed row header remains the active cell and therefore supplies
      // a cell coordinate. A structural row control owns DOM focus and has no
      // cell coordinate, so the coordinator clears the logical cell cursor.
      readonly origin:
        | { readonly kind: "cell"; readonly target: Coord }
        | { readonly kind: "row-control" };
      readonly gesture: RowSelectionGesture;
    }
  | { readonly type: "clearRowSelection" };

export type CellEditorStartTrigger = CellEditGesture;

export type RowNavigationIntent =
  | {
      readonly type: "moveActiveRow";
      readonly direction: "up" | "down";
      readonly extend: boolean;
    }
  | {
      readonly type: "moveActiveRowDelta";
      readonly delta: number;
      readonly extend: boolean;
    }
  | {
      readonly type: "moveActiveRowEdge";
      readonly edge: "first" | "last";
      readonly extend: boolean;
    }
  | { readonly type: "focusFirstRow" }
  // A press on a row of a row list: it moves the row cursor there, and the
  // gesture says what happens to an independent row selection.
  | {
      readonly type: "rowPressed";
      readonly target: RowId;
      readonly gesture: RowSelectionGesture;
    }
  | { readonly type: "toggleActiveRowSelection" }
  | { readonly type: "clearRowSelection" }
  | {
      readonly type: "activateRow";
      readonly rowId: RowId;
      readonly trigger: RowActivationTrigger;
    }
  | { readonly type: "expandActiveRow" }
  | { readonly type: "collapseActiveRow" }
  | { readonly type: "toggleActiveRowExpansion" };
