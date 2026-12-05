// Reach run of `row-selection`: its rules and mix (../row-selection.ts) plus
// the evidence that the single-row guards fired on runtimes configured for a
// single-row selection (lib/reach.ts):
//
//   pnpm property:test spec/reach/row-selection.ts "?shape=tree-mixed&interaction=CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW" --port 4730 --time-limit 4m
//   pnpm property:test spec/reach/row-selection.ts "?shape=flat&rows=60&interaction=ROW_PRIMARY_MASTER_DETAIL" --port 4730 --time-limit 4m
export * from "../row-selection.ts";
import * as rules from "../properties/row-selection.ts";

export const reachSingleSelected = rules.reachSingleSelected();
export const reachSingleToggle = rules.reachSingleToggle();
