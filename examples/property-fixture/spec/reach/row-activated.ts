// Reach run of `row-activated`: its rules and mix (../row-activated.ts) plus
// the evidence that each activating gesture activated a row under its
// preset, and that the look-alikes came up (lib/reach.ts):
//
//   pnpm property:test spec/reach/row-activated.ts "?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=flat&rows=60" --port 4730 --time-limit 5m
//   pnpm property:test spec/reach/row-activated.ts "?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=grouped" --port 4730 --time-limit 5m
//   pnpm property:test spec/reach/row-activated.ts "?interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&shape=nested" --port 4730 --time-limit 5m
//   pnpm property:test spec/reach/row-activated.ts "?shape=flat" --port 4730 --time-limit 4m
//
// - Click preset: a click activated its row (`reachClickActivated`); a plain
//   checkbox click (`reachCheckboxClick`) and an Enter on the focused level
//   (`reachEnterUnderClick`) happened; `focusRow` moved the cursor
//   (`reachFocusRow`); on `shape=grouped`, a click landed the cursor on a
//   group row (`reachStructuralRowClick`, a miss on the flat URL).
// - Row-list activation preset: Enter and a double click each activated
//   their row (`reachEnterActivated`, `reachDoubleClickActivated`);
//   `focusRow` moved the cursor.
// - Neither activation preset (no `interaction` parameter is the default
//   preset): a cell click or Enter happened with no activation configured
//   (`reachGestureWithoutActivation`).
export * from "../row-activated.ts";
import * as rules from "../properties/row-activated.ts";

export const reachClickActivated = rules.reachClickActivated();
export const reachEnterActivated = rules.reachEnterActivated();
export const reachDoubleClickActivated = rules.reachDoubleClickActivated();
export const reachCheckboxClick = rules.reachCheckboxClick();
export const reachEnterUnderClick = rules.reachEnterUnderClick();
export const reachFocusRow = rules.reachFocusRow();
export const reachStructuralRowClick = rules.reachStructuralRowClick();
export const reachGestureWithoutActivation = rules.reachGestureWithoutActivation();
