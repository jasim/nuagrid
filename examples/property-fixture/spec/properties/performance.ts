// Speed rules. They count work, never time it: Bombadil's instrumentation
// changes timing, but not how many things the grid redraws.
//
// Three tiers, from coarse to fine:
// - No remounts: a row shown in two consecutive states is the same DOM
//   element (the grid never throws rows away and rebuilds them).
// - DOM writes: an arrow key writes only inside rows whose interaction
//   state (active, selected, a cell's cursor or range status) changed.
// - Render counts (needs the peek-inside window): an arrow key re-renders
//   only rows whose state changed and, as specified, only cells whose
//   status changed; when nothing visible changed no row was redrawn.
//
// Runs in Bombadil's engine (plain ES2021, no DOM). Every rule reads the
// `perf` reader (extract/performance.ts), whose numbers are "since the
// previous captured state", plus the shared `selection`, `editor` and
// `epoch` readers. A state with nothing to compare against (the first state
// of a page, the state after the grid is removed and put back) passes. The
// render-count rules pass when the window is absent: their fields are then
// null.
//
// No rule holds a budget fitted to what the grid costs today. Each says
// where work may happen (locality: in the rows and cells the key changed,
// read from the rendered DOM), so the allowance is whatever the key
// visibly did and nothing more, at any row count.
import { always, next, type Formula } from "@antithesishq/bombadil";
import { editor, epoch } from "../extract/core.ts";
import { debug } from "../extract/debug.ts";
import { perf, type PerfSnapshot } from "../extract/performance.ts";
import { currentAction, type NormalAction } from "../lib/formulas.ts";

const ARROWS: Record<number, string> = { 37: "ArrowLeft", 38: "ArrowUp", 39: "ArrowRight", 40: "ArrowDown" };

function snap(): PerfSnapshot | null {
  const s = perf.current as unknown as PerfSnapshot | null;
  return s && s.calls ? s : null;
}

function editorsOpen(): number {
  const e = editor.current as { overlays?: number } | null;
  return (e && e.overlays) || 0;
}

/** The arrow key an action sent, plain (`PressKey`) or as a `key:<mods>+Arrow*` chord, or null. */
function arrowOf(a: NormalAction): { key: string; chord: boolean } | null {
  if (a.kind === "PressKey" && ARROWS[a.code]) return { key: ARROWS[a.code], chord: false };
  if (a.kind === "Custom" && a.name.indexOf("key:") === 0) {
    const key = a.name.slice(a.name.lastIndexOf("+") + 1);
    if (key.indexOf("Arrow") === 0) return { key, chord: true };
  }
  return null;
}

function horizontal(key: string): boolean {
  return key === "ArrowLeft" || key === "ArrowRight";
}

/** Left and Right expand and collapse in the master-detail presets, so they are not plain moves there. */
function expandsOnHorizontal(preset: string): boolean {
  return preset.indexOf("ROW_PRIMARY_MASTER_DETAIL") === 0;
}

type Before = { s: PerfSnapshot; epoch: string; editors: number; writes: number | null };

/** The bridge's cumulative `sourceApplyChangesCalls`, or null without the bridge. */
function writesNow(): number | null {
  const d = debug.current as { counters?: Record<string, number> } | null;
  const n = d && d.counters ? d.counters.sourceApplyChangesCalls : undefined;
  return typeof n === "number" ? n : null;
}

function before(): Before | null {
  const s = snap();
  if (!s) return null;
  return { s, epoch: String(epoch.current), editors: editorsOpen(), writes: writesNow() };
}

/** A transition over two consecutive states of one document; the step sees the state after. */
function perfStep(check: (b: Before, a: PerfSnapshot, action: NormalAction) => boolean): Formula {
  return always(() => {
    const b = before();
    return next(() => {
      const a = snap();
      if (!b || !a || !a.baseline || String(epoch.current) !== b.epoch) return true;
      return check(b, a, currentAction());
    });
  });
}

/**
 * Work that may belong to an earlier action: a
 * level loading or refreshing in either state, a write pending in the state
 * before, or a write that started or settled since (a REST response that
 * lands in a later state is charged to whatever action came before it).
 */
