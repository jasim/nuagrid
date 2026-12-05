// Scratch run spec for the sort and filter rules. Kind: scratch (a narrow run
// spec plus deliberately broken variants).
//
// Without `break=` it is the spec the sort and filter rules were written
// against: the error checks and every sort and filter rule, with a mix that
// weights header clicks and filter terms up. The real runnable spec is
// spec/sort-filter.ts.
//
// With `break=<mode>` in the URL (the test page ignores the parameter) it
// proves a rule can fail. Most sort and filter rules read the grid's model
// (`__nuagridDebug.levels()` and `.interaction()`), not the DOM, so these
// modes FAKE THE ORACLE'S VIEW: they replace `window.__nuagridDebug` (the
// page freezes it, so its functions cannot be reassigned in place) with a
// frozen copy whose `levels()` or `interaction()` returns a model with one
// wrong behaviour in it, as a grid with that bug would report. The two header
// and empty-message modes change the DOM instead. The grid's code is not
// touched. `sortFilterBreakInstalled` fails the run when the mode is unknown,
// when installing it throws, or when the replaced bridge does not read back.
//
//   node scripts/property.mjs test spec/scratch/08-sort-filter.ts "?shape=flat" --port 4708
//   node scripts/property.mjs test spec/scratch/08-sort-filter.ts "?shape=flat&break=unsorted" --port 4708 --time-limit 2m --keep-going
//
// | break=            | What the page does wrong                          | Expected to fail          |
// | unsorted          | sorted levels list their rows reversed            | sortedWithinSiblings      |
// | same-order        | a column sorted either way lists the same order   | sortDirectionReverses     |
// | drop-row          | a sorted level lacks its last data row            | sortIsPermutation         |
// | cursor-moves      | with a sort on, the cell cursor is on another row | identityKeptUnderSort     |
// | no-base-order     | after a sort, unsorted rows come rotated by one   | sortCycleRestoresBaseOrder|
// | header            | headers sorted ascending say `descending` (DOM)   | headerAgreesWithSort      |
// | ghost-row         | a filtered level shows a row never seen before    | filterIsSubset            |
// | lose-row-on-clear | after a filter was set, the unfiltered level      | filterRoundTrip           |
// |                   | lacks its last data row                           |                           |
// | empty-hidden      | the empty message is renamed away (DOM)           | filterEmptyResult         |
// | filter-cursor-col | with a filter on, the cursor is in another column | cursorKeptUnderFilter     |
// | filter-cursor-lost| with a filter on, no cursor is reported           | cursorOffFilteredRow      |
//
// `filter-cursor-lost` also fails `cursorKeptUnderFilter` (a cursor that
// stays on a surviving row must stay), and `same-order` may also fail
// `sortedWithinSiblings`. `filterIsSound` has its own proof, the grid-level
// mutant spec/scratch/08-filter-mutant.mjs.
import { always } from "@antithesishq/bombadil";
import { actions, extract, weighted } from "@antithesishq/bombadil/browser";
import words from "../../shared/words.json";
import {
  cellClicks, cellDoubleClicks, chords, controlClicks, copy, filter, fixtureClicks,
  headerShiftClick, page, paste, plainKeys, setFilter, typeInEditor, typeToEdit, wait, waitWhileBusy,
} from "../lib/actions.ts";
import { targets } from "../extract/core.ts";

