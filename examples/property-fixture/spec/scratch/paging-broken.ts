// Breaks the paged page on purpose, one way per run, to show each paging
// rule catches its failure. Test code only, chosen by `break=<mode>` in the
// URL (the test page ignores the parameter). The grid's code is not touched:
// each mode changes what is on screen (a `MutationObserver` that rewrites
// the grid's DOM after every render, so the change is in place before each
// capture) or what reaches the page (a capture-phase listener that swallows
// a key or a click). Only `probe` breaks the rules' own reader.
//
//   node scripts/property.mjs test spec/scratch/paging-broken.ts "?source=rest&pageSize=20&rows=200&break=rows" --port 4750 --time-limit 1m --keep-going
//
// | break=      | URL extras                 | What the page does wrong              | Expected to fail          |
// | rows        |                            | page 1 shows a row the server never   | pageShowsFetchedRows      |
// |             |                            | returned in place of its third row    |                           |
// | walk        |                            | from its second visit on, page 1      | pageWalkShowsEveryRowOnce |
// |             |                            | shows its first two rows swapped      |                           |
// | cursor      |                            | on odd pages the cursor shows one     | pageTurnCursor            |
// |             |                            | column right of where it is           |                           |
// | range       |                            | odd pages show a range cell           | pageTurnDropsRange        |
// | selection   |                            | odd pages show their third row        | pageTurnSelectsNothingNew |
// |             |                            | selected                              |                           |
// | noboundary  | &boundary=1                | Up and Down never reach the grid on   | boundaryKeyRequestsLoad   |
// |             |                            | a page's first and last rows          |                           |
// | noband      | &latency=100&failRate=0.5  | the error band never says `error`,    | pageFailureShown          |
// |             |                            | and Retry does nothing                |                           |
// | noretry     | &latency=100&failRate=0.5  | Retry does nothing                    | pageRetryRecovers         |
// | values      |                            | page 1's third row shows another name | pageValuesMatchServer     |
// | probe       |                            | the paging probe throws               | pagingExtractorOk         |
//
// `rows` and `walk` also fail other rules that read the same rows (a stray or
// swapped row is also not what the server returned).
import { extract, weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, filter, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy } from "../lib/actions.ts";
import { headerClicks, wordFilter } from "../lib/09-extra.ts";
import {
  boundaryKeys, edgeJumps, pageButtons, pageTurnKeepFocus, retryClicks, whenRootIdle,
} from "../lib/paging-actions.ts";

export { noActionErrors } from "../lib/formulas.ts";
export {
  pageShowsFetchedRows, pageWalkShowsEveryRowOnce, pageTurnCursor, pageTurnDropsRange, pageTurnSelectsNothingNew,
  boundaryKeyRequestsLoad, pageFailureShown, pageRetryRecovers, pageValuesMatchServer, pagingExtractorOk,
} from "../properties/paging.ts";

const ROOT = '[data-grid-part="root"][data-grid-path="items"]';
const DATA_ROW = '[data-grid-part="row"][data-row-kind="data"]';
const CELL = '[data-grid-part="cell"]';

