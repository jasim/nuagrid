// Scratch spec: breaks row selection on purpose, one way per run, to show
// each rule in properties/row-selection.ts can fail. The grid's source is
// unchanged: the `rs-break` custom action either corrupts the rendered DOM
// (for the rules on one state) or installs a page-side listener that adds a
// wrong side effect to the real gestures (for the transition rules). The
// break is chosen by the `break` URL parameter, which the fixture ignores.
//
//   node scripts/property.mjs test spec/scratch/rs-broken.ts "?shape=flat&rows=40&break=<kind>" --port 4730 --time-limit 1m
//
// Kind, the rule it targets, and the query to run it on. The two rules on a
// single state are broken here by editing the DOM, because no public API
// lets a gesture produce those states (the grid refuses a selection under a
// preset that has none, and a second row under a single-row one); the real
// proofs of those two are the `selection-without-config` and
// `single-selects-two` mutants of the grid's own source in
// scratch/tree-grouped-mutants.mjs. The transition rules are broken by a
// wrong side effect added to a real gesture, which is the kind of bug they
// exist to catch. Every rule of properties/row-selection.ts that has a
// break is named below, `extendKeepsEarlierTicks` (`drop-earlier-tick`)
// included.
//
//   sel-without-config   noSelectionWithoutConfig          &interaction=CELL_EDITING_GRID     (DOM edit)
//   two-selected         singleSelectionAtMostOne          &interaction=CELL_PRIMARY_WITH_SELECTED_SIDE_PANEL_ROW (DOM edit)
//   toggle-neighbour     toggleFlipsOnlyThatRow
//   extend-far           extendSelectsRun
//   list-gap             listShiftClickExtendsFromCursor   &interaction=ROW_MULTISELECT_LIST
//   level-leak           gestureStaysInItsLevel            shape=nested
//   tick-gap             extendFromTickFillsRange
//   drop-earlier-tick    extendKeepsEarlierTicks
//   shift-key-far        shiftKeysMoveOneEnd               &interaction=ROW_MULTISELECT_LIST
//   filter-tick          selectionKeptByIdentity (a row joins on a filter)
//   sort-drop            selectionKeptByIdentity (a row on screen leaves on a sort)
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction } from "../lib/custom.ts";
import { rowSelectionActions } from "../row-selection.ts";
export { noActionErrors } from "../lib/formulas.ts";
export {
  noSelectionWithoutConfig, singleSelectionAtMostOne, toggleFlipsOnlyThatRow, extendSelectsRun,
  listShiftClickExtendsFromCursor, gestureStaysInItsLevel, extendFromTickFillsRange, extendKeepsEarlierTicks,
  shiftKeysMoveOneEnd, selectionKeptByIdentity,
} from "../properties/row-selection.ts";

const BOX = '[data-col-id="__row_selection"] [role="checkbox"]';

type W = Window & { __rsBreak?: boolean; __rsGuard?: boolean };

function boxes(document: Document, root?: Element | null): HTMLElement[] {
  return Array.from((root ?? document).querySelectorAll<HTMLElement>(BOX)).filter((b) => !root || b.closest('[data-grid-part="root"]') === root);
}

function press(window: Window, el: Element, mods: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): void {
  const w = window as W;
  w.__rsGuard = true;
  try {
    for (const type of ["mousedown", "mouseup", "click"]) {
      el.dispatchEvent(new (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...mods }));
    }
  } finally {
    w.__rsGuard = false;
  }
}

function rowsWith(document: Document, attr: string, value: string | null): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-grid-part="row"]')).filter((r) =>
    value === null ? !r.hasAttribute(attr) : r.getAttribute(attr) === value,
  );
}

/** Installs a listener once per document; `fn` runs after the real gesture. */
function hook(window: Window, document: Document, type: string, fn: (e: Event) => void): void {
  const w = window as W;
  if (w.__rsBreak) return;
  w.__rsBreak = true;
  document.addEventListener(type, (e) => {
    if (w.__rsGuard) return;
    queueMicrotask(() => fn(e));
  }, true);
}

/** The checkbox of the row `k` rows after (or before) the one holding `box`, same level. */
function sibling(document: Document, box: Element, k: number): HTMLElement | null {
  const root = box.closest('[data-grid-part="root"]');
  const list = boxes(document, root);
  const i = list.indexOf(box as HTMLElement);
  return i < 0 ? null : list[i + k] ?? null;
}

