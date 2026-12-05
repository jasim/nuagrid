// Speed rule known failure (w1-d-repro row 08, owner question 6): the
// three-cell specification for an arrow key, with no exclusion. Fails under
// presets where the active row follows the cell until the grid is fixed.
//
//   node scripts/property.mjs test spec/scratch/10-performance-known.ts "?shape=flat" --port 4720 --time-limit 1m
export { perfArrowKeyRendersOnlyChangedCells } from "../properties/performance.ts";
export { performanceActions } from "./10-performance.ts";
