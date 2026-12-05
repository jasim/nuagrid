// Column geometry of one level: the pixel width of each column in column
// order, the frozen-column count, and the offsets that follow.
//
// Columns are laid out side by side, frozen ones first. A frozen column
// stays in view; the rest form the scrolling part. Horizontal windowing and
// keyboard scrolling work in the scrolling part's own coordinates, with the
// frozen width taken off, so the queries come in both forms.
//
// A level has at most a few thousand columns, so offsets are a plain prefix
// array rebuilt in O(columns) on any change. A Fenwick tree would only pay
// off for many single-width changes per frame, and a column resize makes
// one.

import type { ColId } from "../types/identity";
import type { ColumnPlacement, HorizontalViewport, Px } from "./types";

export type ResolvedColumn = {
  readonly colId: ColId;
  readonly width: Px;
};

export type LevelColumnsView = {
  columnCount(): number;
  frozenCount(): number;
  /** Width of the frozen columns together. */
  frozenWidth(): Px;
  /** Width of the scrolling part: every column after the frozen ones. */
  scrollingWidth(): Px;
  totalWidth(): Px;
  columnIds(): readonly ColId[];
  placement(colId: ColId): ColumnPlacement | null;
  placementAt(index: number): ColumnPlacement;
  /** The column at a level x offset, frozen columns included. */
  columnAt(x: Px): ColumnPlacement | null;
  /**
   * The scrolling column at an x offset of the scrolling part: `x` is
   * measured from the left edge of the first scrolling column, as
   * `scrollLeft + (viewportX - frozenWidth)`. Null when nothing scrolls.
   */
  scrollingColumnAt(x: Px): ColumnPlacement | null;
  /**
   * The scroll offset that shows `colId` in `viewport`. A frozen column is
   * always in view, so it gives `viewport.scrollLeft`. A scrolling column
   * is brought clear of the frozen width: aligned left if it is to the
   * left, aligned right if it is to the right (left if it is wider than the
   * scrolling viewport), and left alone if it is already in view.
   */
  revealScrollLeft(colId: ColId, viewport: HorizontalViewport): Px;
};

export type LevelColumnGeometry = LevelColumnsView & {
  /** Replaces the columns. Returns whether any placement changed. */
  setColumns(columns: readonly ResolvedColumn[], frozenCount: number): boolean;
};

export function createLevelColumnGeometry(): LevelColumnGeometry {
  let ids: readonly ColId[] = [];
  let widths = new Float64Array(0);
  // lefts[i] = sum of widths[0 .. i - 1]; lefts[count] = total.
  let lefts = new Float64Array(1);
  let frozen = 0;
  let indexById = new Map<ColId, number>();

  function placementAt(index: number): ColumnPlacement {
    const isFrozen = index < frozen;
    return {
      colId: ids[index],
      index,
      left: lefts[index],
      width: widths[index],
      frozen: isFrozen,
      scrollingLeft: isFrozen ? null : lefts[index] - lefts[frozen],
    };
  }

  // Index of the column holding level x, searching [from, to).
  function indexAt(x: Px, from: number, to: number): number {
    let lo = from;
    let hi = to - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lefts[mid] <= x) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  const view: LevelColumnGeometry = {
    columnCount: () => ids.length,
    frozenCount: () => frozen,
    frozenWidth: () => lefts[frozen],
    scrollingWidth: () => lefts[ids.length] - lefts[frozen],
    totalWidth: () => lefts[ids.length],
    columnIds: () => ids,
    placement(colId) {
      const index = indexById.get(colId);
      return index === undefined ? null : placementAt(index);
    },
    placementAt,
    columnAt(x) {
      if (ids.length === 0) return null;
      return placementAt(indexAt(Math.max(0, x), 0, ids.length));
    },
    scrollingColumnAt(x) {
      if (frozen >= ids.length) return null;
      return placementAt(
        indexAt(lefts[frozen] + Math.max(0, x), frozen, ids.length),
      );
    },
    revealScrollLeft(colId, viewport) {
      const index = indexById.get(colId);
      if (index === undefined || index < frozen) return viewport.scrollLeft;
      const span = Math.max(0, viewport.width - lefts[frozen]);
      const start = lefts[index] - lefts[frozen];
      const end = start + widths[index];
      let scrollLeft = viewport.scrollLeft;
      if (start < scrollLeft) scrollLeft = start;
      else if (end > scrollLeft + span) {
        scrollLeft = widths[index] > span ? start : end - span;
      }
      const maxScroll = Math.max(0, view.scrollingWidth() - span);
      return Math.min(maxScroll, Math.max(0, scrollLeft));
    },
    setColumns(columns, frozenCount) {
      const nextFrozen = Math.max(0, Math.min(frozenCount, columns.length));
      if (
        nextFrozen === frozen &&
        columns.length === ids.length &&
        columns.every(
          (column, i) => column.colId === ids[i] && column.width === widths[i],
        )
      ) {
        return false;
      }
      ids = columns.map((column) => column.colId);
      widths = Float64Array.from(columns, (column) => column.width);
      lefts = new Float64Array(columns.length + 1);
      for (let i = 0; i < columns.length; i++) {
        lefts[i + 1] = lefts[i] + widths[i];
      }
      frozen = nextFrozen;
      indexById = new Map(ids.map((id, i) => [id, i]));
      return true;
    },
  };
  return view;
}