const breakPage = customAction("rs-break", (document, window) => {
  const kind = new URLSearchParams(window.location.search).get("break") || "";
  const isBox = (e: Event) => e.target instanceof Element && e.target.matches(BOX) && e.type === "click";
  switch (kind) {
    case "sel-without-config": {
      const r = rowsWith(document, "data-row-active", null)[1];
      if (!r) return false;
      r.setAttribute("aria-selected", "true");
      return true;
    }
    case "two-selected": {
      const rs = rowsWith(document, "data-row-selectable", "true");
      if (rs.length < 2) return false;
      rs[0].setAttribute("aria-selected", "true");
      rs[1].setAttribute("aria-selected", "true");
      return true;
    }
    case "toggle-neighbour":
      hook(window, document, "click", (e) => {
        const me = e as MouseEvent;
        if (!isBox(e) || me.shiftKey) return;
        const n = sibling(document, e.target as Element, 1);
        if (n) press(window, n, {});
      });
      return true;
    case "extend-far":
      hook(window, document, "click", (e) => {
        if (!isBox(e) || !(e as MouseEvent).shiftKey) return;
        const n = sibling(document, e.target as Element, 6) ?? sibling(document, e.target as Element, -6);
        if (n && n.getAttribute("aria-checked") !== "true") press(window, n, { ctrlKey: true });
      });
      return true;
    case "tick-gap":
      hook(window, document, "click", (e) => {
        if (!isBox(e) || !(e as MouseEvent).shiftKey) return;
        for (const k of [-1, 1]) {
          const n = sibling(document, e.target as Element, k);
          if (n && n.getAttribute("aria-checked") === "true") {
            press(window, n, { ctrlKey: true });
            return;
          }
        }
      });
      return true;
    case "drop-earlier-tick":
      // A Shift-click on a checkbox also unticks another ticked row of its level.
      hook(window, document, "click", (e) => {
        if (!isBox(e) || !(e as MouseEvent).shiftKey) return;
        const target = e.target as Element;
        const other = boxes(document, target.closest('[data-grid-part="root"]')).find(
          (b) => b !== target && b.getAttribute("aria-checked") === "true",
        );
        if (other) press(window, other, { ctrlKey: true });
      });
      return true;
    case "level-leak":
      hook(window, document, "click", (e) => {
        if (!isBox(e)) return;
        const mine = (e.target as Element).closest('[data-grid-part="root"]');
        const other = boxes(document).find((b) => b.closest('[data-grid-part="root"]') !== mine);
        if (other) press(window, other, { ctrlKey: true });
      });
      return true;
    case "shift-key-far":
      hook(window, document, "keydown", (e) => {
        const k = e as KeyboardEvent;
        if (!k.shiftKey || k.key.indexOf("Arrow") !== 0) return;
        const all = boxes(document);
        const b = all[all.length - 1];
        if (b) press(window, b, { ctrlKey: true });
      });
      return true;
    case "filter-tick":
      hook(window, document, "input", (e) => {
        if (!(e.target instanceof Element) || e.target.getAttribute("data-testid") !== "fixture-filter") return;
        const b = boxes(document)[0];
        if (b) press(window, b, {});
      });
      return true;
    case "list-gap":
      hook(window, document, "click", (e) => {
        const t = e.target;
        if (!(e as MouseEvent).shiftKey || !(t instanceof Element) || t.matches(BOX)) return;
        const row = t.closest('[data-grid-part="row"]');
        const box = row ? row.querySelector(BOX) : null;
        if (!box) return;
        for (const k of [-1, 1]) {
          const n = sibling(document, box, k);
          if (n && n.getAttribute("aria-checked") === "true") {
            press(window, n, { ctrlKey: true });
            return;
          }
        }
      });
      return true;
    case "sort-drop":
      hook(window, document, "click", (e) => {
        if (!(e.target instanceof Element) || !e.target.closest('[data-grid-part="header-cell"]')) return;
        const b = boxes(document).find((x) => x.getAttribute("aria-checked") === "true");
        if (b) press(window, b, {});
      });
      return true;
    default:
      return false;
  }
});

export const rsBrokenActions = weighted([
  [400, rowSelectionActions],
  [10, actions(() => [breakPage()])],
]);
