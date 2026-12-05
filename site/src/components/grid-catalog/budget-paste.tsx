import {
  CELL_EDITING_GRID,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  columnPreset,
  currency,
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
      {/* Cmd/Ctrl+C and Cmd/Ctrl+V need no wrapper: every GridLevel in a
          cell grid handles them. The context menu adds right-click copy. */}
      <GridCopyContextMenu presentation="tabular">
        <GridLevel
          path={runtime.root.path}
          chrome={presetChrome}
          presentation="tabular"
        />
      </GridCopyContextMenu>
      {/* #endregion */}
    </GridRuntimeProvider>
  );
}
