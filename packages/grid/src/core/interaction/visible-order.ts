// Visible-order — the lazy view over runtime + coordinator state that
// names "what comes next under the cursor."
//
// Render and navigation must agree on order. Render reads `displayed.rows`
// and the child levels shown under each row (`runtime.shownChildLevels`, the
// public `childLevels.shown()`) to interleave the DOM (see GridLevel.tsx).
// Navigation reads exactly the same inputs through this module. There is no
// `VisibleTree` and no store of its own — every call walks the live state.
//
// The module exposes two orthogonal motion primitives. Row motion
// crosses levels; column motion stays within a path. Compound keystrokes
// (Tab overflow, Page, Home/End) compose them at the dispatch layer.
// Each primitive has one reason to change.
//
// `resolveVisibleRowNavigation` is the only primitive that can land on a
// different schema, so it owns column-on-landing through `colPolicy`. The
// dispatch layer never overrides the result — the rule lives in one place,
// picked by the caller.

import type { ColumnSchema, LevelSchema } from "../types/schema";
import {
  presentationColumnOrder,
  type GridPresentation,
} from "../types/presentation";
import type { CellCursor, ColId, GridPath, RowId } from "../types/identity";
import { hasLoaded } from "../data-sources/types";
import { makeRowId, rootPath, rowKeyOfRowId } from "../types/identity";
import type { LevelRowKind } from "../types/level-row";
import {
  canHoldCellCursor,
  canHoldRowCursor,
} from "../types/level-row-traversal";
import type { RowCursor } from "../types/row-selection";
import { capabilitiesFor, type RowCapabilities } from "../types/capabilities";
import type { ColPolicy, RowDirection } from "../types/action";
import type { RuntimeKernel } from "../runtime/runtime";

export type { ColPolicy, RowDirection } from "../types/action";

export type ColDirection = "left" | "right" | "start" | "end";
export type NavigationOverflow = "previous" | "next";

export type CellRowNavigationResult = {
  target: CellCursor | null;
  overflow: NavigationOverflow | null;
};

export type RowNavigationResult = {
  target: RowCursor | null;
  overflow: NavigationOverflow | null;
};

type CapabilitiesFn = (kind: LevelRowKind) => RowCapabilities;

// One step of the visible sequence: a focusable row at a path. Child levels
// that have not loaded yet render only a status band and contribute no steps; non-focusable
// rows (footer, etc.) likewise render but step through.
type RowStep = { path: GridPath; rowId: RowId };

// Lazy walk over the live tree. Yields every row in display order, then
// recurses into the child levels shown under it whose source has loaded (the
// same rule that mounts a nested grid, so a refreshing level's rows stay
// reachable). Non-focusable rows are yielded too — the caller filters
// per its own rule (cursor motion skips them; index lookup needs them).
export function* visibleRows(
  runtime: RuntimeKernel,
  path: GridPath,
): Generator<RowStep> {
  const shown = runtime.shownChildLevels(path);
  for (const row of runtime.displayedRowsFor(path).rows) {
    yield { path, rowId: row.id };
    for (const child of shown.get(row.id) ?? []) {
      if (!hasLoaded(runtime.sourceStateFor(child.path))) continue;
      yield* visibleRows(runtime, child.path);
    }
  }
}

function rootPathOf(runtime: RuntimeKernel): GridPath {
  return rootPath(runtime.schemaTopology.rootLevelName);
}

// Materialize the visible sequence. The traversal is O(visible rows
// walked). For today's data sizes and keystroke cadence this is cheap;
// if a profile shows hot, the call site can swap in an iterator-based
// walk that short-circuits at the target. Persisting state would re-
// introduce the divergence this module exists to prevent.
function collect(runtime: RuntimeKernel): RowStep[] {
  return Array.from(visibleRows(runtime, rootPathOf(runtime)));
}

function indexOfStep(steps: RowStep[], path: GridPath, rowId: RowId): number {
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].path === path && steps[i].rowId === rowId) return i;
  }
  return -1;
}

// Walk steps from `fromIndex` in `step` direction (+1 / -1) and return
// the first focusable row. `fromIndex` is exclusive. Returns null if
// the search exhausts without finding a focusable row.
function nextFocusableStep(
  steps: RowStep[],
  fromIndex: number,
  step: 1 | -1,
  runtime: RuntimeKernel,
  capabilities: CapabilitiesFn,
): RowStep | null {
  for (let i = fromIndex + step; i >= 0 && i < steps.length; i += step) {
    const s = steps[i];
    if (canHoldCellCursor(runtime.displayedRowsFor(s.path), s.rowId, capabilities)) {
      return s;
    }
  }
  return null;
}

function firstFocusableStep(
  steps: RowStep[],
  runtime: RuntimeKernel,
  capabilities: CapabilitiesFn,
): RowStep | null {
  return nextFocusableStep(steps, -1, 1, runtime, capabilities);
}

