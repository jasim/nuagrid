// Scratch spec: breaks row activation on purpose, one way per run, to show
// each rule in properties/row-activated.ts can fail. The grid's source is
// unchanged: the `ra-break` custom action installs, once per document (and
// once per runtime for the `rowActivated` subscription), a page-side
// listener that adds a wrong side effect to a real gesture through the
// grid's public API, or swallows the gesture before the grid sees it. The
// break is chosen by the `break` URL parameter, which the fixture ignores;
// an unknown mode is a miss.
//
//   node scripts/property.mjs test spec/scratch/row-activated-broken.ts "?interaction=<preset>&shape=flat&rows=40&break=<mode>" --port 4730 --time-limit 2m
//
// Mode, the rule it must fail, and the preset to run it under:
//
//   checkbox-activates  activationFromConfiguredGesture   CELL_GRID_WITH_ROW_CLICK_ACTIVATION
//   enter-activates     activationFromConfiguredGesture   CELL_GRID_WITH_ROW_CLICK_ACTIVATION
//   cursor-away         activationCarriesActiveRow        CELL_GRID_WITH_ROW_CLICK_ACTIVATION or ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION
//   swallow-click       configuredGestureActivates        CELL_GRID_WITH_ROW_CLICK_ACTIVATION
//   swallow-enter       configuredGestureActivates        ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION
//   swallow-dblclick    configuredGestureActivates        ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION
//
// - `activationOnlyWhenConfigured` has no mode here. The grid never emits
//   `rowActivated` without an `activation` in its configuration and no public
//   API can make it (the runtime's `emit` is private to its drafts module), so
//   the only real break is a fault in the grid: the `activation-unconfigured`
//   mutant in scratch/tree-grouped-mutants.mjs (run on `spec/row-activated.ts`
//   under a preset with an active row and no activation). An earlier
//   `hide-activation` mode here swapped the page's debug bridge for a copy
//   that left the activation out of the configuration: it faked the bridge,
//   not the grid, and is removed.
// - `checkbox-activates`: a plain click on a row's selection checkbox also
//   calls `controllerFor(runtime, path).handleRowPointer(row, click)`, so
//   the row activates after a checkbox click (ruling 27 broken).
// - `enter-activates`: a plain Enter on a cell-grid level also calls
//   `handleRowPointer(cursor row, click)`: an event after Enter under the
//   click preset.
// - `cursor-away`: a `rowActivated` subscriber moves the cursor to another
//   row of the level (`cursorManagerFor(runtime)`), so the event no longer
//   names the cursor's row.
// - `swallow-*`: a capture listener on the document stops the `click` on a
//   data cell, the `dblclick` on a data cell, or the Enter on a level root
//   before the grid sees it; the press still moves the cursor, so the
//   gesture is judged and produces no event.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction } from "../lib/custom.ts";
import { SEL } from "../lib/dom.ts";
import columnsJson from "../../shared/columns.json";
import { rowActivatedActions } from "../row-activated.ts";
export { noActionErrors } from "../lib/formulas.ts";
export {
  activationOnlyWhenConfigured, activationFromConfiguredGesture, activationCarriesActiveRow, configuredGestureActivates,
} from "../properties/row-activated.ts";

const SELECT_COL = columnsJson.rowSelectionColumn;
const BOX = '[data-col-id="' + SELECT_COL + '"] [role="checkbox"]';

/* eslint-disable @typescript-eslint/no-explicit-any */
type W = Window & { __raBreak?: string; __raHooked?: WeakSet<object> };

const PLAIN = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };

function host(window: Window): any {
  return (window as any).__nuagridHost;
}

/** Calls the row's `handleRowPointer` with a plain click, as a row's own click does. */
function clickRow(window: Window, path: string, rowId: string): void {
  const h = host(window);
  const rt = h ? h.runtime() : null;
  if (!rt) return;
  h.controllerFor(rt, path).handleRowPointer(rowId, { gesture: "click", button: 0, ...PLAIN });
}