export {
  noActionErrors,
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "../lib/formulas.ts";
export {
  sortedWithinSiblings,
  sortDirectionReverses,
  sortIsPermutation,
  sortCycleRestoresBaseOrder,
  identityKeptUnderSort,
  headerAgreesWithSort,
  filterIsSound,
  filterIsSubset,
  filterRoundTrip,
  filterEmptyResult,
  cursorKeptUnderFilter,
  cursorOffFilteredRow,
  sortFilterExtractorOk,
} from "../properties/sort-filter.ts";

type AnyLevel = { path: string; sort?: unknown[]; filter?: unknown; rows: Array<Record<string, any>>; [k: string]: unknown };

const MODES = [
  "unsorted", "same-order", "drop-row", "cursor-moves", "no-base-order", "header", "ghost-row",
  "lose-row-on-clear", "empty-hidden", "filter-cursor-col", "filter-cursor-lost",
];

/**
 * Installs the `break=` mode once per document. Returns the mode, "" without
 * one, or "error: ..." when the mode is unknown, its install threw, or the
 * replaced bridge does not read back.
 */
const sabotage = extract((state) => {
  const w = state.window as unknown as Record<string, any>;
  const doc = state.document;
  const mode = new URLSearchParams(state.window.location.search).get("break") ?? "";
  if (w.__sortFilterBroken !== undefined) return w.__sortFilterBroken as string;
  if (!mode) return "";
  if (MODES.indexOf(mode) < 0) {
    w.__sortFilterBroken = "error: unknown break " + mode;
    return w.__sortFilterBroken as string;
  }
  if (!w.__nuagridDebug || !doc.body) return mode;
  try {
    w.__sortFilterBroken = install(w, doc, mode);
  } catch (e) {
    w.__sortFilterBroken = "error: " + String(e);
  }
  return w.__sortFilterBroken as string;
});

/** The `break=` mode is known and installed (and keeps the extractor in the run). */
export const sortFilterBreakInstalled = always(() => {
  const s = sabotage.current as unknown;
  return typeof s !== "string" || s.indexOf("error") !== 0;
});

function install(w: Record<string, any>, doc: Document, mode: string): string {
  const real = w.__nuagridDebug as { levels(): AnyLevel[]; interaction(): Record<string, any> };
  const realLevels = real.levels.bind(real);
  const realInteraction = real.interaction.bind(real);
  const sorted = (l: AnyLevel) => Array.isArray(l.sort) && l.sort.length > 0;
  const filtered = (l: AnyLevel) => typeof l.filter === "string" && l.filter.trim() !== "";
  const withRows = (l: AnyLevel, rows: AnyLevel["rows"]): AnyLevel => ({ ...l, rows });
  const dropLastData = (rows: AnyLevel["rows"]) => {
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].kind === "data") return rows.slice(0, i).concat(rows.slice(i + 1));
    return rows;
  };
  let sortSeen = false;
  let filterSeen = false;
  const firstOrder = new Map<string, string[]>();
  // The page freezes the bridge (src/debug.ts): replace it with a frozen copy
  // carrying the broken function, then read the replacement back.
  const replaceBridge = (overrides: Record<string, unknown>): string => {
    const replaced = Object.freeze({ ...real, ...overrides });
    w.__nuagridDebug = replaced;
    return w.__nuagridDebug === replaced ? mode : "error: the page kept its own bridge";
  };
  const levelsBroken = (apply: (l: AnyLevel) => AnyLevel) =>
    replaceBridge({ levels: () => realLevels().map(apply) });
  const interactionBroken = (apply: (i: Record<string, any>, levels: AnyLevel[]) => Record<string, any>) =>
    replaceBridge({ interaction: () => apply(realInteraction(), realLevels()) });
  const everyRender = (apply: () => void): string => {
    const MO = (w as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver;
    new MO(apply).observe(doc.body, { subtree: true, childList: true, attributes: true });
    apply();
    return mode;
  };
  switch (mode) {
    case "unsorted":
      return levelsBroken((l) => (sorted(l) ? withRows(l, l.rows.slice().reverse()) : l));
    case "same-order":
      return levelsBroken((l) => {
        if (!Array.isArray(l.sort) || l.sort.length !== 1) return l;
        const col = String((l.sort[0] as { colId: string }).colId);
        const first = firstOrder.get(l.path + "/" + col);
        if (!first) {
          firstOrder.set(l.path + "/" + col, l.rows.map((r) => r.id as string));
          return l;
        }
        const at = (r: Record<string, any>) => { const i = first.indexOf(r.id); return i < 0 ? first.length : i; };
        return withRows(l, l.rows.map((r, i) => ({ r, i })).sort((a, b) => at(a.r) - at(b.r) || a.i - b.i).map((x) => x.r));
      });
    case "drop-row":
      return levelsBroken((l) => (sorted(l) ? withRows(l, dropLastData(l.rows)) : l));
    case "cursor-moves":
      return interactionBroken((i, levels) => {
        if (!i.cellCursor || !levels.some(sorted)) return i;
        return { ...i, cellCursor: { ...i.cellCursor, rowId: i.cellCursor.rowId + "~" } };
      });
    case "no-base-order":
      return levelsBroken((l) => {
        if (sorted(l)) sortSeen = true;
        if (!sortSeen || sorted(l) || filtered(l) || l.rows.length < 2) return l;
        return withRows(l, l.rows.slice(1).concat(l.rows.slice(0, 1)));
      });
    case "header":
      return everyRender(() => {
        for (const h of Array.from(doc.querySelectorAll('[data-grid-part="header-cell"][aria-sort="ascending"]'))) {
          h.setAttribute("aria-sort", "descending");
        }
      });
    case "ghost-row":
      return levelsBroken((l) => {
        const first = l.rows.find((r) => r.kind === "data");
        if (!filtered(l) || !first) return l;
        return withRows(l, l.rows.concat([{ ...first, id: l.path + "#data#ghost" }]));
      });
    case "lose-row-on-clear":
      return levelsBroken((l) => {
        if (filtered(l)) filterSeen = true;
        return filterSeen && !filtered(l) ? withRows(l, dropLastData(l.rows)) : l;
      });
    case "empty-hidden":
      return everyRender(() => {
        for (const e of Array.from(doc.querySelectorAll('[data-grid-part="level-empty"]'))) {
          e.setAttribute("data-grid-part", "level-empty-hidden");
        }
      });
    case "filter-cursor-col":
      return interactionBroken((i, levels) => {
        if (!i.cellCursor || !levels.some(filtered)) return i;
        return { ...i, cellCursor: { ...i.cellCursor, colId: i.cellCursor.colId + "~" } };
      });
    case "filter-cursor-lost":
      return interactionBroken((i, levels) => (levels.some(filtered) ? { ...i, cellCursor: null, rowCursor: null } : i));
  }
  return "error: no install for " + mode;
}

