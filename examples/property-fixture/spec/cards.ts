// Runnable spec `cards`: the cards presentation under a paste-heavy mix.
// Rules: Bombadil's defaults, the health rules and the one-owner rules (one
// cursor, editor, active level and active row; the editor and cursor on rows
// that are shown and can hold them), and the cards paste rule: a paste at the
// cursor follows the order on screen (`cardsPasteFollowsScreen`, bug 29,
// fixed). The mix moves the cursor around the cards with keys and clicks and leans
// on `paste` while the cursor sits on a field whose place on screen and in
// the schema differ (the title and the fields before it in the schema),
// where a block wider than one field can tell the two orders apart.
// Exception rule and hold-backs: see smoke.ts.
//
//   pnpm property:test spec/cards.ts "?presentation=cards&vh=400&vw=500" --port 4770 --time-limit 5m
//   pnpm property:test spec/cards.ts "?shape=nested&presentation=cards&columns=extended&seed=3" --port 4770 --time-limit 5m
import { weighted } from "@antithesishq/bombadil/browser";
import { boxScrolls } from "./lib/box-scroll.ts";
import {
  cellClicks, cellDoubleClicks, chords, copy, filter, paste, plainKeys, typeInEditor, typeToEdit, wait,
  waitWhileBusy,
} from "./lib/actions.ts";
import { roundTrip } from "./lib/07-extra.ts";
import { ordersDiffer } from "./lib/cards-actions.ts";
import { chevronClicks, grid, mountToggle, otherFixtureClicks } from "./lib/09-extra.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, oneEditor, editorMatchesCell, activeLevel, oneActiveRow,
  activeRowInActiveLevel, bridgeHealthy,
} from "./properties/structure.ts";
export {
  oneCursorCell, cursorNeverOnFooter, editorOnlyWhereEditable, editorRowDisplayed, cursorRowDisplayed,
} from "./properties/interaction.ts";
export { cardsPasteFollowsScreen } from "./properties/cards.ts";

export const cardsActions = weighted([
  // Scrolls the test page's scroll box (`vh`, `vw`); nothing without one.
  [30, boxScrolls],
  [10, wait],
  [200, waitWhileBusy],
  [300, grid(plainKeys)],
  [60, grid(chords)],
  [150, grid(cellClicks)],
  [15, grid(cellDoubleClicks)],
  [40, grid(typeToEdit)],
  [100, grid(typeInEditor)],
  [20, grid(paste)],
  [10, grid(copy)],
  [10, grid(roundTrip)],
  // The raised weight: pastes from a field whose screen and schema places differ.
  [300, grid(ordersDiffer(paste))],
  [20, chevronClicks],
  [10, grid(filter)],
  [3, mountToggle],
  [2, otherFixtureClicks],
]);
