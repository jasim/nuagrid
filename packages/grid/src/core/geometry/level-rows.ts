// Row geometry of one level: the height of every displayed row, in display
// order, and the offsets that follow from them.
//
// Each displayed row owns one slot. A slot is the row itself followed by the
// block of child levels shown under it when it is expanded (header, status
// band, rows and empty state of each child level). Folding the block into its
// row's slot means expanding or collapsing a row with child levels is one
// O(log n) size change, not an insertion. A tree level has no child levels:
// its rows, children included, are just rows in one list.
//
// Rows are keyed by `RowId`, never by index. Measured heights live in a map
// by id, so they survive a sort, a filter or an insert above. A row that was
// never measured has the estimate.

import type { RowId } from "../types/identity";
import { createSizeIndex, type SizeIndex } from "./size-index";
import type {
  GeometryRow,
  LevelRowsInput,
  Px,
  RowHeightEstimate,
  RowPlacement,
} from "./types";

/** What one `setRows` call changed, for callers that keep derived state. */
export type RowsDiff = {
  /** Rows at the start that are the same objects as before. */
  readonly unchangedPrefix: number;
  /** Rows at the end that are the same objects as before. */
  readonly unchangedSuffix: number;
  readonly added: readonly GeometryRow[];
  readonly removed: readonly GeometryRow[];
  /** Rows kept by id whose row object changed (a write, a refresh). */
  readonly changed: readonly { before: GeometryRow; after: GeometryRow }[];
  /** Whether any row's slot moved or changed size. */
  readonly offsetsChanged: boolean;
};

export const NO_ROWS_DIFF: RowsDiff = Object.freeze({
  unchangedPrefix: 0,
  unchangedSuffix: 0,
  added: [],
  removed: [],
  changed: [],
  offsetsChanged: false,
});

/** Which part of a row's slot an offset falls in. */
export type SlotHit = {
  readonly index: number;
  readonly rowId: RowId;
  readonly part: "row" | "childLevels";
  /** Level-local top of the part found. */
  readonly top: Px;
  readonly height: Px;
};

export type LevelRowGeometry = {
  rowCount(): number;
  rows(): readonly GeometryRow[];
  /** Replaces the displayed rows. Heights carry over by row id. */
  setRows(input: LevelRowsInput): RowsDiff;
  /** Records a measured height. False when unchanged or not displayed. */
  setRowHeight(rowId: RowId, height: Px): boolean;
  /** Sets the height of the child-level block under a row. */
  setChildLevelsHeight(rowId: RowId, height: Px): boolean;
  childLevelsHeight(rowId: RowId): Px;
  totalHeight(): Px;
  /** The rows' positions by id, as the last `setRows` gave or built them. */
  indexById(): ReadonlyMap<RowId, number>;
  indexOf(rowId: RowId): number | undefined;
  placement(rowId: RowId): RowPlacement | null;
  placementAt(index: number): RowPlacement;
  /** The slot part holding a level-local offset; null for an empty level. */
  slotAt(offset: Px): SlotHit | null;
};

