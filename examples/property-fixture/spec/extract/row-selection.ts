// Reader for the row-selection rules (spec/properties/row-selection.ts): one
// cell, `rs`.
//
// Same rules as extract/core.ts: never throws (errors go to the action log
// and the "not ready" value is returned), digests not dumps, page-side state
// is idempotent.
//
// Everything is read from what the grid renders for real users: the row's
// `aria-selected`, `data-row-selectable` and `data-row-active`, and whether
// the row's checkbox (`role="checkbox"` in the `__row_selection` column) is
// present and disabled. Nothing is read from the bridge; the bridge
// is compared with the screen by `rowSelectionMatchesBridge`.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, cellsOfRow, colIdOf, levelRoots, pathOf } from "../lib/dom.ts";
import { levelRows } from "./core.ts";
import columnsJson from "../../shared/columns.json";

/**
 * One level on screen. `rows` is every rendered row of the level in DOM
 * order, one line per row: `<rowId>\t<flags>`, where flags is a string of
 * letters:
 *
 * - `s`: `data-row-selectable="true"`
 * - `S`: `aria-selected="true"`
 * - `a`: `data-row-active="true"`
 * - `x`: the row has a row-selection checkbox
 * - `d`: the checkbox is disabled
 *
 * The checkbox's tick is not read: it and `aria-selected` come from the
 * same value in the grid, so comparing them would test nothing.
 */
export type RsLevel = { rows: string };

/**
 * The mounted runtime's live `selectedRows` configuration, read through the
 * host handle (`window.__nuagridHost.runtime().interaction`, the public
 * runtime): `kind` "none" or "enabled", and for "enabled" the `mode`
 * ("single" or "multi") and `sync` ("independent" or "follows-active-row").
 * `kind` is "unknown" when no runtime is mounted; no rule applies then.
 */
export type RsSelection = { kind: string; mode: string | null; sync: string | null };

export type Rs = {
  ready: boolean;
  /** The `interaction` URL parameter; used only for gestures one preset's documentation defines. */
  preset: string;
  sel: RsSelection;
  /** "cell" or "row", from the `interaction` URL parameter. */
  mode: "cell" | "row";
  /** Path of the level root that holds DOM focus, or null. */
  focusPath: string | null;
  levels: Record<string, RsLevel>;
};

const UNKNOWN: RsSelection = { kind: "unknown", mode: null, sync: null };
const NOT_READY: Rs = { ready: false, preset: "", sel: UNKNOWN, mode: "cell", focusPath: null, levels: {} };

/* eslint-disable @typescript-eslint/no-explicit-any */
function selectionConfig(window: Window): RsSelection {
  try {
    const h = (window as any).__nuagridHost;
    const rt = h ? h.runtime() : null;
    const c = rt && rt.interaction ? rt.interaction.selectedRows : null;
    if (!c || typeof c.kind !== "string") return UNKNOWN;
    if (c.kind !== "enabled") return { kind: c.kind, mode: null, sync: null };
    return { kind: "enabled", mode: String(c.mode), sync: c.sync && typeof c.sync.kind === "string" ? c.sync.kind : null };
  } catch {
    return UNKNOWN;
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const SELECT_COL = columnsJson.rowSelectionColumn;

export const rs = extract((state: State): JSON => {
  try {
    return compute(state) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor rs: " + String(e));
    } catch {
      // nothing left to do
    }
    return NOT_READY as unknown as JSON;
  }
});

function compute(state: State): Rs {
  const { document, window } = state;
  if (!document.body) return NOT_READY;
  const params = new URLSearchParams(window.location.search);
  const preset = params.get("interaction") || "CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION";
  const mode: "cell" | "row" = preset.indexOf("ROW_") === 0 ? "row" : "cell";

  const roots = levelRoots(document);
  const levels: Record<string, RsLevel> = {};
  for (const root of roots) {
    const path = pathOf(root);
    const lines: string[] = [];
    for (const row of levelRows(window, root)) {
      let flags = "";
      if (row.getAttribute("data-row-selectable") === "true") flags += "s";
      if (row.getAttribute("aria-selected") === "true") flags += "S";
      if (row.getAttribute("data-row-active") === "true") flags += "a";
      const cell = cellsOfRow(row).find((c) => colIdOf(c) === SELECT_COL);
      const box = cell ? cell.querySelector('[role="checkbox"]') : null;
      if (box) {
        flags += "x";
        if ((box as HTMLButtonElement).disabled || box.getAttribute("aria-disabled") === "true") flags += "d";
      }
      lines.push((row.getAttribute("data-row-id") ?? "") + "\t" + flags);
    }
    levels[path] = { rows: lines.join("\n") };
  }

  const a = document.activeElement;
  const focusPath = a && a.matches(SEL.root) ? pathOf(a) : null;

  return { ready: roots.length > 0, preset, sel: selectionConfig(window), mode, focusPath, levels };
}
