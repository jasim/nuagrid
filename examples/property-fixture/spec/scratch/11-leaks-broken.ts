// Breaks the page on purpose with several kinds of leak, to show the memory
// leak rules catch them. Test code only: the leaks are made by custom
// actions in the page, not by the grid.
//
//   node scripts/property.mjs test spec/scratch/11-leaks-broken.ts "?shape=nested" --port 4711 --time-limit 1m --keep-going
//
// Expected:
// - `leaksElementsReturnToBaseline` fails: a stray hidden element, or a
//   stray `role="option"` (which the old shape key counted, so it hid the
//   leak behind a new key), or a stray cell element inside a row (which the
//   old windowed key counted in each row's cell count, so it too hid the leak
//   behind a new key; run the last one on a windowed page, the default),
//   survives into a revisited state key;
// - `leaksPopupsClose` fails: a `role="listbox"` with no owner stays;
// - `leaksTooltipsClose` fails: `role="tooltip"` elements pile up;
// - `leaksListenerGrowth` fails: 200 listeners on retained detached nodes
//   per action. A data source that is never disposed is not covered: making one
// would need a hook in the test page.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, plainKeys, wait } from "../lib/actions.ts";
import { customAction } from "../lib/custom.ts";

export { noUncaughtExceptions } from "../lib/formulas.ts";
export {
  leaksElementsReturnToBaseline,
  leaksListenerGrowth,
  leaksListenersCeiling,
  leaksPopupsClose,
  leaksTooltipsClose,
} from "../properties/leaks.ts";

const KEEP = "__nuagridLeakKeep";

/** Appends one hidden element to the body. */
const leakElement = customAction("leak:element", (document) => {
  const div = document.createElement("div");
  div.hidden = true;
  document.body.appendChild(div);
  return true;
});

/** Appends one element with the given role to the body. */
function leakRole(role: string) {
  return customAction("leak:" + role, (document) => {
    const div = document.createElement("div");
    div.setAttribute("role", role);
    div.textContent = role;
    document.body.appendChild(div);
    return true;
  });
}
/** Appends 20 stray cell elements to the first mounted row: a cell-count key would never revisit. */
const leakCell = customAction("leak:cell", (document) => {
  const row = document.querySelector('[data-grid-part="row"]');
  if (!row) return false;
  for (let i = 0; i < 20; i++) {
    const cell = document.createElement("div");
    cell.setAttribute("data-grid-part", "cell");
    cell.setAttribute("data-col-id", "leaked-" + i);
    row.appendChild(cell);
  }
  return true;
});
const leakOption = leakRole("option");
const leakListbox = leakRole("listbox");
const leakTooltip = leakRole("tooltip");

/** Adds 200 listeners to detached nodes kept alive on `window`. */
const leakListeners = customAction("leak:listeners", (document, window) => {
  const w = window as unknown as Record<string, unknown[]>;
  const keep = (w[KEEP] ??= []);
  for (let i = 0; i < 200; i++) {
    const span = document.createElement("span");
    span.addEventListener("click", () => keep.length);
    keep.push(span);
  }
  return true;
});

export const brokenActions = weighted([
  [5, wait],
  [50, plainKeys],
  [30, cellClicks],
  [2, actions(() => [leakElement()])],
  [2, actions(() => [leakOption()])],
  [2, actions(() => [leakCell()])],
  [1, actions(() => [leakListbox()])],
  [1, actions(() => [leakTooltip()])],
  [10, actions(() => [leakListeners()])],
]);
