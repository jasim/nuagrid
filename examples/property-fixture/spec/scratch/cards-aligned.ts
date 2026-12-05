// Scratch spec: `cardsPasteFollowsScreen` over pastes made only while the
// cursor sits on a field at the same place on screen and in the schema (a
// field after the title). There the grid's schema walk and the screen run
// cover the same fields, so the rule must pass: it fires on the order the
// paste walks, not on pasting in cards as such. Where the two orders
// differ (pastes from the title and the fields before it), the grid failed
// it until bug 29 was fixed; `spec/cards.ts` runs the rule there.
//
//   node scripts/property.mjs test spec/scratch/cards-aligned.ts "?presentation=cards" --port 4830 --time-limit 2m
//   node scripts/property.mjs test spec/scratch/cards-aligned.ts "?shape=nested&presentation=cards&columns=extended&seed=3" --port 4830 --time-limit 2m
import { weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, paste, plainKeys, wait, waitWhileBusy } from "../lib/actions.ts";
import { ordersAgree } from "../lib/cards-actions.ts";
import { chevronClicks, grid } from "../lib/09-extra.ts";

export { noActionErrors } from "../lib/formulas.ts";
export { noNewUncaughtExceptions } from "../lib/09-extra.ts";
export { cardsPasteFollowsScreen } from "../properties/cards.ts";

export const alignedActions = weighted([
  [5, wait],
  [50, waitWhileBusy],
  [100, grid(plainKeys)],
  [60, grid(cellClicks)],
  [10, chevronClicks],
  [100, grid(ordersAgree(paste))],
]);
