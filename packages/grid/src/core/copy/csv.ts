import { csvRow } from "./csv-row";
import type { GridRuntime } from "../runtime/runtime";
import type { GridPath } from "../types/identity";
import type { LevelRow } from "../types/level-row";
import type {
  ColumnSchema,
  GridColumnCopy,
  GridCopyColumn,
} from "../types/schema";
import { resolveCellSelectionRectangle } from "../types/selection";
import { presentationColumnOrder } from "../types/presentation";
import type { GridCopyTarget } from "./target";
import { clipboardLines, tsvRow } from "./tsv";

export type GridCopyCsvOptions = {
  includeHeaders: boolean;
};

type GridCopySelection = {
  path: GridPath;
  rows: readonly LevelRow[];
  columns: readonly ColumnSchema[];
};

type GridClipboardTable = {
  headers: readonly string[];
  rows: readonly (readonly unknown[])[];
};

export async function serializeGridCopyTargetToCsv(
  runtime: GridRuntime,
  target: GridCopyTarget,
  options: GridCopyCsvOptions,
): Promise<string | null> {
  const selection = readGridCopySelection(runtime, target);
  if (!selection) return null;

  const table = await buildGridClipboardTable(selection, options);
  return serializeGridClipboardTableToCsv(table, options);
}

/**
 * Serializes the copy target as tab-separated text, the format spreadsheets
 * read when the text is pasted into them. Keyboard copy writes this text.
 */
export async function serializeGridCopyTargetToTsv(
  runtime: GridRuntime,
  target: GridCopyTarget,
  options: GridCopyCsvOptions,
): Promise<string | null> {
  const selection = readGridCopySelection(runtime, target);
  if (!selection) return null;

  const table = await buildGridClipboardTable(selection, options);
  const lines: string[] = [];
  if (options.includeHeaders) lines.push(tsvRow(table.headers));
  for (const row of table.rows) lines.push(tsvRow(row));
  return clipboardLines(lines);
}

function readGridCopySelection(
  runtime: GridRuntime,
  target: GridCopyTarget,
): GridCopySelection | null {
  const level = safeRead(() => runtime.level(target.path));
  if (!level) return null;
  const displayed = level.displayedRows();
  const selection = resolveCellSelectionRectangle(
    target.selection,
    displayed,
    presentationColumnOrder(level.schema.columns, target.presentation),
  );
  if (!selection) return null;

  return {
    path: target.path,
    rows: selection.rows,
    columns: selection.columns,
  };
}

// A copy without a header line is pasted back cell for cell, so it takes one
// field per selected column, the column's `valueAt`. A copy with a header line
// is read elsewhere, so it takes the column's data columns.
async function buildGridClipboardTable(
  selection: GridCopySelection,
  options: GridCopyCsvOptions,
): Promise<GridClipboardTable> {
  const copyColumns: GridCopyColumn[] = [];

  for (const column of selection.columns) {
    const copy = column.copy
      ? await column.copy({
          path: selection.path,
          column,
          rows: selection.rows,
        })
      : defaultGridColumnCopy(column);
    if (options.includeHeaders) {
      copyColumns.push(
        ...(copy.columns ?? [{ header: column.id, valueAt: copy.valueAt }]),
      );
    } else {
      copyColumns.push({ header: column.id, valueAt: copy.valueAt });
    }
  }

  return {
    headers: uniqueCopyHeaders(
      copyColumns.map((copyColumn) => copyColumn.header),
    ),
    rows: selection.rows.map((row, rowIndex) =>
      copyColumns.map((copyColumn) => copyColumn.valueAt(row, rowIndex)),
    ),
  };
}

function serializeGridClipboardTableToCsv(
  table: GridClipboardTable,
  options: GridCopyCsvOptions,
): string {
  const lines: string[] = [];
  if (options.includeHeaders) {
    lines.push(csvRow(table.headers));
  }
  for (const row of table.rows) {
    lines.push(csvRow(row));
  }
  return clipboardLines(lines);
}

function defaultGridColumnCopy(column: ColumnSchema): GridColumnCopy {
  return { valueAt: (row) => row.columns[column.id] };
}

function uniqueCopyHeaders(headers: readonly string[]): string[] {
  const countsByHeader = new Map<string, number>();
  return headers.map((header) => {
    const count = countsByHeader.get(header) ?? 0;
    const nextCount = count + 1;
    countsByHeader.set(header, nextCount);
    return count === 0 ? header : `${header}_${nextCount}`;
  });
}

function safeRead<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}
