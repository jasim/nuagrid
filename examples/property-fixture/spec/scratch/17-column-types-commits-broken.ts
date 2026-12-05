// Breaks the page in ways a rule that only forbids wrong writes cannot see,
// to show the column-type rules also catch writes that should happen and do
// not, and writes aimed at the wrong cell. Test code only: the grid is not
// touched. Page-side capture listeners, installed by an extractor on the
// first state, turn the user's input into other input the grid then acts on
// for real:
//
// - In an open select or lookup editor, Enter with an option highlighted
//   and Shift+Tab become Escape: the choice is cancelled, the cell keeps its
//   value.
// - A double click on a boolean cell is sent to the boolean cell of the row
//   below instead.
// - A paste has its text rewritten before the grid sees it: "ann" becomes
//   "zed" (no such owner, so the cell is left alone), and "3\tno" gains a
//   third field "bob" (written to the column after the block).
//
//   node scripts/property.mjs test spec/scratch/17-column-types-commits-broken.ts "?shape=flat&columns=extended" --port 4740 --time-limit 3m --keep-going
//
// Expected: `comboboxEnterNeedsChoice`, `comboboxTabCommitsChoice`,
// `booleanToggleFlipsOneCell`, `pasteMatchesChoices` and
// `pasteWritesOnlyItsBlock` fail.
import { extract, weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, plainKeys, wait } from "../lib/actions.ts";
import { columnTypeActions } from "../lib/column-types-actions.ts";

export { noActionErrors } from "../lib/formulas.ts";
export {
  pasteMatchesChoices, pasteWritesOnlyItsBlock, booleanToggleFlipsOneCell,
  comboboxTabCommitsChoice, comboboxEnterNeedsChoice,
} from "../properties/column-types.ts";

const brokenInput = extract((state) => {
  const w = state.window as unknown as Window & { __columnCommitsBroken?: boolean };
  if (w.__columnCommitsBroken) return true;
  w.__columnCommitsBroken = true;
  const doc = state.document;
  const KE = (w as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
  const ME = (w as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;
  const synthetic = new WeakSet<Event>();

  doc.addEventListener("keydown", (e) => {
    if (synthetic.has(e)) return;
    const t = e.target as HTMLElement | null;
    if (!t || t.getAttribute("role") !== "combobox") return;
    const highlighted = doc.querySelector('[role="option"][data-highlighted]') !== null;
    if (!((e.key === "Enter" && highlighted) || (e.key === "Tab" && e.shiftKey))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const esc = new KE("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true });
    synthetic.add(esc);
    t.dispatchEvent(esc);
  }, true);

  // Bombadil's double click is mousedown, mouseup, click, mousedown,
  // mouseup, click, dblclick at one point; the grid toggles on dblclick.
  doc.addEventListener("dblclick", (e) => {
    if (synthetic.has(e)) return;
    const cell = (e.target as HTMLElement | null)?.closest('[data-grid-part="cell"][data-col-id="done"]');
    const row = cell?.closest('[data-grid-part="row"]');
    let below = row?.nextElementSibling ?? null;
    while (below && below.getAttribute("data-row-kind") !== "data") below = below.nextElementSibling;
    const other = below?.querySelector('[data-grid-part="cell"][data-col-id="done"]');
    if (!other) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const r = other.getBoundingClientRect();
    const again = new ME("dblclick", { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, detail: 2 });
    synthetic.add(again);
    other.dispatchEvent(again);
  }, true);

  const DT = (w as unknown as { DataTransfer: typeof DataTransfer }).DataTransfer;
  const CE = (w as unknown as { ClipboardEvent: typeof ClipboardEvent }).ClipboardEvent;
  doc.addEventListener("paste", (e) => {
    if (synthetic.has(e)) return;
    const text = (e as ClipboardEvent).clipboardData?.getData("text/plain") ?? "";
    const next = text.replace(/\bann\b/g, "zed").replace(/^3\tno$/, "3\tno\tbob");
    if (next === text) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const data = new DT();
    data.setData("text/plain", next);
    const again = new CE("paste", { clipboardData: data, bubbles: true, cancelable: true });
    synthetic.add(again);
    e.target!.dispatchEvent(again);
  }, true);
  return true;
});
void brokenInput;

export const brokenActions = weighted([
  [5, wait],
  [40, plainKeys],
  [20, cellClicks],
  [150, columnTypeActions],
]);
