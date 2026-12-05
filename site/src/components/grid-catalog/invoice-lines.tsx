import {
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
  number,
  text,
} from "@nuagrid/grid/column-preset";

type Line = Readonly<Record<string, unknown>>;
const lineAmount = (line: Line) =>
  Number(line.quantity ?? 0) * Number(line.unitPrice ?? 0);

const schema: GridSchema = {
  rootLevel: "lines",
  levels: {
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "description", name: "Description", edit: "default" }),
        number({ id: "quantity", name: "Qty", edit: "default" }),
        currency({ id: "unitPrice", name: "Unit price", edit: "default" }),
        currency({ id: "amount", name: "Amount", edit: "none" }),
      ],
    },
  },
};

const tree: TreeNode[] = [
  ["1", "Website redesign, discovery", 12, 95],
  ["2", "Design system tokens", 18, 95],
  ["3", "Hosting, annual", 1, 240],
  ["4", "Content migration", 30, 60],
].map(([rowKey, description, quantity, unitPrice]) => ({
  rowKey: String(rowKey),
  levelName: "lines",
  columns: {
    description,
    quantity,
    unitPrice,
    amount: lineAmount({ quantity, unitPrice }),
  },
}));

const presetChrome = columnPreset.chrome();

export default function InvoiceLines() {
  const runtime = useGridRuntimeEffect(() => {
    const runtime = createGridRuntime({
      schema,
      dataSource: inMemoryGridDataSource({
        schema,
        tree,
        levels: {
          lines: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
            // #region excerpt
            // Runs after every edit. Its footer rows publish with the same
            // snapshot, so the total never lags the lines.
            aggregator: (nodes) => ({
              perRowRollup: new Map(),
              footerRows: [
                {
                  rowKey: "total",
                  columns: {
                    description: "Total",
                    quantity: nodes.reduce(
                      (sum, node) => sum + Number(node.columns.quantity ?? 0),
                      0,
                    ),
                    amount: nodes.reduce(
                      (sum, node) => sum + Number(node.columns.amount ?? 0),
                      0,
                    ),
                  },
                },
              ],
            }),
            // #endregion
          },
        },
      }),
    });
    // #region excerpt
    // Amount is quantity × unit price. When either is saved, write the new
    // amount back to the same row. `op.row` is the row as the grid showed
    // it, with the new value.
    runtime.on("saved", ({ path, op }) => {
      if (path !== runtime.root.path || op.kind !== "set") return;
      if (op.colId === "amount") return;
      runtime.root.applyChanges([
        { rowKey: op.rowKey, colId: "amount", value: lineAmount(op.row) },
      ]);
    });
    // #endregion
    return runtime;
  }, []);

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridCopyContextMenu presentation="tabular">
        <GridLevel
          path={runtime.root.path}
          chrome={presetChrome}
          presentation="tabular"
        />
      </GridCopyContextMenu>
    </GridRuntimeProvider>
  );
}
