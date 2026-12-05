// Which rows of a level are expanded. Tree and grouped levels
// (`runtime/displayed-tree-expansion.ts`) and levels with child levels
// (`LevelSchema.childLevels`) store one view per path each, and all use these
// operations on it.

import type { RowId } from "./identity";

/**
 * Which rows are expanded. A row is expanded when `defaultExpanded` and
 * `toggled.has(rowId)` differ, so rows that arrive later follow the default
 * without anyone expanding them. In a tree level, only a row with children
 * can be expanded.
 */
export type ExpansionView = {
  readonly defaultExpanded: boolean;
  readonly toggled: ReadonlySet<RowId>;
};

/** Whether `rowId` is expanded in `expansion`. */
export function isRowExpanded(expansion: ExpansionView, rowId: RowId): boolean {
  return expansion.defaultExpanded !== expansion.toggled.has(rowId);
}

/**
 * The only rows `expansion` can expand, or null when any row can: under a
 * collapsed default, a row is expanded only if it is toggled.
 */
export function onlyExpandableRowIds(
  expansion: ExpansionView,
): ReadonlySet<RowId> | null {
  return expansion.defaultExpanded ? null : expansion.toggled;
}

/** The toggles of a view in which every row follows the default. */
export const NO_TOGGLES: ReadonlySet<RowId> = new Set();

const ALL_EXPANDED: ExpansionView = Object.freeze({
  defaultExpanded: true,
  toggled: NO_TOGGLES,
});
const ALL_COLLAPSED: ExpansionView = Object.freeze({
  defaultExpanded: false,
  toggled: NO_TOGGLES,
});

/**
 * The view in which every row, including rows that load later, follows
 * `defaultExpanded`. The result is identity-stable for each value.
 */
export function initialExpansion(defaultExpanded: boolean): ExpansionView {
  return defaultExpanded ? ALL_EXPANDED : ALL_COLLAPSED;
}

/**
 * The view with `rowId` expanded or collapsed. Returns `expansion` itself
 * when the row already is.
 */
export function withRowExpanded(
  expansion: ExpansionView,
  rowId: RowId,
  expanded: boolean,
): ExpansionView {
  if (isRowExpanded(expansion, rowId) === expanded) return expansion;
  const toggled = new Set(expansion.toggled);
  if (toggled.has(rowId)) toggled.delete(rowId);
  else toggled.add(rowId);
  return Object.freeze({ ...expansion, toggled });
}

/**
 * The view in which every row is expanded, or every row collapsed, including
 * rows that load later. Returns `expansion` itself when it already is.
 */
export function withAllRowsExpanded(
  expansion: ExpansionView,
  expanded: boolean,
): ExpansionView {
  if (expansion.defaultExpanded === expanded && expansion.toggled.size === 0) {
    return expansion;
  }
  return initialExpansion(expanded);
}

/**
 * The view without the toggles of rows that `isPresent` rejects, such as rows
 * that left the snapshot. Returns `expansion` itself when none is removed.
 */
export function pruneExpansionView(
  expansion: ExpansionView,
  isPresent: (rowId: RowId) => boolean,
): ExpansionView {
  if (expansion.toggled.size === 0) return expansion;
  const kept = Array.from(expansion.toggled).filter(isPresent);
  if (kept.length === expansion.toggled.size) return expansion;
  return Object.freeze({ ...expansion, toggled: new Set(kept) });
}
