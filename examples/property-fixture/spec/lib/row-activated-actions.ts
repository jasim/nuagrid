// Action generators for the row-activation rules
// (properties/row-activated.ts).
//
// - `activationClicks`: a plain press and click on a sampled data cell
//   (`activate:click-cell`, arguments `path, rowId, colId`): mousedown,
//   mouseup and click, dispatched on the cell itself (not on a control
//   inside it). Bombadil's `Click` on the same cells names only the column
//   (`cell:<path>:<colId>`), so a rule could not tell which row was clicked.
// - `activationDoubleClicks`: the same as a double click
//   (`activate:dblclick-cell`): two press-and-click pairs, then `dblclick`,
//   as a browser sends them.
// - `enterKey`: a plain Enter (`PressKey` 13) while a grid root holds DOM
//   focus.
// - `hostFocusRows`: the host's `level.focusRow` (lib/host.ts,
//   `host:focus-row`) on the rows `hostCursor` aims it at: a cursor move that
//   is not a gesture.
//
// The sampled cells and the cell lookup are lib/actions.ts's
// (`cellTargets`, `findCell`). The row-selection column is left out of the
// cell clicks: a press there may land on the checkbox, which
// `checkboxClicks` (row-selection-actions.ts) aims at by name.
//
// Generators run in Boa (no DOM); handlers run in the page.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { focus } from "../extract/core.ts";
import { cellTargets, findCell } from "./actions.ts";
import { customAction } from "./custom.ts";
import { FOCUS_ROW_ROLES, hostFocusRowAction } from "./host.ts";
import { press } from "./keys.ts";
import { CLICK_CELL, DBLCLICK_CELL } from "./row-activated-names.ts";
import columnsJson from "../../shared/columns.json";

type Gen = ActionGenerator<ActionTemplate>;

const SELECT_COL = columnsJson.rowSelectionColumn;

function mouse(window: Window, el: Element, type: string, detail: number): void {
  const ME = (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new ME(type, {
    bubbles: true, cancelable: true, button: 0, buttons: type === "mousedown" ? 1 : 0, detail,
    clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
  }));
}

/** `activate:click-cell(path, rowId, colId)`: a plain press and click on one cell. */
export const clickCellAction = customAction(CLICK_CELL, (document, window, path: string, rowId: string, colId: string) => {
  const c = findCell(document, path, rowId, colId);
  if (!c) return false;
  for (const type of ["mousedown", "mouseup", "click"]) mouse(window, c, type, 1);
  return true;
});

/** `activate:dblclick-cell(path, rowId, colId)`: a plain double click on one cell. */
export const dblclickCellAction = customAction(DBLCLICK_CELL, (document, window, path: string, rowId: string, colId: string) => {
  const c = findCell(document, path, rowId, colId);
  if (!c) return false;
  for (const detail of [1, 2]) for (const type of ["mousedown", "mouseup", "click"]) mouse(window, c, type, detail);
  mouse(window, c, "dblclick", 2);
  return true;
});

export const activationClicks: Gen = actions(() => {
  const out: ActionTemplate[] = [];
  for (const c of cellTargets()) {
    if (c.rowId && c.colId && c.colId !== SELECT_COL) out.push(clickCellAction(c.path, c.rowId, c.colId));
  }
  return out;
});

export const activationDoubleClicks: Gen = actions(() => {
  const out: ActionTemplate[] = [];
  for (const c of cellTargets()) {
    if (c.rowId && c.colId && c.colId !== SELECT_COL) out.push(dblclickCellAction(c.path, c.rowId, c.colId));
  }
  return out;
});

export const enterKey: Gen = actions(() => {
  const f = focus.current as { kind?: string } | null;
  return f && f.kind === "grid" ? [press("Enter")] : [];
});

export const hostFocusRows: Gen = actions(() => FOCUS_ROW_ROLES.map((role) => hostFocusRowAction(role)));
