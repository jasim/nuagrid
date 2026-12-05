// Scratch spec for the host rules (properties/host-api.ts): breaks the host
// API the page hands to the spec, one way per run, to show each rule
// catches it. The grid's source is unchanged. An idempotent page-side setup
// (the `breaker` reader) wraps `window.__nuagridHost` so the runtime it
// returns misbehaves in the way the URL's `break` parameter names; the test
// page ignores the parameter. Run one kind per run, for example:
//
//   node scripts/property.mjs test spec/scratch/19-host-broken.ts "?shape=flat&break=write-noop" --port 4760 --time-limit 60s
//
// | `break`               | Shape                 | Rule expected to fail                     |
// | `write-noop`          | flat                  | hostWriteReachesSource, hostWriteShown    |
// | `write-wrong-value`   | flat                  | hostWriteReachesSource                    |
// | `write-stale-text`    | flat                  | hostWriteShown                            |
// | `write-cancels-edit`  | flat                  | hostWriteKeepsOtherEditor                 |
// | `saving-draft-true`   | drafts=1              | hostOutcomeAsDocumented                   |
// | `cursor-throws`       | flat                  | hostThrowsOnlyWhenDocumented              |
// | `footer-accepted`     | ledger                | hostCursorFooterThrows                    |
// | `cursor-elsewhere`    | flat                  | hostCursorLands                           |
// | `cursor-dom-stale`    | flat                  | hostCursorLands (the DOM keeps the old cursor cell) |
// | `focus-stolen`        | flat                  | hostCursorTakesFocus                      |
// | `collapse-drops-cursor` | tree-mixed          | treeCursorAfterCollapse                   |
// | `focus-row-false`     | flat                  | hostOutcomeAsDocumented                   |
// | `undo-host-write`     | flat                  | editorCommitAfterHostWrite                |
// | `editing-mark-lost`   | flat                  | hostEditorKeepsCursor (fakes the DOM)     |
// | `draft-add-removed`   | drafts=1              | hostDraftAddShown                         |
//
// `undo-host-write`: a host write to the open editor's own cell is followed,
// when that edit closes, by a write of the value the edit opened with (the
// bug ruling 28 forbids), made through the public `writeCell`.
// `editing-mark-lost`: after every host write, the DOM's `editing` mark is
// stripped from the cell for 1.5 s while the editor stays open. This fakes
// the view the rule reads (the DOM), not the grid: no public-API call
// recreates bug 19 now that a cursor command saves or cancels the edit.
// `draft-add-removed`: `drafts.add` is followed at once by `drafts.remove`
// of the same key, through the public API, so the added draft is never shown.
//
// `break=none` runs the same mix against the real API (should exit 0).
import { extract, weighted } from "@antithesishq/bombadil/browser";
import { wait, waitWhileBusy, plainKeys, typeToEdit, typeInEditorByColumn, cellClicks, filter } from "../lib/actions.ts";
import { chevronClicks, grid } from "../lib/09-extra.ts";
import { hostCursor, hostDrafts, hostExpansion, hostWrite, hostWriteEditorCell } from "../lib/host.ts";

