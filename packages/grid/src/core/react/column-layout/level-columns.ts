// What a level's columns are in the geometry model: their widths, the
// row-header gutter and the frozen count. The grid's virtualization host
// asks for this when the model registers a level.

import type { LevelColumnsInput, Px } from "../../geometry";
import { decomposePath, type GridPath } from "../../types/identity";
import type { ColumnSchema, LevelSchema, RowHeaderColumn } from "../../types/schema";
import type { ProbedStyles } from "./measure";
import {
  ROW_HEADER_GUTTER_ID,
  type LevelColumnWidthContext,
  type LevelColumnWidths,
} from "./types";

/** Header controls (sort indicator and its gap) a label leaves room for. */
const HEADER_CONTROLS_PX = 18;

/**
 * How many data columns of a level are frozen: `frozenColumns` counted
 * after the row-header column. A data-backed row-header column is always
 * frozen; if it is not first in the schema, every column before it is
 * frozen too, so the frozen part stays one run from the start.
 */
export function frozenDataColumnCount(
  schema: readonly ColumnSchema[],
  rowHeaderColumn: RowHeaderColumn,
  frozenColumns: number | undefined,
): number {
  const n = Math.max(0, Math.floor(frozenColumns ?? 0));
  if (typeof rowHeaderColumn === "object") {
    const index = schema.findIndex((c) => c.id === rowHeaderColumn.column);
    if (index >= 0) return Math.min(schema.length, Math.max(index + 1, n + 1));
  }
  return Math.min(schema.length, n);
}

/**
 * Width a header label needs in the level's header font: the text, the
 * header cell's padding and border, and the sort indicator. The one
 * definition both the geometry model (virtualization on) and the chrome's
 * CSS track list (virtualization off) floor their columns with.
 */
export function headerWidthOf(styles: ProbedStyles): (text: string) => Px {
  return (text) =>
    Math.ceil(
      styles.header.measurer.measure(text) + styles.header.chromePx + HEADER_CONTROLS_PX,
    );
}

/**
 * The model's columns for one level: from the chrome's width hook when it
 * has one, else every column sized from its plain text.
 */
export function levelColumnsInput(args: {
  path: GridPath;
  schema: LevelSchema;
  rowHeaderColumn: RowHeaderColumn;
  styles: ProbedStyles;
  levelColumnWidths: LevelColumnWidths | undefined;
}): LevelColumnsInput {
  const { path, schema, rowHeaderColumn, styles: s } = args;
  const depth = decomposePath(path).edges.length;
  const gutter =
    rowHeaderColumn === "empty-selectable-cell"
      ? {
          colId: ROW_HEADER_GUTTER_ID,
          widthPx: depth === 0 ? s.rowHeaderGutterPx : s.nestedRowHeaderGutterPx,
        }
      : null;
  const frozenDataColumns = frozenDataColumnCount(
    schema.columns,
    rowHeaderColumn,
    schema.frozenColumns,
  );
  const context: LevelColumnWidthContext = {
    path,
    levelName: schema.name,
    schema: schema.columns,
    rowHeaderColumn,
    frozenDataColumns,
    rowHeaderGutter: gutter,
    cellPaddingPx: s.cell.chromePx,
    headerWidth: headerWidthOf(s),
  };
  if (args.levelColumnWidths) return args.levelColumnWidths(context);
  return defaultLevelColumns(context);
}

/** Columns with no width hook: every column sized from its text. */
function defaultLevelColumns(context: LevelColumnWidthContext): LevelColumnsInput {
  const columns: LevelColumnsInput["columns"][number][] = [];
  if (context.rowHeaderGutter) {
    columns.push({
      colId: context.rowHeaderGutter.colId,
      width: { kind: "px", px: context.rowHeaderGutter.widthPx },
    });
  }
  for (const column of context.schema) {
    columns.push({
      colId: column.id,
      width: {
        kind: "content",
        rule: {
          format: (value) => (value == null ? "" : String(value)),
          paddingPx: context.cellPaddingPx,
          minPx: Math.max(48, context.headerWidth(column.name)),
          maxPx: 480,
        },
      },
    });
  }
  return {
    columns,
    frozenCount: (context.rowHeaderGutter ? 1 : 0) + context.frozenDataColumns,
  };
}