function lastFocusableStep(
  steps: RowStep[],
  runtime: RuntimeKernel,
  capabilities: CapabilitiesFn,
): RowStep | null {
  return nextFocusableStep(steps, steps.length, -1, runtime, capabilities);
}

// The first column whose row capabilities allow focus on the target row.
// All schema columns are equally valid focus targets today (column-level
// focusability does not exist yet); the row's focusability has already
// been confirmed by the caller. Keeping this as a named seam means a
// future "non-focusable column" feature lands in one place.
function firstColumn(cols: readonly ColumnSchema[]): ColId | null {
  return cols.length > 0 ? cols[0].id : null;
}

function lastColumn(cols: readonly ColumnSchema[]): ColId | null {
  return cols.length > 0 ? cols[cols.length - 1].id : null;
}

function hasColumn(cols: readonly ColumnSchema[], colId: ColId): boolean {
  for (const c of cols) {
    if (c.id === colId) return true;
  }
  return false;
}

// `columns` must be in rendered order (see `presentationColumnOrder`), so
// "first" and "last" mean what the user sees.
export function resolveLandingColumn(
  columns: readonly ColumnSchema[],
  sourceColId: ColId,
  policy: ColPolicy,
): ColId | null {
  if (policy === "first") return firstColumn(columns);
  if (policy === "last") return lastColumn(columns);
  return hasColumn(columns, sourceColId) ? sourceColId : firstColumn(columns);
}

function makeCursor(
  step: RowStep,
  runtime: RuntimeKernel,
  sourceColId: ColId,
  policy: ColPolicy,
  presentation: GridPresentation,
): CellCursor | null {
  const targetColumns = presentationColumnOrder(
    runtime.schemaAt(step.path).columns,
    presentation,
  );
  const colId = resolveLandingColumn(targetColumns, sourceColId, policy);
  if (colId === null) return null;
  return { path: step.path, rowId: step.rowId, colId };
}

// `delta` jump that snaps onto a focusable row. We aim at
// `(currentIndex + delta)` clamped to range, then step toward the
// requested side from there; if that exhausts, step the other way.
// Mirrors the page-hop helper that lived in `key-handling.ts`, but
// across the cross-level visible sequence.
function deltaHop(
  steps: RowStep[],
  fromIndex: number,
  delta: number,
  runtime: RuntimeKernel,
  capabilities: CapabilitiesFn,
): RowStep | null {
  if (steps.length === 0) return null;
  const target = Math.max(0, Math.min(steps.length - 1, fromIndex + delta));
  const step: 1 | -1 = delta >= 0 ? 1 : -1;
  const back: 1 | -1 = step === 1 ? -1 : 1;
  return (
    nextFocusableStep(steps, target - step, step, runtime, capabilities) ??
    nextFocusableStep(steps, target - back, back, runtime, capabilities)
  );
}

function firstReachableIndex(
  steps: RowStep[],
  isReachable: (step: RowStep) => boolean,
): number {
  return steps.findIndex(isReachable);
}

function lastReachableIndex(
  steps: RowStep[],
  isReachable: (step: RowStep) => boolean,
): number {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    if (isReachable(steps[index])) return index;
  }
  return -1;
}

function deltaOverflow(
  steps: RowStep[],
  fromIndex: number,
  delta: number,
  isReachable: (step: RowStep) => boolean,
): NavigationOverflow | null {
  if (delta === 0) return null;
  const first = firstReachableIndex(steps, isReachable);
  const last = lastReachableIndex(steps, isReachable);
  if (first < 0 || last < 0) return delta < 0 ? "previous" : "next";
  // From the middle of a short page, PageDown should first land on the last
  // reachable row the user can see. Only a second PageDown from that edge
  // should ask the app for another page.
  if (delta < 0 && fromIndex <= first) return "previous";
  if (delta > 0 && fromIndex >= last) return "next";
  return null;
}

export type NextVisibleRowDeps = {
  capabilitiesFor: CapabilitiesFn;
  // Landings resolve their column against this presentation's rendered order.
  presentation: GridPresentation;
};