const sabotage = extract((state) => {
  const w = state.window as unknown as Record<string, any>;
  const doc = state.document;
  const mode = new URLSearchParams(state.window.location.search).get("break") ?? "";
  if (w.__pagingBroken || !w.__nuagridFixturePaging || !doc.body) return mode;
  w.__pagingBroken = true;
  const probe = w.__nuagridFixturePaging as Record<string, any>;
  const page = (): number => {
    try {
      return (probe.pager() as { page: number } | null)?.page ?? 0;
    } catch {
      return 0;
    }
  };
  const rowsOf = (): HTMLElement[] => {
    const root = doc.querySelector(ROOT);
    return root ? Array.from(root.querySelectorAll<HTMLElement>(DATA_ROW)).filter((r) => r.closest(ROOT) === root) : [];
  };
  const setAttr = (el: Element | null | undefined, name: string, value: string) => {
    if (el && el.getAttribute(name) !== value) el.setAttribute(name, value);
  };
  // Rewrites the DOM after every change, before the next capture.
  const everyRender = (apply: () => void) => {
    const MO = (state.window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver;
    new MO(apply).observe(doc.body, { subtree: true, childList: true, attributes: true, characterData: true });
    apply();
  };
  const swallow = (type: string, when: (e: Event) => boolean) => {
    doc.addEventListener(type, (e) => {
      if (when(e)) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }, true);
  };
  const isRetry = (e: Event) => {
    const t = e.target as Element | null;
    return !!t && typeof t.closest === "function" && !!t.closest('[data-grid-part="level-status-retry"]');
  };

  switch (mode) {
    case "rows":
      everyRender(() => { if (page() === 1) setAttr(rowsOf()[2], "data-row-id", "items#data#x-stray"); });
      break;
    case "walk": {
      let visits = 0;
      let before = -1;
      everyRender(() => {
        const now = page();
        if (now === 1 && before !== 1) visits += 1;
        before = now;
        const rows = rowsOf();
        if (now !== 1 || visits < 2 || rows.length < 2) return;
        const a = rows[0].getAttribute("data-row-id") ?? "";
        const b = rows[1].getAttribute("data-row-id") ?? "";
        // Swap once per render: a row already swapped is left alone.
        if (!rows[0].hasAttribute("data-broken")) {
          rows[0].setAttribute("data-broken", "1");
          rows[1].setAttribute("data-broken", "1");
          rows[0].setAttribute("data-row-id", b);
          rows[1].setAttribute("data-row-id", a);
        }
      });
      break;
    }
    case "cursor":
      everyRender(() => {
        if (page() % 2 === 0) return;
        const focus = doc.querySelector(ROOT + " " + CELL + '[data-cell-status="focus"]');
        const right = focus?.nextElementSibling;
        if (focus && right && right.matches(CELL)) {
          focus.removeAttribute("data-cell-status");
          setAttr(right, "data-cell-status", "focus");
        }
      });
      break;
    case "range":
      everyRender(() => {
        if (page() % 2 === 0) return;
        setAttr(rowsOf()[3]?.querySelector(CELL + '[data-cell-status="none"]'), "data-cell-status", "in-selection");
      });
      break;
    case "selection":
      everyRender(() => { if (page() % 2 === 1) setAttr(rowsOf()[2], "aria-selected", "true"); });
      break;
    case "noboundary":
      swallow("keydown", (e) => {
        const k = (e as KeyboardEvent).key;
        if (k !== "ArrowDown" && k !== "ArrowUp") return false;
        const rows = rowsOf();
        const row = doc.querySelector(ROOT + " " + CELL + '[data-cell-status="focus"]')?.closest(DATA_ROW);
        return !!row && (row === rows[0] || row === rows[rows.length - 1]);
      });
      break;
    case "noband":
      everyRender(() => {
        for (const b of Array.from(doc.querySelectorAll('[data-grid-part="level-status"][data-grid-status="error"]'))) {
          b.setAttribute("data-grid-status", "hidden");
        }
      });
      swallow("click", isRetry);
      break;
    case "noretry":
      swallow("click", isRetry);
      break;
    case "values":
      everyRender(() => {
        if (page() !== 1) return;
        const cell = rowsOf()[2]?.querySelector(CELL + '[data-col-id="name"]');
        if (cell && cell.textContent !== "not the stored name") cell.textContent = "not the stored name";
      });
      break;
    case "probe":
      probe.pager = () => { throw new Error("probe broken on purpose"); };
      break;
  }
  return mode;
});
void sabotage;

export const brokenPagingActions = weighted([
  [10, wait],
  [600, waitWhileBusy],
  [120, whenRootIdle(pageButtons)],
  [120, whenRootIdle(pageTurnKeepFocus)],
  [200, boundaryKeys],
  [40, edgeJumps],
  [120, plainKeys],
  [20, typeToEdit],
  [60, typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" })],
  [100, cellClicks],
  [80, retryClicks],
  [25, whenRootIdle(headerClicks)],
  [8, whenRootIdle(filter)],
  [12, whenRootIdle(wordFilter)],
]);
