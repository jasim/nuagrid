import type { Coord } from "./identity";
import type { CellEditorStart } from "./schema";

export type EditingState = {
  /**
   * Identifies this edit. The controller gives every edit it opens a new id,
   * so an edit that replaces an open one, even on the same cell, has a
   * different id.
   */
  readonly id: number;
  readonly coord: Coord;
  readonly editStart: CellEditorStart;
  /** The cell's value when the edit opened. */
  readonly startValue: unknown;
  /**
   * The value the open editor would commit now, as the editor last reported
   * it through `CellEditorProps.setValue`. Absent until the editor reports.
   */
  readonly pending?: { readonly value: unknown };
};
