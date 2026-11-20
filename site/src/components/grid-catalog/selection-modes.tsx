import { useState } from "react";
import {
  CELL_EDITING_GRID,
  CELL_EDITING_NO_SELECTION_GRID,
  GridLevel,
  GridRuntimeProvider,
  ROW_MULTISELECT_LIST,
  ROW_PRIMARY_MASTER_DETAIL,
  createGridRuntime,
  inMemoryGridDataSource,
  rowKeyOfRowId,
  useGridRuntime,
  useSelectedRowIds,
  useGridRuntimeEffect,
  type GridInteractionConfig,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, currency, text } from "@nuagrid/grid/column-preset";

// #region excerpt
// One interaction preset decides what a click, the arrows, Shift, and Enter
// do. The schema, the rows, and the columns stay the same.
const modes = [
  { label: "Spreadsheet", preset: CELL_EDITING_GRID },
  { label: "Single cell", preset: CELL_EDITING_NO_SELECTION_GRID },
  { label: "Row list", preset: ROW_PRIMARY_MASTER_DETAIL },
  { label: "Multi-select list", preset: ROW_MULTISELECT_LIST },
] satisfies { label: string; preset: GridInteractionConfig }[];
// #endregion

const keys: Record<string, string> = {
  Spreadsheet:
    "Arrows move the cell. Shift+Arrow selects a range and shows its sums. Type or press Enter to edit.",
  "Single cell": "Arrows move the cell and Enter edits. Shift+Arrow selects nothing.",
  "Row list": "Arrows move a cursor over whole rows. The cursor's row is the selected row.",
  "Multi-select list":
    "Arrows move the cursor. Shift+Arrow or Shift+Space selects rows, and Cmd/Ctrl-click toggles one.",
};

const schema: GridSchema = {
  rootLevel: "expenses",
  levels: {
    expenses: {
      name: "expenses",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "who", name: "Employee", edit: "default" }),
        text({ id: "what", name: "Expense", edit: "default" }),
        currency({ id: "amount", name: "Amount", edit: "default" }),
        currency({ id: "approved", name: "Approved", edit: "default" }),
      ],
    },
  },
};

const tree: TreeNode[] = [
  ["e1", "Priya", "Client dinner", 184.2, 184.2],
  ["e2", "Marcus", "Train to Leeds", 96.5, 96.5],
  ["e3", "Priya", "Conference ticket", 450, 400],
  ["e4", "Lena", "Monitor", 329, 0],
  ["e5", "Marcus", "Hotel, two nights", 278, 278],
].map(([rowKey, who, what, amount, approved]) => ({
  rowKey: String(rowKey),
  levelName: "expenses",
  columns: { who, what, amount, approved },
}));

const presetChrome = columnPreset.chrome({
  columnSizing: { minWidths: { numeric: 128 } },
});

// #region excerpt
function SelectedRows() {
  const runtime = useGridRuntime();
  const selected = useSelectedRowIds(runtime.root.path);
  return (
    <span>
      Selected rows:{" "}
      {selected.length ? selected.map(rowKeyOfRowId).join(", ") : "none"}
    </span>
  );
}
// #endregion

export default function SelectionModes() {
  const [mode, setMode] = useState(modes[0]);
  // #region excerpt
  // A new preset means a new runtime: interaction is fixed for its lifetime.
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        interaction: mode.preset,
        // #elide
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            expenses: {
              sortMode: "none",
              filterMode: "none",
              paginationMode: "none",
            },
          },
        }),
        // #endelide
      }),
    [mode],
  );
  // #endregion

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="catalog-demo-toolbar">
        {modes.map((candidate) => (
          <button
            key={candidate.label}
            type="button"
            aria-pressed={candidate === mode}
            onClick={() => setMode(candidate)}
          >
            {candidate.label}
          </button>
        ))}
      </div>
      <div className="catalog-demo-toolbar" role="status">
        {keys[mode.label]}
        {mode.preset.selectedRows.kind === "enabled" && <SelectedRows />}
      </div>
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