// Cross-level row motion. The runtime is read directly (no synthetic context
// object) — every input the walk needs already lives on it. `colPolicy`
// chooses the column on landing; the dispatch layer never second-guesses the
// result.
export function resolveVisibleRowNavigation(
  runtime: RuntimeKernel,
  from: CellCursor,
  dir: RowDirection,
  colPolicy: ColPolicy,
  deps: NextVisibleRowDeps,
): CellRowNavigationResult {
  const { capabilitiesFor, presentation } = deps;
  const steps = collect(runtime);
  const idx = indexOfStep(steps, from.path, from.rowId);

  let target: RowStep | null;
  let overflow: NavigationOverflow | null = null;
  if (dir === "first") {
    target = firstFocusableStep(steps, runtime, capabilitiesFor);
  } else if (dir === "last") {
    target = lastFocusableStep(steps, runtime, capabilitiesFor);
  } else if (dir === "up") {
    if (idx < 0) return { target: null, overflow: null };
    target = nextFocusableStep(steps, idx, -1, runtime, capabilitiesFor);
    if (!target) overflow = "previous";
  } else if (dir === "down") {
    if (idx < 0) return { target: null, overflow: null };
    target = nextFocusableStep(steps, idx, 1, runtime, capabilitiesFor);
    if (!target) overflow = "next";
  } else {
    if (idx < 0) return { target: null, overflow: null };
    overflow = deltaOverflow(steps, idx, dir.delta, (step) =>
      canHoldCellCursor(
        runtime.displayedRowsFor(step.path),
        step.rowId,
        capabilitiesFor,
      ),
    );
    if (overflow) return { target: null, overflow };
    target = deltaHop(steps, idx, dir.delta, runtime, capabilitiesFor);
  }

  if (!target) return { target: null, overflow };
  if (target.path === from.path && target.rowId === from.rowId) {
    return { target: null, overflow: null };
  }
  return {
    target: makeCursor(target, runtime, from.colId, colPolicy, presentation),
    overflow: null,
  };
}

export function resolveRowSelectableNavigation(
  runtime: RuntimeKernel,
  from: RowCursor,
  direction: "up" | "down" | "first" | "last" | { delta: number },
): RowNavigationResult {
  const steps = collect(runtime);
  const idx = indexOfStep(steps, from.path, from.rowId);
  let target: RowStep | null;
  let overflow: NavigationOverflow | null = null;
  if (direction === "first") {
    target = nextRowSelectableStep(steps, -1, 1, runtime);
  } else if (direction === "last") {
    target = nextRowSelectableStep(steps, steps.length, -1, runtime);
  } else if (direction === "up") {
    if (idx < 0) return { target: null, overflow: null };
    target = nextRowSelectableStep(steps, idx, -1, runtime);
    if (!target) overflow = "previous";
  } else if (direction === "down") {
    if (idx < 0) return { target: null, overflow: null };
    target = nextRowSelectableStep(steps, idx, 1, runtime);
    if (!target) overflow = "next";
  } else {
    if (idx < 0) return { target: null, overflow: null };
    overflow = deltaOverflow(steps, idx, direction.delta, (step) =>
      canHoldRowCursor(
        runtime.displayedRowsFor(step.path),
        step.rowId,
        capabilitiesFor,
      ),
    );
    if (overflow) return { target: null, overflow };
    target = rowDeltaHop(steps, idx, direction.delta, runtime);
  }
  if (!target) return { target: null, overflow };
  if (target.path === from.path && target.rowId === from.rowId) {
    return { target: null, overflow: null };
  }
  return { target, overflow: null };
}

function nextRowSelectableStep(
  steps: RowStep[],
  fromIndex: number,
  step: 1 | -1,
  runtime: RuntimeKernel,
): RowStep | null {
  for (let i = fromIndex + step; i >= 0 && i < steps.length; i += step) {
    const s = steps[i];
    if (
      canHoldRowCursor(runtime.displayedRowsFor(s.path), s.rowId, capabilitiesFor)
    ) {
      return s;
    }
  }
  return null;
}

function rowDeltaHop(
  steps: RowStep[],
  fromIndex: number,
  delta: number,
  runtime: RuntimeKernel,
): RowStep | null {
  if (steps.length === 0) return null;
  const target = Math.max(0, Math.min(steps.length - 1, fromIndex + delta));
  const step: 1 | -1 = delta >= 0 ? 1 : -1;
  const back: 1 | -1 = step === 1 ? -1 : 1;
  return (
    nextRowSelectableStep(steps, target - step, step, runtime) ??
    nextRowSelectableStep(steps, target - back, back, runtime)
  );
}

// Path-local column motion. Returns the next ColId in the level's
// schema or null on overflow. Tab dispatch uses null to fall through
// to a row move.
export function nextColumn(
  schema: LevelSchema,
  fromColId: ColId,
  dir: ColDirection,
): ColId | null {
  const cols: readonly ColumnSchema[] = schema.columns;
  if (cols.length === 0) return null;
  const idx = cols.findIndex((c) => c.id === fromColId);
  switch (dir) {
    case "left":
      return idx > 0 ? cols[idx - 1].id : null;
    case "right":
      return idx >= 0 && idx < cols.length - 1 ? cols[idx + 1].id : null;
    case "start":
      return cols[0].id;
    case "end":
      return cols[cols.length - 1].id;
  }
}

// Convenience: derive a `RowId` from a path + rowKey, matching the
// tagged `RowId = ${GridPath}#${LevelRowKind}#${RowKey}` invariant.
// Re-exported so callers
// composing visible-order calls don't need to reach into `identity.ts`.
export { makeRowId, rowKeyOfRowId };
