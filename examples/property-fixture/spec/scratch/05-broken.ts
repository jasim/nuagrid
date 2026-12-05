// Scratch spec (the "05-*" files are the structure rules' scratch specs).
// Breaks the page on purpose in ten ways to show the strict structure
// rules catch each one. The grid's source is unchanged: one custom action
// corrupts the rendered DOM in the test page, each kind aimed at one strict
// rule. Run:
//
//   node scripts/property.mjs test spec/scratch/05-broken.ts "?shape=flat&seed=<kind index>" --port 4705
//
// The kind is chosen from the action generator, so every kind is tried in
// one run with `--keep-going`; the report should name each target property.
// `no-checkbox` (completeRows) acts only under a preset that stores row
// selection, so its run needs one, for example
// "?shape=flat&interaction=CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION&seed=4":
// it removes the row-selection checkbox column from the header and every
// row, which the test page's column plan still lists.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction } from "../lib/custom.ts";
import { wait } from "../lib/actions.ts";
import columnsJson from "../../shared/columns.json";
export {
  oneFocusCell, oneEditor, activeLevel, uniqueRows, completeRows, emptyState, statusBand,
  oneActiveRow, focusInAllowedPlace, editorMatchesCell,
} from "../properties/structure.ts";

const corrupt = customAction("05-corrupt", (document, _window, kind: string) => {
  const rows = Array.from(document.querySelectorAll('[data-grid-part="row"]'));
  const cells = Array.from(document.querySelectorAll('[data-grid-part="cell"]'));
  const root = document.querySelector('[data-grid-part="root"]');
  if (!root || rows.length < 2 || cells.length < 2) return false;
  switch (kind) {
    case "second-focus":
      cells[0].setAttribute("data-cell-status", "focus");
      cells[cells.length - 1].setAttribute("data-cell-status", "focus");
      return true;
    case "second-editor": {
      for (let i = 0; i < 2; i++) {
        const input = document.createElement("input");
        input.setAttribute("data-grid-part", "editor-input");
        root.appendChild(input);
      }
      return true;
    }
    case "focus-outside-active":
      root.setAttribute("data-active", "false");
      cells[1].setAttribute("data-cell-status", "focus");
      return true;
    case "duplicate-row":
      rows[1].setAttribute("data-row-id", rows[0].getAttribute("data-row-id") ?? "");
      return true;
    case "missing-cell":
      // The last cell, not the first: the first is the row-selection checkbox under some presets,
      // which a column window may leave out, and the last is never pinned.
      Array.from(rows[0].querySelectorAll('[data-grid-part="cell"]')).pop()?.remove();
      return true;
    case "no-checkbox": {
      const boxes = Array.from(document.querySelectorAll('[data-col-id="' + columnsJson.rowSelectionColumn + '"]'));
      for (const b of boxes) b.remove();
      return boxes.length > 0;
    }
    case "empty-with-rows": {
      const e = document.createElement("div");
      e.setAttribute("data-grid-part", "level-empty");
      e.setAttribute("data-grid-path", root.getAttribute("data-grid-path") ?? "");
      root.parentElement?.appendChild(e);
      return true;
    }
    case "loading-and-error": {
      for (const status of ["loading", "error"]) {
        const b = document.createElement("div");
        b.setAttribute("data-grid-part", "level-status");
        b.setAttribute("data-grid-status", status);
        b.setAttribute("data-grid-path", "zzz");
        document.body.appendChild(b);
      }
      return true;
    }
    case "two-active-rows":
      rows[0].setAttribute("data-row-active", "true");
      rows[1].setAttribute("data-row-active", "true");
      return true;
    case "focus-elsewhere": {
      const b = document.createElement("button");
      document.body.appendChild(b);
      b.focus();
      return true;
    }
  }
  return false;
});

const KINDS = [
  "second-focus", "second-editor", "focus-outside-active", "duplicate-row", "missing-cell", "no-checkbox",
  "empty-with-rows", "loading-and-error", "two-active-rows", "focus-elsewhere",
];

export const brokenActions = weighted([
  [1, wait],
  [1, actions(() => KINDS.map((k) => corrupt(k)))],
]);
