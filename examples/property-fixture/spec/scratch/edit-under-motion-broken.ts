// Scratch spec: breaks how an open edit closes, one way per run, to show
// each rule in properties/edit-under-motion.ts can fail. The grid's source is
// unchanged: the `eum-break` custom action installs, once per runtime (and
// on each level as it registers), a page-side listener that adds a wrong
// side effect to a close through the grid's public API. The break is chosen
// by the `break` URL parameter, which the fixture ignores; an unknown mode is
// a miss.
//
//   node scripts/property.mjs test spec/scratch/edit-under-motion-broken.ts "<query>&break=<mode>" --port 4780 --time-limit 3m
//
// Mode, the rule it must fail, and a query to run it under:
//
//   write-twice           editCommitsOnce                ?shape=tree-mixed
//   write-on-cancel       editCloseOutcome               ?source=rest&latency=300&shape=nested
//   cancel-before-commit  editCloseOutcome               ?shape=tree-mixed, or any URL with the fixture's filter box
//   blur-to-body          editorCloseKeepsFocusInGrid    ?shape=tree-mixed
//   close-on-regroup      editorFollowsRowThroughMotion  ?shape=grouped
//                         (and editCloseOutcome: a regroup closed an editor whose row stayed displayed)
//   expand-on-close       groupCollapseHidesEditRow      ?shape=grouped
//
// - `write-twice`: a `saved` subscriber writes every saved cell again with
//   the same value (`level.writeCell`, in a microtask), so every commit, the
//   grid's or the user's, reaches the source twice.
// - `write-on-cancel`: a subscriber on each level's controller writes the
//   value the editor last reported when an edit closes without having
//   written its cell (a cancel), while the row is still held: a `removeRow`
//   of the editor's row then writes the cell it should cancel. It needs a
//   source whose removal is pending across the microtask (REST with
//   latency): an in-memory removal is applied in the same run as the cancel,
//   so the write finds the row gone.
// - `cancel-before-commit`: cancels the open edits
//   (`controllerFor(...).cancelEdit()`) just before the grid makes one of
//   the closes that must commit: a capture-phase click listener on the tree
//   and expand chevrons (so `tree:toggle-no-blur` hiding the edited row loses
//   the typed text instead of committing it), and a capture-phase `input`
//   listener on the fixture's filter box (so the `filter` action's filter,
//   which commits open edits first, finds none). The filter box is on every
//   URL, so the mode trips on flat and paged pages too, which have no
//   chevrons. (It was `cancel-before-collapse`, chevrons only: batch 8 ran it
//   on the flat paged REST URL, where no chevron exists and it could not
//   trip.)
// - `blur-to-body`: when an edit closes, the next focus the grid gives a
//   level root is taken away (`blur()`), so focus ends on the body.
// - `expand-on-close`: when an edit closes, every group of the level is
//   expanded again (`level.groups.expandAll()`, in a microtask): a collapse
//   that closes the edit is undone by the close, as bug 37 did. The rule
//   reads the group rows' `aria-expanded` from the DOM.
// - `close-on-regroup`: a subscriber on the root level's data cancels any
//   open edit (`controllerFor(...).cancelEdit()`) when the root's grouping
//   changes, though the edited row stays displayed. (It was `close-on-sort`;
//   a host sort now saves and closes the edit itself, phase 13 owner ruling
//   2, so a regroup is the query change left that keeps the editor open.)
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction } from "../lib/custom.ts";
import { SEL } from "../lib/dom.ts";
import { editUnderMotionActions } from "../edit-under-motion.ts";
export { noActionErrors } from "../lib/formulas.ts";
export {
  editCloseOutcome, editCommitsOnce, editorCloseKeepsFocusInGrid, editorFollowsRowThroughMotion,
  groupCollapseHidesEditRow,
} from "../properties/edit-under-motion.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
type W = Window & { __eumHooked?: WeakSet<object>; __eumArmed?: boolean; __eumFocus?: boolean; __eumChevron?: boolean };

function host(window: Window): any {
  return (window as any).__nuagridHost;
}

function hooked(window: Window): WeakSet<object> {
  const w = window as W;
  return (w.__eumHooked = w.__eumHooked ?? new WeakSet());
}