//
// A write that settled in the state before (`b.s.writeFlips`) can still
// re-render its row once more in the next state, so the state after a
// settle counts as late work too. So does a settle the reader saw in the
// state before without a write flip (`b.s.settled`): a level that went from
// busy to idle lets off the whole step (its rows are not named); a pending
// write that settled lets off only its rows (`elsewhere`).
function lateWork(b: Before, a: PerfSnapshot): boolean {
  return b.s.busy || a.busy || b.s.pendingWrites > 0 || (a.writeFlips !== null && a.writeFlips > 0) ||
    (b.s.writeFlips !== null && b.s.writeFlips > 0) || (b.s.settled && b.s.settledRows === null);
}

/**
 * The locality counts of the state after, less the part on rows whose
 * pending write settled in the state before (`settledElsewhere`): those may
 * re-render once more.
 */
function elsewhere(a: PerfSnapshot, field: "written" | "rendered" | "cells"): number | null {
  const n = field === "written" ? a.rowsWrittenElsewhere : field === "rendered" ? a.rowsRenderedElsewhere : a.cellRendersElsewhere;
  if (n === null) return null;
  return n - (a.settledElsewhere ? a.settledElsewhere[field] : 0);
}

// ---------------------------------------------------------------------------
// No remounts (no peek-inside window needed)

/**
 * @rule A row that stays on screen from one step to the next is the same
 *   element, never rebuilt from scratch.
 * @why Rebuilding rows is slow and loses things like scroll position, text
 *   selection and focus inside the row.
 *
 * Every row id displayed in two consecutive states is the same element, at
 * every level. A state without a baseline (load, reload, mount toggle)
 * passes. (A row collapsed away and expanded back, or filtered out and
 * back in, is a new element legitimately; no action does either within one
 * step.)
 *
 * Windowed: under a declared row window, a row can leave the window and
 * come back within one step (a jump, then a REST sort or filter landing
 * whose anchor correction scrolls back). Such a row is a new element
 * legitimately when a later task ran while it was out of the DOM
 * (`remountedAway` in extract/performance.ts). A row rebuilt within one
 * task, such as a window drawn for the wrong offset and corrected in the
 * same update, still fails.
 */
export const perfNoRemounts = always(() => {
  const s = snap();
  return !s || !s.baseline || s.remounted === null || s.remounted === 0;
});

/**
 * @rule The test's render counter is read exactly once per step.
 * @why A self-check: the render budgets below are only meaningful if "since
 *   the last step" means one step.
 *
 * The perf reader runs exactly once per captured state, so its "since the previous state" numbers mean what they say.
 *
 * Harness self-check, not a grid rule: only a change in Bombadil's extractor
 * scheduling can fail it, never grid behaviour (closed as by design in the
 * spec review; it stays so a scheduling change cannot silently void the
 * render budgets).
 */
export const perfExtractorOncePerState = always(() => {
  const b = snap();
  const e = String(epoch.current);
  return next(() => {
    const a = snap();
    if (!b || !a || String(epoch.current) !== e || a.calls === 1) return true;
    return a.calls === b.calls + 1;
  });
});

// ---------------------------------------------------------------------------
// Locality (DOM writes need no peek-inside window; renders do)

/**
 * When the locality rules apply: an arrow key (plain or a chord), no editor
 * open before or after, no popup before, no late work (`lateWork`), and not
 * a Left/Right that expands or collapses in a master-detail preset.
 */
function arrowMove(b: Before, a: PerfSnapshot, action: NormalAction): boolean {
  const arrow = arrowOf(action);
  if (!arrow) return false;
  if (b.editors > 0 || editorsOpen() > 0 || b.s.popup || lateWork(b, a)) return false;
  if (b.s.drafts > 0 || a.drafts > 0) return false;
  if (horizontal(arrow.key) && expandsOnHorizontal(a.preset)) return false;
  // Left and Right collapse and expand a group row (row grouping) in a row list.
  return !(horizontal(arrow.key) && b.s.active.indexOf("#group#") >= 0);
}