function rowOf(el: Element): { path: string; rowId: string } | null {
  const row = el.closest(SEL.row);
  const root = el.closest(SEL.root);
  const rowId = row ? row.getAttribute("data-row-id") : null;
  return row && root && rowId ? { path: root.getAttribute("data-grid-path") ?? "", rowId } : null;
}

/** A data cell outside the row-selection column. */
function isDataCell(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return false;
  const c = t.closest(SEL.cell);
  return !!c && c.getAttribute("data-col-id") !== SELECT_COL;
}

/** Installs the mode's document listener once per document. */
function once(window: Window, mode: string, install: () => void): void {
  const w = window as W;
  if (w.__raBreak === mode) return;
  w.__raBreak = mode;
  install();
}

/** Moves the cursor of `path` to a displayed data row other than `rowId`. */
function moveAway(window: Window, path: string, rowId: string): void {
  const h = host(window);
  const rt = h ? h.runtime() : null;
  const bridge = (window as any).__nuagridDebug;
  if (!rt || !bridge) return;
  const level = bridge.levels().find((l: any) => l.path === path);
  const other = level ? level.rows.find((r: any) => r.kind === "data" && r.id !== rowId) : null;
  if (!other) return;
  const cursors = h.cursorManagerFor(rt);
  if (rt.interaction.mode === "row-list") {
    cursors.moveRowCursorTo({ path, rowId: other.id });
  } else {
    const c = cursors.currentCellCursor();
    if (c) cursors.moveCellCursorTo({ path, rowId: other.id, colId: c.colId });
  }
}

const breakPage = customAction("ra-break", (document, window) => {
  const mode = new URLSearchParams(window.location.search).get("break") || "";
  switch (mode) {
    case "checkbox-activates":
      once(window, mode, () => document.addEventListener("click", (e) => {
        const t = e.target;
        if (!(t instanceof Element) || !t.closest(BOX)) return;
        const r = rowOf(t);
        if (r) queueMicrotask(() => clickRow(window, r.path, r.rowId));
      }, true));
      return true;
    case "enter-activates":
      once(window, mode, () => document.addEventListener("keydown", (e) => {
        const k = e as KeyboardEvent;
        const t = k.target;
        if (k.key !== "Enter" || k.shiftKey || k.ctrlKey || k.metaKey || k.altKey || !(t instanceof Element) || !t.matches(SEL.root)) return;
        const h = host(window);
        const rt = h ? h.runtime() : null;
        const c = rt ? h.cursorManagerFor(rt).currentCellCursor() : null;
        if (c) queueMicrotask(() => clickRow(window, c.path, c.rowId));
      }, true));
      return true;
    case "cursor-away": {
      const h = host(window);
      const rt = h ? h.runtime() : null;
      if (!rt) return false;
      const w = window as W;
      w.__raHooked = w.__raHooked ?? new WeakSet();
      if (w.__raHooked.has(rt)) return true;
      w.__raHooked.add(rt);
      rt.on("rowActivated", (e: any) => {
        const path = e.activeRow.level.path, rowId = e.activeRow.row.id;
        queueMicrotask(() => moveAway(window, path, rowId));
      });
      return true;
    }
    case "swallow-click":
    case "swallow-dblclick": {
      const type = mode === "swallow-click" ? "click" : "dblclick";
      once(window, mode, () => document.addEventListener(type, (e) => {
        if (isDataCell(e.target)) e.stopPropagation();
      }, true));
      return true;
    }
    case "swallow-enter":
      once(window, mode, () => document.addEventListener("keydown", (e) => {
        const t = e.target;
        if ((e as KeyboardEvent).key === "Enter" && t instanceof Element && t.matches(SEL.root)) e.stopPropagation();
      }, true));
      return true;
    default:
      return false;
  }
});
/* eslint-enable @typescript-eslint/no-explicit-any */

export const raBrokenActions = weighted([
  [400, rowActivatedActions],
  [10, actions(() => [breakPage()])],
]);