/** Calls `onClose(path, closed edit, write counter when it was last seen open)` for every edit that closes, on every registered level. */
function onEditClose(window: Window, onClose: (rt: any, path: string, edit: any, seq: number) => void): boolean {
  const h = host(window);
  const rt = h ? h.runtime() : null;
  if (!rt) return false;
  const seen = hooked(window);
  for (const level of rt.registeredLevels()) {
    if (seen.has(level)) continue;
    seen.add(level);
    const path = level.path as string;
    let seq = h.sourceWriteSeq();
    h.controllerFor(rt, path).subscribe((state: any, previous: any) => {
      const was = previous && previous.editing;
      const now = state && state.editing;
      if (was && (!now || now.id !== was.id)) onClose(rt, path, was, seq);
      if (now) seq = h.sourceWriteSeq();
    });
  }
  return true;
}

const skip = new Set<string>();

const breakPage = customAction("eum-break", (document, window) => {
  const mode = new URLSearchParams(window.location.search).get("break") || "";
  const h = host(window);
  const rt = h ? h.runtime() : null;
  if (!rt) return false;
  switch (mode) {
    case "write-twice": {
      const seen = hooked(window);
      if (seen.has(rt)) return true;
      seen.add(rt);
      rt.on("saved", (e: any) => {
        if (!e.op || e.op.kind !== "set") return;
        const coord = { rowId: h.makeRowId(e.path, e.op.rowKey), colId: e.op.colId };
        const key = e.path + "\t" + coord.rowId + "\t" + coord.colId;
        if (skip.has(key)) {
          skip.delete(key);
          return;
        }
        queueMicrotask(() => {
          skip.add(key);
          try {
            const p = rt.level(e.path).writeCell(coord, e.op.value);
            if (p && typeof p.catch === "function") p.catch(() => {});
          } catch {
            skip.delete(key);
          }
        });
      });
      return true;
    }
    case "write-on-cancel":
      return onEditClose(window, (runtime, path, edit, seq) => {
        if (!edit.pending) return;
        const rowKey = String(h.rowKeyOfRowId(edit.coord.rowId));
        for (const x of h.sourceWritesSince(seq)) {
          if (x.path === path && String(x.rowKey) === rowKey && String(x.colId) === String(edit.coord.colId)) return;
        }
        queueMicrotask(() => {
          try {
            const p = runtime.level(path).writeCell(edit.coord, edit.pending.value);
            if (p && typeof p.catch === "function") p.catch(() => {});
          } catch {
            // The row is gone already: nothing to write.
          }
        });
      });
    case "cancel-before-commit": {
      const w = window as W;
      if (!w.__eumChevron) {
        w.__eumChevron = true;
        const cancelAll = () => {
          const runtime = h.runtime();
          if (!runtime) return;
          for (const level of runtime.registeredLevels()) {
            try {
              const c = h.controllerFor(runtime, level.path);
              if (c.getState().editing) c.cancelEdit();
            } catch {
              // A level leaving as it is read.
            }
          }
        };
        document.addEventListener("click", (e) => {
          const t = e.target;
          if (t instanceof Element && t.closest(SEL.treeChevron + "," + SEL.expandChevron)) cancelAll();
        }, true);
        document.addEventListener("input", (e) => {
          const t = e.target;
          if (t instanceof Element && t.matches('[data-testid="fixture-filter"]')) cancelAll();
        }, true);
      }
      return true;
    }
    case "blur-to-body": {
      const w = window as W;
      if (!w.__eumFocus) {
        w.__eumFocus = true;
        document.addEventListener("focusin", (e) => {
          const t = e.target;
          if (!w.__eumArmed || !(t instanceof Element) || !t.matches(SEL.root)) return;
          w.__eumArmed = false;
          queueMicrotask(() => (t as HTMLElement).blur());
        }, true);
      }
      return onEditClose(window, () => {
        w.__eumArmed = true;
      });
    }
    case "expand-on-close":
      return onEditClose(window, (runtime, path) => {
        queueMicrotask(() => {
          try {
            const groups = runtime.level(path).groups;
            if (groups) groups.expandAll();
          } catch {
            // A level leaving as it is read.
          }
        });
      });
    case "close-on-regroup": {
      const seen = hooked(window);
      if (seen.has(rt)) return true;
      seen.add(rt);
      const group = rt.root.data.query && rt.root.data.query.group;
      if (!group) return false;
      let last = JSON.stringify(group.current());
      rt.root.data.subscribe(() => {
        const now = JSON.stringify(group.current());
        if (now === last) return;
        last = now;
        for (const level of rt.registeredLevels()) {
          try {
            const c = h.controllerFor(rt, level.path);
            if (c.getState().editing) c.cancelEdit();
          } catch {
            // A level leaving as it is read.
          }
        }
      });
      return true;
    }
    default:
      return false;
  }
});
/* eslint-enable @typescript-eslint/no-explicit-any */

export const eumBrokenActions = weighted([
  [400, editUnderMotionActions],
  [10, actions(() => [breakPage()])],
]);