export function createLevelRowGeometry(
  estimate: RowHeightEstimate,
): LevelRowGeometry {
  const estimateFor =
    typeof estimate === "number" ? () => estimate : estimate;

  let rows: readonly GeometryRow[] = [];
  let indexById: ReadonlyMap<RowId, number> = new Map();
  let rowHeights = new Float64Array(0);
  let blockHeights = new Float64Array(0);
  let slots: SizeIndex = createSizeIndex(new Float64Array(0));
  const measured = new Map<RowId, Px>();
  const blocks = new Map<RowId, Px>();

  function heightFor(row: GeometryRow): Px {
    return measured.get(row.id) ?? estimateFor(row);
  }

  function placementAt(index: number): RowPlacement {
    const row = rows[index];
    return {
      rowId: row.id,
      index,
      top: slots.offsetOf(index),
      height: rowHeights[index],
      childLevelsHeight: blockHeights[index],
      measured: measured.has(row.id),
    };
  }

  function setRows(input: LevelRowsInput): RowsDiff {
    const next = input.rows;
    if (next === rows) return NO_ROWS_DIFF;
    const nextIndex = input.indexById ?? indexRows(next);
    const previous = rows;
    const previousIndex = indexById;
    const previousRowHeights = rowHeights;
    const previousBlockHeights = blockHeights;

    // Same row objects at both ends keep their stored heights. Only the rows
    // between need a lookup by id. A cell write or a tree expand touches a
    // short run in the middle; a sort or a refetch touches everything.
    const shorter = Math.min(previous.length, next.length);
    let prefix = 0;
    while (prefix < shorter && previous[prefix] === next[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < shorter - prefix &&
      previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
    ) {
      suffix++;
    }

    const count = next.length;
    const middleEnd = count - suffix;
    const middleRowHeights = new Float64Array(middleEnd - prefix);
    const middleBlockHeights = new Float64Array(middleEnd - prefix);
    const added: GeometryRow[] = [];
    const changed: { before: GeometryRow; after: GeometryRow }[] = [];
    let offsetsChanged = previous.length !== count;
    for (let i = prefix; i < middleEnd; i++) {
      const row = next[i];
      const height = heightFor(row);
      const block = blocks.get(row.id) ?? 0;
      middleRowHeights[i - prefix] = height;
      middleBlockHeights[i - prefix] = block;
      const previousAt = previousIndex.get(row.id);
      if (previousAt === undefined) added.push(row);
      else if (previous[previousAt] !== row) {
        changed.push({ before: previous[previousAt], after: row });
      }
      offsetsChanged ||=
        previousAt !== i ||
        height !== previousRowHeights[i] ||
        block !== previousBlockHeights[i];
    }
    const removed: GeometryRow[] = [];
    for (let i = prefix; i < previous.length - suffix; i++) {
      const row = previous[i];
      if (!nextIndex.has(row.id)) removed.push(row);
    }

    rows = next;
    indexById = nextIndex;
    // A write that leaves every slot where it was keeps the sizes and the
    // index as they are.
    if (offsetsChanged) {
      const nextRowHeights = new Float64Array(count);
      const nextBlockHeights = new Float64Array(count);
      nextRowHeights.set(previousRowHeights.subarray(0, prefix), 0);
      nextBlockHeights.set(previousBlockHeights.subarray(0, prefix), 0);
      nextRowHeights.set(middleRowHeights, prefix);
      nextBlockHeights.set(middleBlockHeights, prefix);
      nextRowHeights.set(
        previousRowHeights.subarray(previous.length - suffix),
        middleEnd,
      );
      nextBlockHeights.set(
        previousBlockHeights.subarray(previous.length - suffix),
        middleEnd,
      );
      rowHeights = nextRowHeights;
      blockHeights = nextBlockHeights;
      const slotSizes = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        slotSizes[i] = nextRowHeights[i] + nextBlockHeights[i];
      }
      slots = createSizeIndex(slotSizes);
    }

    for (const row of removed) blocks.delete(row.id);
    // Measurements of rows that left are kept, so a row that comes back
    // (a filter cleared, a tree row re-expanded) keeps its height. The map
    // is pruned once it holds far more rows than are displayed.
    if (measured.size > 2 * count + 1024) {
      for (const id of measured.keys()) {
        if (!nextIndex.has(id)) measured.delete(id);
      }
    }

    return {
      unchangedPrefix: prefix,
      unchangedSuffix: suffix,
      added,
      removed,
      changed,
      offsetsChanged,
    };
  }

  function updateSlot(index: number): boolean {
    return slots.setSize(index, rowHeights[index] + blockHeights[index]);
  }

  return {
    rowCount: () => rows.length,
    rows: () => rows,
    setRows,
    setRowHeight(rowId, height) {
      const index = indexById.get(rowId);
      if (index === undefined) return false;
      measured.set(rowId, height);
      if (rowHeights[index] === height) return false;
      rowHeights[index] = height;
      return updateSlot(index);
    },
    setChildLevelsHeight(rowId, height) {
      const index = indexById.get(rowId);
      if (index === undefined) return false;
      if (height === 0) blocks.delete(rowId);
      else blocks.set(rowId, height);
      if (blockHeights[index] === height) return false;
      blockHeights[index] = height;
      return updateSlot(index);
    },
    childLevelsHeight(rowId) {
      return blocks.get(rowId) ?? 0;
    },
    totalHeight: () => slots.total(),
    indexById: () => indexById,
    indexOf: (rowId) => indexById.get(rowId),
    placement(rowId) {
      const index = indexById.get(rowId);
      return index === undefined ? null : placementAt(index);
    },
    placementAt,
    slotAt(offset) {
      const index = slots.indexAt(offset);
      if (index < 0) return null;
      const top = slots.offsetOf(index);
      const rowHeight = rowHeights[index];
      const rowId = rows[index].id;
      if (offset - top < rowHeight || blockHeights[index] === 0) {
        return { index, rowId, part: "row", top, height: rowHeight };
      }
      return {
        index,
        rowId,
        part: "childLevels",
        top: top + rowHeight,
        height: blockHeights[index],
      };
    },
  };
}

function indexRows(rows: readonly GeometryRow[]): Map<RowId, number> {
  const index = new Map<RowId, number>();
  for (let i = 0; i < rows.length; i++) index.set(rows[i].id, i);
  return index;
}
