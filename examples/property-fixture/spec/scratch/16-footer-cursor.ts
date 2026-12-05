// A narrow mix for index row 16 (a footer row holding the cell cursor):
// filters that leave only the ledger's footer row, clicks (footer cells
// included), and navigation keys, with `cursorFollowsKeys`. Against a grid
// that lets a click put the cursor on a footer, the first key that moves it
// along the footer fails; with the fix, nothing does. Not used by the
// runnable specs.
//
//   node scripts/property.mjs test spec/scratch/16-footer-cursor.ts "?shape=ledger&rollups=1&rows=12" --port 4690 --keep-going --time-limit 2m
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, cellShiftClick, chords, plainKeys, setFilter, wait } from "../lib/actions.ts";

export {
  noActionErrors,
  noConsoleErrors,
  noUncaughtExceptions,
} from "../lib/formulas.ts";
export {
  cursorFollowsKeys,
  cursorNeverOnFooter,
  tabStaysInGrid,
} from "../properties/interaction.ts";

const footerOnly = actions(() => [setFilter("zzqx-no-match"), setFilter("")]);

export const footerCursorActions = weighted([
  [5, wait],
  [20, footerOnly],
  [40, cellClicks],
  [10, cellShiftClick],
  [60, plainKeys],
  [20, chords],
]);
