// Scratch spec: breaks the page on purpose, one way per run, to show the
// editing and clipboard rules rewritten to stop restating the grid
// (properties/interaction.ts, properties/data.ts) still fail. The grid's
// source is unchanged: the `ix-break` custom action installs a page-side
// listener that adds a wrong side effect to a real gesture, or (edit-id)
// edits the DOM. The break is chosen by the `break` URL parameter, which
// the fixture ignores.
//
//   node scripts/property.mjs test spec/scratch/ix-broken.ts "?shape=flat&rows=60&break=<kind>" --port 4872 --time-limit 2m
//
//   swallow-type     typingStartsEdit       a letter or digit on a grid root never reaches the grid
//   number-commit    commitMoves (Enter), commitShowsTyped (Tab)
//                                           letters in a number editor are swapped for "7" just before Enter or Tab
//   stale-copy       copyShape              every other copy never reaches the grid, so only an older copy is there
//   no-copy          roundTripUnchanged     no copy reaches the grid, so a round trip has nothing to paste
//   delete-noop      deleteClears           Delete and Backspace on a grid root never reach the grid
//   edit-id          editorOnlyWhereEditable  the first id cell is marked editing (DOM edit; id has no `edit`)
//   escape-reselect  escapeClears           &interaction=ROW_MULTISELECT_LIST: after Escape the active row is marked selected again
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction } from "../lib/custom.ts";
import { editActions } from "../edit.ts";
import { rowSelectionActions } from "../row-selection.ts";
export { noActionErrors } from "../lib/formulas.ts";
export {
  typingStartsEdit, commitMoves, copyShape, roundTripUnchanged, deleteClears, editorOnlyWhereEditable, escapeClears,
} from "../properties/interaction.ts";
export { commitShowsTyped } from "../properties/data.ts";

const ROOT = '[data-grid-part="root"]';

type W = Window & { __ixBreak?: boolean; __ixCopies?: number };

function once(window: Window): boolean {
  const w = window as W;
  if (w.__ixBreak) return false;
  w.__ixBreak = true;
  return true;
}

function setValue(window: Window, input: HTMLInputElement, value: string): void {
  const proto = (window as unknown as { HTMLInputElement: typeof HTMLInputElement }).HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
  input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
}

const breakPage = customAction("ix-break", (document, window) => {
  const kind = new URLSearchParams(window.location.search).get("break") || "";
  const onRoot = (e: Event) => e.target instanceof Element && e.target.matches(ROOT);
  switch (kind) {
    case "swallow-type":
      if (once(window)) {
        document.addEventListener("keydown", (e) => {
          if (onRoot(e) && /^[a-z0-9]$/i.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) e.stopImmediatePropagation();
        }, true);
      }
      return true;
    case "number-commit":
      if (once(window)) {
        document.addEventListener("keydown", (e) => {
          if (e.key !== "Enter" && e.key !== "Tab") return;
          const input = e.target as HTMLInputElement;
          if (!(input instanceof (window as unknown as { HTMLInputElement: typeof HTMLInputElement }).HTMLInputElement)) return;
          const cell = document.querySelector('[data-grid-part="cell"][data-cell-status="editing"]');
          const col = cell ? cell.getAttribute("data-col-id") : null;
          if ((col === "qty" || col === "price") && /^[a-z]+$/.test(input.value)) setValue(window, input, "7");
        }, true);
      }
      return true;
    case "stale-copy":
    case "no-copy":
      if (once(window)) {
        document.addEventListener("copy", (e) => {
          const w = window as W;
          w.__ixCopies = (w.__ixCopies ?? 0) + 1;
          if (kind === "no-copy" || w.__ixCopies % 2 === 0) e.stopImmediatePropagation();
        }, true);
      }
      return true;
    case "delete-noop":
      if (once(window)) {
        document.addEventListener("keydown", (e) => {
          if (onRoot(e) && (e.key === "Delete" || e.key === "Backspace")) e.stopImmediatePropagation();
        }, true);
      }
      return true;
    case "edit-id": {
      const cell = document.querySelector('[data-grid-part="row"][data-row-kind="data"] [data-grid-part="cell"][data-col-id="id"]');
      if (!cell) return false;
      cell.setAttribute("data-cell-status", "editing");
      return true;
    }
    case "escape-reselect":
      if (once(window)) {
        document.addEventListener("keydown", (e) => {
          if (e.key !== "Escape" || !onRoot(e)) return;
          const root = e.target as Element;
          setTimeout(() => {
            const row = root.querySelector('[data-grid-part="row"][data-row-active="true"]');
            if (row) row.setAttribute("aria-selected", "true");
          }, 0);
        }, true);
      }
      return true;
    default:
      return false;
  }
});

export const ixBrokenActions = weighted([
  [400, editActions],
  [100, rowSelectionActions],
  [10, actions(() => [breakPage()])],
]);
