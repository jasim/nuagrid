// Kind of module: scratch spec (not a green spec; it must fail). It runs the
// re-anchoring mix (../re-anchoring.ts) plus one `ra-break` custom action, and
// exports the re-anchoring rules and `noActionErrors` only, to show each rule
// in properties/re-anchoring.ts can fail. The grid's source is unchanged: the
// action installs, once per runtime, a page-side listener that adds a wrong
// move through the grid's public API (`cursorManagerFor`, `controllerFor`,
// `level.data.subscribe`). The break is chosen by the `break` URL parameter,
// which the fixture ignores. An unknown mode throws (the `switch` below is
// the one list of modes), which `noActionErrors` reports, so a misspelt mode
// never gives a quiet passing run. Every mode breaks the grid through its
// public API. The "pending" half of `boundaryNeverLeftPending` and
// `selectionWithinDisplayed` need a change to the grid's own code: their
// proofs are mutants (scratch/re-anchoring-mutants.mjs).
//
//   node scripts/property.mjs test spec/scratch/re-anchoring-broken.ts "<query>&break=<mode>" --port 4790 --time-limit 3m
//
// Mode, the rule it must fail, and a query to run it under:
//
//   prev-after-remove        cursorToNextSurvivor        ?shape=tree-mixed&rows=80&replace=1
//   root-after-collapse      cursorToDisplayedAncestor   ?shape=tree-mixed&rows=80
//   clear-on-child-removal   cursorToParentRow           ?shape=nested&interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&replace=1
//   reset-range              rangeDroppedOrClamped       ?shape=tree-mixed&rows=80&replace=1
//   clamp-to-root            rangeDroppedOrClamped       ?shape=tree-mixed&rows=80
//   move-on-sort             cursorKeptWhenRowSurvives   ?shape=tree-mixed&rows=80
//   regroup-to-first         regroupKeepsDataCursor      ?shape=grouped&interaction=CELL_GRID_WITH_ACTIVE_ROW
//   move-on-wait             cursorMovesOnlyForCause     ?shape=tree-mixed&rows=80
//   clear-after-landing      boundaryNeverLeftPending    ?source=rest&pageSize=20&rows=200&boundary=1&latency=400  (--time-limit 10m)
//   clear-range-after-shift  shiftClickKeepsRange        ?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=flat&rows=60&clickActivation=1
//   clear-range-on-second-shift  shiftClickKeepsRange    ?interaction=CELL_GRID_WITH_ROW_CLICK_ACTIVATION&shape=flat&rows=60&clickActivation=1
//   leave-to-other-level     cursorMovesOnlyForCause     ?shape=nested&interaction=ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION&memoryLatency=1&latency=200&replace=1
//
// - `prev-after-remove`: when the cursor moves off a row its level no
//   longer holds, it is moved again to the displayed row before its landing.
// - `root-after-collapse`: when the cursor moves off a row hidden under a
//   collapsed row, it is moved again to the level's first row.
// - `clear-on-child-removal`: when the cursor moves out of a child level that
//   is no longer registered or no longer expanded, it is cleared.
// - `reset-range`: when a level's range is dropped while the cursor is in
//   that level, a range from the cursor to the level's first row is set.
// - `clamp-to-root`: when a collapse clamps a level's range (an end of the
//   range before is on a row that is now hidden), the anchor is moved again
//   to the level's first row.
// - `move-on-sort`: when the root's sort changes, the cursor moves to the
//   root's first row.
// - `regroup-to-first`: when the root's grouping changes, the cursor moves to
//   the root's first row.
// - `move-on-wait`: every 1.5 s the cursor moves one row down by itself.
// - `clear-after-landing`: when the root goes from refreshing to ready after
//   a boundary call, the cursor is cleared, and any cursor that appears is
//   cleared again until the page records a newer boundary call (none can
//   start without a cursor, so in practice for the rest of the run). The
//   reader counts a lost cursor only when it is cleared in a step whose
//   action is not a cursor gesture while a call is pending, and forgets it
//   once a cursor is back, so a single clear is put right by the mix's next
//   key; held, it outlasts the quiet grace (lib/quiet.ts `QUIET_GRACE_MS`) in
//   quiet time however busy the mix is. It needs a landing in a non-gesture
//   step: batch 9 saw 2 in about 12 minutes on this URL (its 3-minute
//   scratch run met none), so run it for 10 minutes or more.
// - `clear-range-after-shift`: a bubbling click listener clears the range
//   after every Shift-click on a cell.
// - `clear-range-on-second-shift`: as `clear-range-after-shift`, but only
//   when the level already had a range when the click came (read in the
//   capture phase), so the first Shift-click is right and a second one,
//   which extends the range, loses it.
// - `leave-to-other-level`: when a cursor's row has left its level and the
//   cursor landed in that level or above, it is moved again to the first
//   row of another registered level that is not above it. The rule judges
//   Wait steps only, so the row must leave in one: on this URL an in-memory
//   filter, sort or regroup lands after its wait (memoryLatency=1), in a
//   later Wait step; without latency every change lands in its own action's
//   step and the landing rules, not this one, see the wrong move.
//
// `regroup-to-first` also fails the vanished-group-row half of
// `regroupKeepsDataCursor` when the cursor sat on a group row.
//
// `selectionWithinDisplayed` has no mode: every public route to the stored
// row selection normalizes it, so only a mutant of the grid's own
// pruning can break it (scratch/re-anchoring-mutants.mjs `no-prune-selection`).
// Nor has the "pending" half of `boundaryNeverLeftPending`: the load promise
// is the grid's own `refetch()`, which settles when the server answers, so
// only a mutant leaves it pending once the page is quiet
// (`boundary-load-never-settles`).
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction } from "../lib/custom.ts";
import { SEL } from "../lib/dom.ts";
import { reAnchoringActions } from "../re-anchoring.ts";
export { noActionErrors } from "../lib/formulas.ts";
export {
  cursorToNextSurvivor, cursorToDisplayedAncestor, cursorToParentRow, rangeDroppedOrClamped, selectionWithinDisplayed,
  cursorKeptWhenRowSurvives, regroupKeepsDataCursor, cursorMovesOnlyForCause, boundaryNeverLeftPending,
  shiftClickKeepsRange,
} from "../properties/re-anchoring.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
type C = { path: string; rowId: string; colId: string | null };
type W = Window & { __raHooked?: WeakSet<object>; __raOnce?: Record<string, boolean>; __raBusy?: boolean };