/** Filter terms drawn from the seeded words, plus no match and clear. */
const wordFilter = actions(() => {
  const t = targets.current as unknown as { fixture?: Array<{ testId: string }> };
  if (!t || !t.fixture || !t.fixture.some((f) => f.testId === "fixture-filter")) return [];
  return words.words.slice(0, 12).concat(["zzqx-no-match", "", "", ""]).map((w) => setFilter(w));
});

/** Plain header clicks only (controlClicks also has chevrons and checkboxes). */
const headerClicks = actions(() => {
  const t = targets.current as unknown as { headers?: Array<{ testId: string; x: number; y: number; sortable: boolean }> };
  return (t && t.headers ? t.headers : []).filter((h) => h.sortable).map((h) => ({
    Click: {
      fingerprint: { testId: h.testId, role: "columnheader", tag: "div", id: null, accessibleName: null, href: null, nameAttr: null, placeholder: null, inputType: null, textContent: null, structuralPath: null },
      point: { x: h.x, y: h.y },
    },
  }));
});

export const sortFilterActions = weighted([
  [10, wait],
  [300, waitWhileBusy],
  [250, plainKeys],
  [40, typeToEdit],
  [120, typeInEditor],
  [60, chords],
  [15, paste],
  [5, copy],
  [120, cellClicks],
  [10, cellDoubleClicks],
  [40, controlClicks],
  [60, headerClicks],
  [40, headerShiftClick],
  [30, filter],
  [50, wordFilter],
  [3, fixtureClicks],
  [2, page],
]);
