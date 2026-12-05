// Preset column widths as the geometry model's pixel widths (FC-1).
//
// Today a preset width becomes a CSS grid track (`column-sizing.ts`), and the
// browser resolves it. The geometry model needs a pixel number per column
// instead. This maps each width to how the model decides it:
//
// - a resized column (an override) keeps its pixel width;
// - `compact`, `content` and `enum` end in `max-content` today, so they are
//   content-sized: the model computes them from the column's values,
//   formatted by the preset's own `format`, with the track's floor;
// - `numeric`, `date`, `timestamp` and `foreignKey` are `minmax(px, px)`
//   tracks. A CSS grid with room to spare grows such a track to its ceiling,
//   so the model uses the ceiling;
// - `fill`, a column with no preset, and `{ min }` with no ceiling share the
//   viewport's leftover width, as `1fr` does;
// - `{ track }` is arbitrary CSS the model cannot resolve without the DOM;
//   it gets `trackFallbackPx`.
//
// Internal: not exported from the package entry points yet.

import type { ColId } from "../core/types/identity";
import type { ColumnSchema } from "../core/types/schema";
import type {
  ColumnInput,
  ColumnWidthSource,
  LevelColumnsInput,
  Px,
} from "../core/geometry";
import {
  clampColumnPixelWidth,
  DEFAULT_COLUMN_RESIZE_MIN_PX,
  namedWidthBounds,
  type ColumnSizingOverrides,
} from "./column-sizing";
import { preset, presetRuntime } from "./preset";
import type { ColumnWidth, ColumnWidthMinimums } from "./types";

/** The cell's horizontal padding, `--nua-cell-padding`'s default. */
export const DEFAULT_CELL_PADDING_PX = 20;
export const DEFAULT_TRACK_FALLBACK_PX = 160;

export type GeometryColumnsOptions = {
  readonly overrides?: ColumnSizingOverrides;
  readonly minWidths?: ColumnWidthMinimums;
  readonly minPx?: Px;
  /** Columns frozen at the start, counting the row-header gutter. */
  readonly frozenCount?: number;
  /** A row-header gutter that is not a schema column, drawn first. */
  readonly rowHeaderGutter?: { readonly colId: ColId; readonly widthPx: Px };
  /** Horizontal padding of a cell, added to a content width. */
  readonly cellPaddingPx?: Px;
  readonly trackFallbackPx?: Px;
};

export function geometryColumnsFor(
  columns: readonly ColumnSchema[],
  options: GeometryColumnsOptions = {},
): LevelColumnsInput {
  const out: ColumnInput[] = [];
  if (options.rowHeaderGutter) {
    out.push({
      colId: options.rowHeaderGutter.colId,
      width: { kind: "px", px: options.rowHeaderGutter.widthPx },
    });
  }
  for (const column of columns) {
    out.push({ colId: column.id, width: widthSourceFor(column, options) });
  }
  return {
    columns: out,
    frozenCount: options.frozenCount ?? (options.rowHeaderGutter ? 1 : 0),
  };
}

function widthSourceFor(
  column: ColumnSchema,
  options: GeometryColumnsOptions,
): ColumnWidthSource {
  const override = options.overrides?.[column.id];
  if (override !== undefined) {
    return {
      kind: "px",
      px: clampColumnPixelWidth(
        override,
        options.minPx ?? DEFAULT_COLUMN_RESIZE_MIN_PX,
      ),
    };
  }
  const width: ColumnWidth | undefined = preset(column)?.layout.width;
  if (!width) return { kind: "fill", minPx: 0 };
  if (typeof width === "object" && "track" in width) {
    return {
      kind: "px",
      px: options.trackFallbackPx ?? DEFAULT_TRACK_FALLBACK_PX,
    };
  }
  if (typeof width === "object") {
    const max = width.max ?? width.ideal;
    return max === undefined
      ? { kind: "fill", minPx: width.min ?? 0 }
      : { kind: "px", px: Math.max(max, width.min ?? 0) };
  }
  const { min, max } = namedWidthBounds(width, options.minWidths);
  if (max === "1fr") return { kind: "fill", minPx: min ?? 0 };
  if (typeof max === "number") return { kind: "px", px: max };
  const format = presetRuntime(column)?.valueCodec.format ?? defaultFormat;
  return {
    kind: "content",
    rule: {
      format,
      headerText: column.name,
      paddingPx: options.cellPaddingPx ?? DEFAULT_CELL_PADDING_PX,
      minPx: min ?? 0,
      maxPx: Infinity,
    },
  };
}

function defaultFormat(value: unknown): string {
  return value == null ? "" : String(value);
}
