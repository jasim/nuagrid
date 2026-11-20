import { useEffect, useState } from "react";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  rootPath,
  type GridSchema,
  type TreeNode,
  useGridRuntimeEffect,
} from "@nuagrid/grid";
import { columnPreset, rowSelectionColumn } from "@nuagrid/grid/column-preset";

const schema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [
        rowSelectionColumn({ header: "checkbox" }),
        columnPreset.text({ id: "customer", name: "Customer" }),
        columnPreset.number({ id: "quantity", name: "Quantity" }),
        columnPreset.currency({ id: "total", name: "Total" }),
        columnPreset.date({ id: "ordered_on", name: "Ordered on" }),
        columnPreset.select({
          id: "status",
          name: "Status",
          options: ["Draft", "Paid", "Shipped", "Cancelled"],
        }),
      ],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const orders: TreeNode[] = [
  order("1", "Ada Lovelace", 3, 120.5, "2026-11-02", "Paid"),
  order("2", "Grace Hopper", 1, 42, "2026-11-05", "Draft"),
  order("3", "Alan Turing", 12, 1980, "2026-11-08", "Shipped"),
  order("4", "Katherine Johnson", 0, 0, "2026-11-11", "Cancelled"),
  order("5", "Edsger Dijkstra", 7, 615.25, "2026-11-14", "Paid"),
];

function order(
  rowKey: string,
  customer: string,
  quantity: number,
  total: number,
  orderedOn: string,
  status: string,
): TreeNode {
  return {
    rowKey,
    levelName: "orders",
    columns: { customer, quantity, total, ordered_on: orderedOn, status },
  };
}

const chrome = columnPreset.chrome();

export function App() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
        dataSource: inMemoryGridDataSource({
          schema,
          tree: orders,
          levels: {
            orders: {
              sortMode: "client",
              filterMode: "none",
              paginationMode: "none",
            },
          },
        }),
      }),
    [],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <main>
      <header>
        <h1>Orders</h1>
        <button
          type="button"
          onClick={() => setTheme(theme === "light" ? "dark" : "light")}
        >
          {theme === "light" ? "Dark" : "Light"} theme
        </button>
      </header>
      <div className="orders">
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <GridLevel
              path={rootPath(schema.rootLevel)}
              chrome={chrome}
              presentation="tabular"
            />
          </GridRuntimeProvider>
        ) : null}
      </div>
    </main>
  );
}
