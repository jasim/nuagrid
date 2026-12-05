// Actions for the column-type rules (properties/column-types.ts): opening
// and driving the select and lookup editors (open, type a search, arrows,
// Enter, Tab, Shift+Tab, Escape), toggling the boolean (Space, Enter, a
// letter, a double click), entering dates in the date editor (valid and
// invalid), and pasting entry labels, values, disabled and shared labels and
// dates on those columns. Each generator offers actions only where they
// apply: on a cursor in one of those columns, or in an open editor of the
// matching kind.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { cursor, editor, focus } from "../extract/core.ts";
import { colx, type Colx } from "../extract/column-types.ts";
import { customAction } from "./custom.ts";
import { chord, press } from "./keys.ts";
import { SEL, testIdFingerprint } from "./dom.ts";
import { pasteText } from "./actions.ts";
import texts from "./column-texts.json";
import columnsJson from "../../shared/columns.json";
import extendedJson from "../../shared/extended-columns.json";
import { WIDE_COLUMNS } from "./values.ts";

type Gen = ActionGenerator<ActionTemplate>;

const KIND: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const c of columnsJson.levels.items.columns) out[c.id] = c.kind;
  for (const c of extendedJson.columns) out[c.id] = c.kind;
  for (const [id, kind] of WIDE_COLUMNS) out[id] = kind;
  return out;
})();

const CHOICE = ["select", "lookupValue", "foreignKey"];
const TYPED = CHOICE.concat(["boolean", "date"]);

/** The kind of the column holding the cell cursor in the focused level, or null. */
function cursorKind(): string | null {
  const f = focus.current as { kind?: string; path?: string | null } | null;
  const c = cursor.current as { cells?: Array<{ path: string; colId: string | null; status: string | null }> } | null;
  if (!f || f.kind !== "grid" || !c || !c.cells) return null;
  const cell = c.cells.find((x) => x.path === f.path && x.status === "focus");
  return cell && cell.colId ? KIND[cell.colId] || null : null;
}

function editorKind(): string | null {
  const f = focus.current as { kind?: string } | null;
  if (!f || f.kind !== "editor") return null;
  const e = editor.current as { kind?: string | null } | null;
  return (e && e.kind) || null;
}

/**
 * On a choice cell: Enter or a letter opens its editor (a letter seeds the
 * search). On a boolean cell: Space, Enter and a letter toggle it.
 */
export const openOrToggle: Gen = actions(() => {
  const k = cursorKind();
  if (k === "boolean") return [press("Space"), press("Enter"), press(65 + 23 /* x */)];
  if (k && CHOICE.indexOf(k) >= 0) return [press("Enter"), press(65 + 10 /* k */), press(65 + 14 /* o */), press(65 + 19 /* t */)];
  if (k === "date") return [press("Enter")];
  return [];
});

/** In an open select or lookup editor: move, choose, commit, cancel, search, wait for a search. */
export const comboboxKeys: Gen = weighted([
  [6, actions(() => (editorKind() === "combobox" ? [press("ArrowDown"), press("ArrowUp")] : []))],
  [3, actions(() => (editorKind() === "combobox" ? [press("Enter"), press("Tab"), chord("Shift+Tab"), press("Escape")] : []))],
  [3, actions(() => (editorKind() === "combobox" ? texts.search.map((t): ActionTemplate => ({ TypeText: { text: { Regexp: t } } })) : []))],
  [1, actions(() => (editorKind() === "combobox" ? [press("Backspace"), "Wait"] : []))],
]);

/**
 * `date:set(value)`: sets the focused date editor's input through the native
 * value setter and fires `input`, as the browser does when a date is picked.
 * The browser keeps only a valid date, so an invalid one leaves it empty.
 */
export const setDate = customAction("date:set", (document, window, value: string) => {
  const input = document.activeElement as HTMLInputElement | null;
  if (!input || input.tagName !== "INPUT" || input.type !== "date" || !input.closest(SEL.editorOverlay)) return false;
  const proto = (window as unknown as { HTMLInputElement: typeof HTMLInputElement }).HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  const E = (window as unknown as { Event: typeof Event }).Event;
  input.dispatchEvent(new E("input", { bubbles: true }));
  input.dispatchEvent(new E("change", { bubbles: true }));
  return true;
});

/** In an open date editor: set a value (valid or not), then Enter, Tab or Escape. */
export const dateEntry: Gen = actions(() => {
  if (editorKind() !== "date") return [];
  return texts.dates.map((d) => setDate(d)).concat([press("Enter"), press("Tab"), press("Escape")]);
});

/** Fixed paste texts, on a cursor in a date, select, boolean or lookup column. */
export const columnPaste: Gen = actions(() => {
  const k = cursorKind();
  return k && TYPED.indexOf(k) >= 0 ? texts.paste.map((t) => pasteText(t)) : [];
});

/** `DoubleClick` on visible boolean cells (testId `cell:<path>:done`). */
export const booleanDoubleClicks: Gen = actions(() => {
  const x = colx.current as unknown as Colx;
  return (x.doneTargets || []).map((line): ActionTemplate => {
    const f = line.split("\t");
    return { DoubleClick: { fingerprint: testIdFingerprint("div", "gridcell", "cell:" + f[2] + ":done"), point: { x: Number(f[0]), y: Number(f[1]) } } };
  });
});

/** All of the above, for runnable specs to give one weight. */
export const columnTypeActions: Gen = weighted([
  [6, openOrToggle],
  [8, comboboxKeys],
  [3, dateEntry],
  [3, columnPaste],
  [1, booleanDoubleClicks],
]);
