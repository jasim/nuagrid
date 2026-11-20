import type { ClipboardEvent, ReactNode } from "react";
import {
  CELL_EDITING_GRID,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  rowKeyOfRowId,
  useActiveCell,
  useGridRuntime,
  useGridRuntimeEffect,
  type CellChange,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  columnPreset,
  currency,
  kind,
  parseNumericInput,
  text,
} from "@nuagrid/grid/column-preset";

const months = ["jan", "feb", "mar", "apr"];

const schema: GridSchema = {
  rootLevel: "budget",
  levels: {
    budget: {
      name: "budget",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "line", name: "Budget line", edit: "none" }),
        ...months.map((id) =>
          currency({ id, name: id.toUpperCase(), edit: "default" }),
        ),
      ],
    },
  },
};

const tree: TreeNode[] = [
  ["Salaries", 42000, 42000, 44500, 44500],
  ["Contractors", 6000, 4500, 4500, 8000],
  ["Software", 1240, 1240, 1310, 1310],
  ["Travel", 800, 0, 2600, 400],
  ["Office", 2100, 2100, 2100, 2100],
].map(([line, ...values]) => ({
  rowKey: String(line),
  levelName: "budget",
  columns: {
    line,
    ...Object.fromEntries(months.map((m, i) => [m, values[i]])),
  },
}));

// #region excerpt
// The grid has no paste command of its own, so the host adds one: read the
// clipboard rectangle (tab- or comma-separated) and write it from the active
// cell down and to the right with one applyChanges call.
function PasteFromSpreadsheet({ children }: { children: ReactNode }) {
  const runtime = useGridRuntime();
  const active = useActiveCell();

  function onPaste(event: ClipboardEvent) {
    // An open cell editor handles its own paste.
    if (!active || event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    const level = runtime.level(active.path);

    const rows = level
      .displayedRows()
      .rows.filter((row) => row.kind === "data");
    const columns = level.schema.columns;
    const firstRow = rows.findIndex((row) => row.id === active.rowId);
    const firstCol = columns.findIndex((column) => column.id === active.colId);
    const text = event.clipboardData.getData("text/plain").trimEnd();

    const changes: CellChange[] = [];
    text.split(/\r?\n/).forEach((line, r) => {
      line.split(line.includes("\t") ? "\t" : ",").forEach((raw, c) => {
        const row = rows[firstRow + r];
        const column = columns[firstCol + c];
        if (!row || !column?.edit) return;
        const numeric =
          kind(column) === "currency" ? parseNumericInput(raw) : null;
        const value = numeric?.ok ? numeric.value : raw.trim();
        changes.push({
          rowKey: rowKeyOfRowId(row.id),
          colId: column.id,
          value,
        });
      });
    });
    level.applyChanges(changes);
  }

  return <div onPaste={onPaste}>{children}</div>;
}
// #endregion

// Wider money columns, so the selection sums under them fit.
const presetChrome = columnPreset.chrome({
  columnSizing: { minWidths: { numeric: 128 } },
});

export default function BudgetPaste() {
  // #region excerpt
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        interaction: CELL_EDITING_GRID,
        // #elide
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            budget: {
              sortMode: "none",
              filterMode: "none",
              paginationMode: "none",
            },
          },
        }),
      // #endelide
      }),
    [],
  );
  // #endregion

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      {/* #region excerpt */}
      <PasteFromSpreadsheet>
        <GridCopyContextMenu>
          <GridLevel
            path={runtime.root.path}
            chrome={presetChrome}
            presentation="tabular"
          />
        </GridCopyContextMenu>
      </PasteFromSpreadsheet>
      {/* #endregion */}
    </GridRuntimeProvider>
  );
}
