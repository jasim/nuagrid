// Action generators for the row-selection rules (properties/row-selection.ts).
//
// - `checkboxClicks`: a press and click on a row's selection checkbox, plain
//   or with Shift, Ctrl or Meta (`select:checkbox`,
//   `select:shift-checkbox`, `select:ctrl-checkbox`,
//   `select:meta-checkbox`, arguments `path, rowId`). Bombadil's `Click`
//   has no modifier field, and `controlClicks`' `row-select` target is the
//   checkbox's 1×1 hidden input, which a real click at its point does not
//   reach. The arguments name the row, so a rule knows which row was hit.
// - `selectionKeys`: the chords that act on row selection while focus is
//   in a grid root: Shift+Space, and Shift (or Ctrl/Meta+Shift) with the
//   vertical arrows, Home, End and the Page keys.
//
// Row-list clicks with modifiers reuse `modifiedCellClicks` (actions.ts):
// the press on a cell bubbles to the row, which owns the gesture there.
//
// Generators run in Boa (no DOM); handlers run in the page.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { rs, type Rs } from "../extract/row-selection.ts";
import { customAction } from "./custom.ts";
import { chord } from "./keys.ts";
import { cellsOfRow, colIdOf, levelRoots, pathOf, rowsOfLevel } from "./dom.ts";
import columnsJson from "../../shared/columns.json";

type Gen = ActionGenerator<ActionTemplate>;

const SELECT_COL = columnsJson.rowSelectionColumn;
/** Checkbox targets per level and modifier: every k-th row, plus selected and active rows. */
const PER_LEVEL = 8;

type Mods = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };
const NONE: Mods = { shiftKey: false, ctrlKey: false, metaKey: false };
export const CHECKBOX_MODS: Record<string, Mods> = {
  "": NONE,
  shift: { ...NONE, shiftKey: true },
  ctrl: { ...NONE, ctrlKey: true },
  meta: { ...NONE, metaKey: true },
};

/** Action name of a checkbox click with modifier `m` ("" for none). */
export function checkboxActionName(m: string): string {
  return m === "" ? "select:checkbox" : "select:" + m + "-checkbox";
}

function press(window: Window, el: Element, mods: Mods): void {
  const ME = (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;
  const r = el.getBoundingClientRect();
  for (const type of ["mousedown", "mouseup", "click"]) {
    el.dispatchEvent(new ME(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === "mousedown" ? 1 : 0,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, ...mods,
    }));
  }
}

function checkboxOf(document: Document, path: string, rowId: string): HTMLElement | null {
  for (const root of levelRoots(document)) {
    if (pathOf(root) !== path) continue;
    for (const row of rowsOfLevel(root)) {
      if (row.getAttribute("data-row-id") !== rowId) continue;
      const cell = cellsOfRow(row).find((c) => colIdOf(c) === SELECT_COL);
      return cell ? cell.querySelector<HTMLElement>('[role="checkbox"]') : null;
    }
  }
  return null;
}

const checkboxAction: Record<string, (path: string, rowId: string) => ActionTemplate> = {};
for (const m of Object.keys(CHECKBOX_MODS)) {
  checkboxAction[m] = customAction(checkboxActionName(m), (document, window, path: string, rowId: string) => {
    const box = checkboxOf(document, path, rowId);
    if (!box) return false;
    press(window, box, CHECKBOX_MODS[m]);
    return true;
  });
}

function cur(): Rs {
  return rs.current as unknown as Rs;
}

/** Row ids with a checkbox, per level, sampled. */
function checkboxRows(): Array<{ path: string; rowId: string }> {
  const x = cur();
  const out: Array<{ path: string; rowId: string }> = [];
  if (!x || !x.ready) return out;
  for (const path of Object.keys(x.levels)) {
    const lines = x.levels[path].rows === "" ? [] : x.levels[path].rows.split("\n");
    const withBox = lines.map((l) => l.split("\t")).filter((f) => (f[1] || "").indexOf("x") >= 0);
    const k = Math.max(1, Math.ceil(withBox.length / PER_LEVEL));
    const picked: Record<string, boolean> = {};
    withBox.forEach((f, i) => {
      const flags = f[1] || "";
      if (i % k === 0 || flags.indexOf("S") >= 0 || flags.indexOf("a") >= 0) picked[f[0]] = true;
    });
    // Neighbours of selected rows, so ranges and toggles land next to each other.
    withBox.forEach((f, i) => {
      if ((f[1] || "").indexOf("S") < 0) return;
      if (withBox[i - 1]) picked[withBox[i - 1][0]] = true;
      if (withBox[i + 1]) picked[withBox[i + 1][0]] = true;
    });
    for (const id of Object.keys(picked).slice(0, PER_LEVEL * 3)) out.push({ path, rowId: id });
  }
  return out;
}

/** Checkbox clicks with the given modifiers ("" is a plain click). */
export function checkboxClicks(mods: Array<"" | "shift" | "ctrl" | "meta">): Gen {
  return actions(() => {
    const out: ActionTemplate[] = [];
    for (const t of checkboxRows()) for (const m of mods) out.push(checkboxAction[m](t.path, t.rowId));
    return out;
  });
}

const SELECTION_CHORDS = [
  "Shift+Space",
  "Shift+ArrowUp", "Shift+ArrowDown", "Shift+Home", "Shift+End", "Shift+PageUp", "Shift+PageDown",
  "Ctrl+Shift+ArrowUp", "Ctrl+Shift+ArrowDown", "Meta+Shift+ArrowUp", "Meta+Shift+ArrowDown",
];

/** The row-selection chords, while a grid root holds DOM focus. */
export const selectionKeys: Gen = actions(() => {
  const x = cur();
  return x && x.focusPath !== null ? SELECTION_CHORDS.map((n) => chord(n)) : [];
});