function host(window: Window): any {
  return (window as any).__nuagridHost;
}

function hooked(window: Window, key: object): boolean {
  const w = window as W;
  const seen = (w.__raHooked = w.__raHooked ?? new WeakSet());
  if (seen.has(key)) return true;
  seen.add(key);
  return false;
}

function once(window: Window, name: string): boolean {
  const w = window as W;
  const done = (w.__raOnce = w.__raOnce ?? {});
  if (done[name]) return true;
  done[name] = true;
  return false;
}

function cell(rt: any): boolean {
  return rt.interaction && rt.interaction.mode === "cell-grid";
}

function cursorOf(h: any, rt: any): C | null {
  const cm = h.cursorManagerFor(rt);
  if (cell(rt)) {
    const c = cm.currentCellCursor();
    return c ? { path: c.path, rowId: c.rowId, colId: c.colId } : null;
  }
  const r = cm.currentRowCursor();
  return r ? { path: r.path, rowId: r.rowId, colId: null } : null;
}

function rowsOf(rt: any, path: string): any[] {
  try {
    return rt.level(path).displayedRows().rows as any[];
  } catch {
    return [];
  }
}

function held(rt: any, path: string, rowId: string): boolean {
  try {
    const level = rt.level(path);
    if (level.tree) return level.tree.parentOf(rowId) !== null;
    if (level.groups) return level.groups.groupOf(rowId) !== null;
  } catch {
    // A level leaving as it is read.
  }
  return false;
}

/** Moves the cursor to `rowId` in `path`, keeping its column; a later task, never inside the grid's own pass. */
function moveTo(window: Window, h: any, rt: any, path: string, rowId: string, colId: string | null): void {
  const w = window as W;
  queueMicrotask(() => {
    w.__raBusy = true;
    try {
      const cm = h.cursorManagerFor(rt);
      if (cell(rt)) cm.moveCellCursorTo({ path, rowId, colId: colId ?? rt.level(path).schema.columns[0].id });
      else cm.moveRowCursorTo({ path, rowId });
    } catch {
      // The row cannot take the cursor: nothing to break this time.
    } finally {
      w.__raBusy = false;
    }
  });
}

function clear(h: any, rt: any): void {
  queueMicrotask(() => {
    try {
      const cm = h.cursorManagerFor(rt);
      if (cell(rt)) cm.clearCellCursor();
      else cm.clearRowCursor();
    } catch {
      // The runtime went away.
    }
  });
}

/** Calls `on(prev, now)` after every cursor change made by anything but the break itself. */
function onCursorMove(window: Window, h: any, rt: any, on: (prev: C | null, now: C | null) => void): boolean {
  if (hooked(window, rt)) return true;
  let last = cursorOf(h, rt);
  h.cursorManagerFor(rt).subscribe(() => {
    const now = cursorOf(h, rt);
    const prev = last;
    last = now;
    if ((window as W).__raBusy) return;
    on(prev, now);
  });
  return true;
}