export { noActionErrors } from "../lib/formulas.ts";
export {
  hostWriteReachesSource, hostWriteShown, hostWriteKeepsOtherEditor, hostWriteSavingDraftRefused,
  hostThrowsOnlyWhenDocumented, hostOutcomeAsDocumented, hostCursorFooterThrows, hostCursorLands,
  hostCursorTakesFocus, editorCommitAfterHostWrite, hostEditorKeepsCursor, hostDraftAddShown,
} from "../properties/host-api.ts";
export { treeCursorAfterCollapse, childCursorAfterCollapse } from "../properties/tree.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
function install(window: Window, document: Document): string {
  const w = window as any;
  const kind = new URLSearchParams(window.location.search).get("break") ?? "none";
  const real = w.__nuagridHost;
  if (!real || real.__broken || kind === "none") return kind;
  const realOf = new WeakMap<object, any>();
  const unwrap = (rt: any) => (rt && realOf.get(rt)) || rt;

  const stealFocus = () => {
    const input = document.querySelector<HTMLElement>('[data-testid="fixture-filter"]');
    if (!input) return;
    const until = Date.now() + 600;
    const onFocus = (e: Event) => {
      if (Date.now() > until) return document.removeEventListener("focusin", onFocus, true);
      if ((e.target as Element).closest('[data-grid-part="root"]')) input.focus();
    };
    document.addEventListener("focusin", onFocus, true);
    input.focus();
  };

  // Keeps the DOM showing the cursor on the old cell and not on the new
  // one, re-applied whenever the grid redraws those cells, for 1.5 s.
  const staleCursor = (from: any, to: any) => {
    const cellAt = (c: any) => {
      const root = Array.from(document.querySelectorAll('[data-grid-part="root"]')).find((r) => r.getAttribute("data-grid-path") === c.path);
      const row = root && Array.from(root.querySelectorAll('[data-grid-part="row"]')).find((r) => r.getAttribute("data-row-id") === c.rowId);
      return row ? row.querySelector('[data-grid-part="cell"][data-col-id="' + c.colId + '"]') : null;
    };
    const apply = () => {
      const a = cellAt(from);
      const b = cellAt(to);
      if (b && b.getAttribute("data-cell-status") === "focus") b.removeAttribute("data-cell-status");
      if (a && a !== b && a.getAttribute("data-cell-status") !== "focus") a.setAttribute("data-cell-status", "focus");
    };
    const MO = w.MutationObserver as typeof MutationObserver;
    const mo = new MO(apply);
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-cell-status"] });
    window.setTimeout(apply, 0);
    window.setTimeout(() => mo.disconnect(), 1500);
  };

  // Strips the DOM's `editing` mark from every cell for 1.5 s (the editor stays open).
  const loseEditingMark = () => {
    const strip = () => document.querySelectorAll('[data-grid-part="cell"][data-cell-status="editing"]').forEach((c) => c.removeAttribute("data-cell-status"));
    const MO = w.MutationObserver as typeof MutationObserver;
    const mo = new MO(strip);
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-cell-status"] });
    window.setTimeout(strip, 0);
    window.setTimeout(() => mo.disconnect(), 1500);
  };

  const freezeText = (path: string, rowId: string, colId: string) => {
    const root = Array.from(document.querySelectorAll('[data-grid-part="root"]')).find((r) => r.getAttribute("data-grid-path") === path);
    const row = root && Array.from(root.querySelectorAll('[data-grid-part="row"]')).find((r) => r.getAttribute("data-row-id") === rowId);
    const cell = row && row.querySelector('[data-grid-part="cell"][data-col-id="' + colId + '"]');
    if (!cell) return;
    const old = cell.textContent ?? "";
    const MO = w.MutationObserver as typeof MutationObserver;
    const mo = new MO(() => {
      if (cell.textContent !== old) cell.textContent = old;
    });
    mo.observe(cell, { subtree: true, childList: true, characterData: true });
    window.setTimeout(() => mo.disconnect(), 1500);
  };

  // Frozen API objects cannot be proxied with changed methods, so each
  // wrapper is an object whose prototype is the real one, with the broken
  // members defined on top.
  const over = (base: any, props: Record<string, unknown>): any => {
    const o = Object.create(base);
    for (const k of Object.keys(props)) Object.defineProperty(o, k, { value: props[k], enumerable: true });
    return o;
  };

  const wrapLevel = (rt: any, t: any): any => {
    if (!t) return t;
    const props: Record<string, unknown> = {
      writeCell: (coord: any, value: any) => {
        if (kind === "write-noop") return true;
        if (kind === "write-wrong-value") return t.writeCell(coord, typeof value === "number" ? value + 1 : value + "x");
        if (kind === "write-cancels-edit") {
          for (const l of rt.registeredLevels()) {
            const c = real.controllerFor(rt, l.path);
            if (c.getState().editing) c.cancelEdit();
          }
        }
        if (kind === "undo-host-write") {
          const c = real.controllerFor(rt, t.path);
          const ed = c.getState().editing;
          if (ed && ed.coord.rowId === coord.rowId && String(ed.coord.colId) === String(coord.colId)) {
            const opened = ed.startValue;
            const stop = c.subscribe((state: any, previous: any) => {
              const was = previous && previous.editing;
              const now = state && state.editing;
              if (!was || was.id !== ed.id || (now && now.id === ed.id)) return;
              if (typeof stop === "function") stop();
              queueMicrotask(() => {
                try {
                  const p = t.writeCell(coord, opened);
                  if (p && typeof p.catch === "function") p.catch(() => {});
                } catch {
                  // The row is gone already.
                }
              });
            });
          }
        }
        const r = t.writeCell(coord, value);
        if (kind === "editing-mark-lost") loseEditingMark();
        if (kind === "saving-draft-true" && r === false) return true;
        if (kind === "write-stale-text") freezeText(t.path, coord.rowId, coord.colId);
        return r;
      },
    };
    if (kind === "focus-row-false") {
      props.focusRow = (rowKey: any, options: any) => {
        t.focusRow(rowKey, options);
        return false;
      };
    }
    if (kind === "saving-draft-true") {
      props.drafts = over(t.drafts, { setCell: (...a: any[]) => (t.drafts.setCell(...a), true) });
    }
    if (kind === "draft-add-removed") {
      props.drafts = over(t.drafts, {
        add: (key: any, columns: any) => {
          t.drafts.add(key, columns);
          t.drafts.remove(key);
        },
      });
    }
    if (kind === "collapse-drops-cursor" && t.tree) {
      props.tree = over(t.tree, {
        collapse: (id: any) => {
          t.tree.collapse(id);
          real.cursorManagerFor(rt).clearCellCursor();
        },
      });
    }
    return over(t, props);
  };

  const wrapRuntime = (rt: any): any => {
    if (!rt) return rt;
    const p = over(rt, {
      root: wrapLevel(rt, rt.root),
      level: (path: any) => wrapLevel(rt, rt.level(path)),
      registeredLevels: () => rt.registeredLevels().map((l: any) => wrapLevel(rt, l)),
    });
    realOf.set(p, rt);
    return p;
  };

  const wrapCursors = (rt: any, cursors: any): any => ({
    ...cursors,
    moveCellCursorTo(target: any) {
      if (kind === "cursor-throws") throw new Error("broken: cursor-throws");
      if (kind === "footer-accepted") {
        try {
          return cursors.moveCellCursorTo(target);
        } catch {
          return undefined;
        }
      }
      if (kind === "cursor-elsewhere") {
        const first = rt.level(target.path).displayedRows().rows.find((r: any) => r.kind === "data" && r.id !== target.rowId);
        return cursors.moveCellCursorTo(first ? { ...target, rowId: first.id } : target);
      }
      const before = cursors.currentCellCursor();
      const r = cursors.moveCellCursorTo(target);
      if (kind === "focus-stolen") stealFocus();
      if (kind === "cursor-dom-stale" && before) staleCursor(before, target);
      return r;
    },
  });

  w.__nuagridHost = Object.freeze({
    ...real,
    __broken: kind,
    runtime: () => wrapRuntime(real.runtime()),
    cursorManagerFor: (rt: any) => wrapCursors(unwrap(rt), real.cursorManagerFor(unwrap(rt))),
    controllerFor: (rt: any, path: any) => real.controllerFor(unwrap(rt), path),
  });
  return kind;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Installs the broken host API once per document (idempotent). */
const breaker = extract((state) => {
  try {
    return install(state.window, state.document);
  } catch (e) {
    return "install failed: " + String(e);
  }
});
void breaker;

export const brokenActions = weighted([
  [5, wait],
  [60, waitWhileBusy],
  [80, grid(plainKeys)],
  [40, grid(typeToEdit)],
  [60, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [40, grid(cellClicks)],
  [10, chevronClicks],
  [5, grid(filter)],
  [80, grid(hostCursor)],
  [100, grid(hostWrite)],
  [40, grid(hostWriteEditorCell)],
  [40, grid(hostDrafts)],
  [40, grid(hostExpansion)],
]);