/**
 * @rule An arrow key changes the page only inside rows whose cursor, range
 *   or selection state changed.
 * @why Moving the cursor should cost the same in a grid of 20 rows or 20,000:
 *   rows the key did not touch must not be written to.
 *
 * After an arrow key (plain or a modified chord, see `arrowMove`), no row
 * displayed in both states with the same element had a DOM mutation unless
 * its interaction state changed: `data-row-active`, `data-row-selected`,
 * `data-row-interaction-status`, or the `data-cell-status` of one of its
 * cells (`rowState` in extract/performance.ts). The allowance is what the
 * key visibly did, so a Shift+Ctrl+Arrow over many rows may write to all of
 * them, and a write of an unchanged value to an untouched row fails. A row
 * whose pending write settled in the state before is not counted (`lateWork`).
 */
export const perfArrowKeyDomWrites = perfStep((b, a, action) => {
  if (!arrowMove(b, a, action) || a.overflow || a.rowsWrittenElsewhere === null) return true;
  return elsewhere(a, "written") === 0;
});

/**
 * @rule An arrow key re-renders only rows whose cursor, range or selection
 *   state changed, and no cell of any other row.
 * @why Re-rendering rows the key did not touch makes large grids sluggish.
 *
 * After an arrow key (`arrowMove`), with the peek-inside window: no row
 * displayed in both states with the same element re-rendered, and no cell
 * of such a row re-rendered, unless the row's interaction state changed
 * (see `perfArrowKeyDomWrites`). Rows and cells that mounted in this state
 * are not counted, nor a row whose pending write settled in the state before
 * (`lateWork`).
 */
export const perfArrowKeyRenders = perfStep((b, a, action) => {
  if (!arrowMove(b, a, action)) return true;
  if (a.rowsRenderedElsewhere === null || a.cellRendersElsewhere === null) return true; // no bridge
  return elsewhere(a, "rendered") === 0 && elsewhere(a, "cells") === 0;
});

/**
 * @rule An arrow key re-renders only the cells whose cursor or range status
 *   changed.
 * @why A cell whose look did not change has nothing to redraw; re-rendering
 *   whole rows on every cursor move is what keeps wide grids slow.
 * @bug 08
 *
 * After an arrow key (`arrowMove`), with the peek-inside window: every cell
 * re-render in a row displayed in both states with the same element is a
 * cell whose `data-cell-status` changed. Known failure: bug 08 (full-row
 * re-render performance) re-renders every cell of the rows the cursor left
 * and entered. Not in the main specs; run
 * `spec/scratch/10-performance-known.ts` or `spec/known-properties.ts`.
 */
export const perfArrowKeyRendersOnlyChangedCells = perfStep((b, a, action) => {
  if (!arrowMove(b, a, action) || a.cellRendersUnchanged === null) return true;
  return a.cellRendersUnchanged === 0;
});

/**
 * @rule When nothing visible changes, no row re-renders.
 * @why Work that changes nothing on screen is pure cost: scrolling, resizing
 *   and keys that do nothing should be free.
 *
 * Nothing visible changed: when no row kept from the previous state (same
 * element) had its own DOM changed (no attribute other than a cell's status
 * flip, no text, no children), there is no late work (`lateWork`) and no
 * write reached the source, no kept row re-rendered (`rowRendersKept`).
 * Covers horizontal cursor moves, no-op keys, vertical scrolls (also those
 * that mount or unmount rows: a mounted row is not kept, so the grid's index
 * write on it does not excuse the step), viewport resize and focus leaving
 * the grid. A step that changes a kept row's own DOM is left out
 * (`keptRowsTouched`): an `aria-rowindex` rewrite after rows were inserted
 * above, or a horizontal window move that mounts cells inside kept rows.
 * `source=rest` states are left out: a refetch that returns the same data has
 * not been measured yet.
 *
 * Writes are left out: a write of a value equal to the current one (an
 * edit committed unchanged, Delete on an empty cell) re-renders its row
 * once with no DOM change. Render counts for edits belong in the grid's
 * Vitest suites.
 */
export const perfNothingVisibleNoRowRenders = perfStep((b, a) => {
  if (a.rowRendersKept === null || a.keptRowsTouched === null) return true;
  if (a.source !== "memory" || lateWork(b, a) || a.overflow) return true;
  if (b.writes === null || writesNow() === null || writesNow() !== b.writes) return true;
  if (a.keptRowsTouched > 0) return true;
  return a.rowRendersKept === 0;
});