function firstRow(rt: any, path: string): string | null {
  for (const r of rowsOf(rt, path)) if (r.kind !== "footer") return String(r.id);
  return null;
}

/** Calls `on()` when `key(root data)` changes. */
function onRootChange(window: Window, rt: any, key: () => string, on: () => void): boolean {
  if (hooked(window, rt)) return true;
  let last = key();
  rt.root.data.subscribe(() => {
    const now = key();
    if (now === last) return;
    last = now;
    on();
  });
  return true;
}

const breakPage = customAction("ra-break", (document, window) => {
  const mode = new URLSearchParams(window.location.search).get("break") || "";
  const h = host(window);
  const rt = h ? h.runtime() : null;
  if (!rt) return false;
  switch (mode) {
    case "prev-after-remove":
      return onCursorMove(window, h, rt, (prev, now) => {
        if (!prev || !now || prev.path !== now.path) return;
        const rows = rowsOf(rt, now.path);
        if (rows.some((r) => r.id === prev.rowId) || held(rt, prev.path, prev.rowId)) return;
        const i = rows.findIndex((r) => r.id === now.rowId);
        if (i > 0 && rows[i - 1].kind !== "footer") moveTo(window, h, rt, now.path, String(rows[i - 1].id), now.colId);
      });
    case "root-after-collapse":
      return onCursorMove(window, h, rt, (prev, now) => {
        if (!prev || !now || prev.path !== now.path) return;
        if (rowsOf(rt, now.path).some((r) => r.id === prev.rowId) || !held(rt, prev.path, prev.rowId)) return;
        const first = firstRow(rt, now.path);
        if (first && first !== now.rowId) moveTo(window, h, rt, now.path, first, now.colId);
      });
    case "clear-on-child-removal":
      return onCursorMove(window, h, rt, (prev, now) => {
        if (!prev || !now || prev.path === now.path || !h.trailingEdge(prev.path)) return;
        let gone = false;
        try {
          rt.level(prev.path);
          const edge = h.trailingEdge(prev.path);
          const parent = rt.level(edge.parentPath);
          gone = !parent.childLevels || !parent.childLevels.isExpanded(h.makeRowId(edge.parentPath, edge.parentRowKey));
        } catch {
          gone = true;
        }
        if (gone) clear(h, rt);
      });
    case "reset-range": {
      if (hooked(window, rt)) return true;
      const watch = () => {
        for (const level of rt.registeredLevels()) {
          if (hooked(window, level)) continue;
          const path = level.path as string;
          h.controllerFor(rt, path).subscribe((state: any, previous: any) => {
            if (!previous || !previous.cellSelection || (state && state.cellSelection)) return;
            const c = cursorOf(h, rt);
            const first = firstRow(rt, path);
            if (!c || c.path !== path || !first || first === c.rowId) return;
            queueMicrotask(() => {
              try {
                h.cursorManagerFor(rt).setCellRange(path, { rowId: c.rowId, colId: c.colId }, { rowId: first, colId: c.colId });
              } catch {
                // A row that cannot hold a range end: nothing this time.
              }
            });
          });
        }
      };
      watch();
      rt.subscribeLevels(watch);
      return true;
    }
    case "clamp-to-root": {
      if (hooked(window, rt)) return true;
      const watch = () => {
        for (const level of rt.registeredLevels()) {
          if (hooked(window, level)) continue;
          const path = level.path as string;
          h.controllerFor(rt, path).subscribe((state: any, previous: any) => {
            if ((window as W).__raBusy) return;
            const before = previous && previous.cellSelection;
            const now = state && state.cellSelection;
            if (!before || !now) return;
            const shown = rowsOf(rt, path);
            const hidden = (id: string) => !shown.some((r) => r.id === id) && held(rt, path, id);
            const first = firstRow(rt, path);
            if (!(hidden(before.anchor.rowId) || hidden(before.head.rowId)) || !first || first === now.anchor.rowId) return;
            queueMicrotask(() => {
              (window as W).__raBusy = true;
              try {
                h.cursorManagerFor(rt).setCellRange(path, { rowId: first, colId: now.anchor.colId }, { rowId: now.head.rowId, colId: now.head.colId });
              } catch {
                // A row that cannot hold a range end: nothing this time.
              } finally {
                (window as W).__raBusy = false;
              }
            });
          });
        }
      };
      watch();
      rt.subscribeLevels(watch);
      return true;
    }
    case "move-on-sort":
    case "regroup-to-first": {
      const q = rt.root.data.query;
      const read = mode === "move-on-sort" ? q && q.sort : q && q.group;
      if (!read) return false;
      return onRootChange(window, rt, () => JSON.stringify(read.current() ?? null), () => {
        const c = cursorOf(h, rt);
        const first = firstRow(rt, rt.root.path);
        if (c && first && first !== c.rowId) moveTo(window, h, rt, rt.root.path, first, c.colId);
      });
    }
    case "move-on-wait": {
      if (once(window, mode)) return true;
      window.setInterval(() => {
        const r = h.runtime();
        if (!r || r.isDisposed()) return;
        const c = cursorOf(h, r);
        if (!c) return;
        const rows = rowsOf(r, c.path);
        const i = rows.findIndex((x) => x.id === c.rowId);
        if (i >= 0 && i + 1 < rows.length && rows[i + 1].kind !== "footer") moveTo(window, h, r, c.path, String(rows[i + 1].id), c.colId);
      }, 1500);
      return true;
    }
    case "clear-after-landing": {
      if (hooked(window, rt)) return true;
      // The `seq` of the latest boundary call when a landing cleared the
      // cursor: while no newer call is recorded, any cursor that appears is
      // cleared again.
      let heldAt: number | null = null;
      const latestCall = (): number => {
        const probe = (window as any).__nuagridFixturePaging;
        const calls = probe ? probe.boundary : [];
        return calls.length > 0 ? Number(calls[calls.length - 1].seq) : 0;
      };
      h.cursorManagerFor(rt).subscribe(() => {
        if (heldAt !== null && latestCall() === heldAt && cursorOf(h, rt)) clear(h, rt);
      });
      let last = String(rt.root.data.state().status);
      rt.root.data.subscribe(() => {
        const now = String(rt.root.data.state().status);
        if (now === last) return;
        last = now;
        if (now !== "ready" || latestCall() === 0) return;
        heldAt = latestCall();
        clear(h, rt);
      });
      return true;
    }
    case "leave-to-other-level":
      return onCursorMove(window, h, rt, (prev, now) => {
        if (!prev || !now) return;
        const rows = rowsOf(rt, prev.path);
        if (rows.some((r) => r.id === prev.rowId) || held(rt, prev.path, prev.rowId)) return;
        // The cursor's row left. Landed in its level or above: move it to another level.
        if (!(now.path === prev.path || prev.path.startsWith(now.path))) return;
        for (const level of rt.registeredLevels()) {
          const path = String(level.path);
          if (path === prev.path || prev.path.startsWith(path)) continue;
          const first = firstRow(rt, path);
          if (first) {
            moveTo(window, h, rt, path, first, now.colId);
            return;
          }
        }
      });
    case "clear-range-on-second-shift": {
      if (once(window, mode)) return true;
      let had: string | null = null;
      document.addEventListener("click", (e) => {
        const t = e.target;
        had = null;
        if (!(e as MouseEvent).shiftKey || !(t instanceof Element) || !t.closest(SEL.cell)) return;
        const r = h.runtime();
        const c = r ? cursorOf(h, r) : null;
        if (!c) return;
        try {
          if (h.controllerFor(r, c.path).getState().cellSelection) had = c.path;
        } catch {
          // The level went away.
        }
      }, true);
      document.addEventListener("click", (e) => {
        const path = had;
        const t = e.target;
        if (path === null || !(e as MouseEvent).shiftKey || !(t instanceof Element) || !t.closest(SEL.cell)) return;
        queueMicrotask(() => {
          const r = h.runtime();
          try {
            if (r) h.cursorManagerFor(r).clearCellRange(path);
          } catch {
            // The level went away.
          }
        });
      });
      return true;
    }
    case "clear-range-after-shift": {
      if (once(window, mode)) return true;
      document.addEventListener("click", (e) => {
        const t = e.target;
        if (!(e as MouseEvent).shiftKey || !(t instanceof Element) || !t.closest(SEL.cell)) return;
        queueMicrotask(() => {
          const r = h.runtime();
          const c = r ? cursorOf(h, r) : null;
          if (!c) return;
          try {
            h.cursorManagerFor(r).clearCellRange(c.path);
          } catch {
            // The level went away.
          }
        });
      });
      return true;
    }
    default:
      // A mode this file does not know is a typo in the URL: fail loudly (noActionErrors), never a silent miss.
      throw new Error("ra-break: unknown break mode \"" + mode + "\"");
  }
});
/* eslint-enable @typescript-eslint/no-explicit-any */

export const raBrokenActions = weighted([
  [400, reAnchoringActions],
  [10, actions(() => [breakPage()])],
]);
