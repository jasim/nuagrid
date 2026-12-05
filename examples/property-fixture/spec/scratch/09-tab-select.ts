// A narrow mix that presses Tab in open select editors with Bombadil's own
// key events (index row 15, fixed: `tabFromSelectEditorStaysInGrid`), so a
// trace is short enough to read and shrink. Not used by the runnable specs.
//
//   node scripts/property.mjs test spec/scratch/09-tab-select.ts "?shape=flat&rows=20" --port 4690 --keep-going --time-limit 3m
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, chords, plainKeys, typeInEditorByColumn, typeToEdit, wait } from "../lib/actions.ts";
import { press } from "../lib/keys.ts";
import { grid } from "../lib/09-extra.ts";

export { tabFromSelectEditorStaysInGrid, tabStaysInGrid, tabFromEditorStaysInGrid, commitMoves } from "../properties/interaction.ts";

const tab = actions(() => [press(9)]);

export const tabSelectActions = weighted([
  [10, wait],
  [60, grid(cellClicks)],
  [40, grid(typeToEdit)],
  [60, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [60, grid(plainKeys)],
  [30, grid(chords)],
  [80, grid(tab)],
]);
