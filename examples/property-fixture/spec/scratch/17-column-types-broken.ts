// Breaks the page on purpose, to show the column-type rules
// (properties/column-types.ts) catch real wrong writes. Test code only: the
// grid is not touched. Page-side capture listeners, installed by an
// extractor on the first state, turn the user's input into other input the
// grid then acts on for real:
//
// - In an open select or lookup editor, Escape becomes ArrowDown, ArrowDown,
//   Enter (a choice is stored instead of cancelled); Enter with no option
//   highlighted becomes ArrowDown, Enter; Tab becomes ArrowDown, ArrowDown,
//   Tab (an option the list did not highlight is stored).
// - A Space, Enter or letter on a boolean cell is followed by ArrowDown and
//   Space, so a second row flips too.
// - A paste has its text rewritten before the grid sees it: "held" becomes
//   "review", "nobody" becomes "open", "twin" becomes "closed" (a disabled,
//   an unknown and a shared label stored as another entry), "tomorrow"
//   becomes "2026-05-05", "2026-13-01" becomes "2026-12-01" (text that is
//   not a date stored as a date) and "maybe" becomes "true" (an unreadable
//   boolean stored as one), and in a copy pasted back "true" and "false"
//   swap and "red" becomes "blue".
//
//   node scripts/property.mjs test spec/scratch/17-column-types-broken.ts "?shape=flat&columns=extended" --port 4740 --time-limit 3m --keep-going
//
// Expected: `comboboxEscapeKeepsValue`, `comboboxEnterNeedsChoice`,
// `comboboxTabCommitsChoice`, `booleanToggleFlipsOneCell`,
// `pasteMatchesChoices`, `pasteSkipsInvalidDates`,
// `pasteSkipsUnreadableBooleans` and `roundTripKeepsValues` fail. The stored-value
// invariants are shown failing by 17-column-types-bridge-broken.ts.
import { extract, weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, copy, paste, plainKeys, wait } from "../lib/actions.ts";
import { roundTrip } from "../lib/07-extra.ts";
import { columnTypeActions } from "../lib/column-types-actions.ts";

export { noActionErrors } from "../lib/formulas.ts";
export {
  pasteMatchesChoices, pasteSkipsInvalidDates, pasteSkipsUnreadableBooleans, pasteWritesOnlyItsBlock,
  roundTripKeepsValues, booleanToggleFlipsOneCell,
  comboboxTabCommitsChoice, comboboxEnterNeedsChoice, comboboxEscapeKeepsValue,
} from "../properties/column-types.ts";

const brokenInput = extract((state) => {
  const w = state.window as unknown as Window & { __columnTypesBroken?: boolean; __lastCopyText?: string };
  if (w.__columnTypesBroken) return true;
  w.__columnTypesBroken = true;
  const doc = state.document;
  const KE = (w as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
  const synthetic = new WeakSet<Event>();
  const key = (target: EventTarget, k: string) => {
    const e = new KE("keydown", { key: k, code: k === " " ? "Space" : k, bubbles: true, cancelable: true });
    synthetic.add(e);
    target.dispatchEvent(e);
  };
  doc.addEventListener("keydown", (e) => {
    if (synthetic.has(e)) return;
    const t = e.target as HTMLElement | null;
    if (!t) return;
    if (t.getAttribute("role") === "combobox") {
      const highlighted = doc.querySelector('[role="option"][data-highlighted]') !== null;
      const swap = e.key === "Escape" ? ["ArrowDown", "ArrowDown", "Enter"]
        : e.key === "Enter" && !highlighted ? ["ArrowDown", "Enter"]
        : e.key === "Tab" && !e.shiftKey ? ["ArrowDown", "ArrowDown", "Tab"]
        : null;
      if (!swap) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      for (const k of swap) key(t, k);
      return;
    }
    if (t.getAttribute("data-grid-part") === "root") {
      const cell = t.querySelector('[data-grid-part="cell"][data-cell-status="focus"]');
      if (!cell || cell.getAttribute("data-col-id") !== "done") return;
      if (e.key === " " || e.key === "Enter" || /^[a-z0-9]$/.test(e.key)) {
        w.setTimeout(() => {
          key(t, "ArrowDown");
          key(t, " ");
        }, 0);
      }
    }
  }, true);
  const DT = (w as unknown as { DataTransfer: typeof DataTransfer }).DataTransfer;
  const CE = (w as unknown as { ClipboardEvent: typeof ClipboardEvent }).ClipboardEvent;
  const bridge = (w as unknown as { __nuagridDebug?: { lastCopy(): string | null } }).__nuagridDebug;
  doc.addEventListener("paste", (e) => {
    if (synthetic.has(e)) return;
    const text = (e as ClipboardEvent).clipboardData?.getData("text/plain") ?? "";
    let next = text.replace(/\bheld\b/g, "review").replace(/\bnobody\b/g, "open").replace(/\btwin\b/g, "closed");
    next = next.replace(/\btomorrow\b/g, "2026-05-05").replace(/\b2026-13-01\b/g, "2026-12-01").replace(/\bmaybe\b/g, "true");
    if (bridge && text !== "" && text === bridge.lastCopy()) {
      next = next.replace(/\btrue\b/g, "\u0000").replace(/\bfalse\b/g, "true").replace(/\u0000/g, "false").replace(/\bred\b/g, "blue");
    }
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
  [60, plainKeys],
  [30, cellClicks],
  [150, columnTypeActions],
  [10, paste],
  [5, copy],
  [20, roundTrip],
]);
