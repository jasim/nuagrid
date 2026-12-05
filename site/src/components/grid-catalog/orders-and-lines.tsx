import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  makeRowId,
  useGridRuntimeEffect,
  withRowExpansionColumn,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  columnPreset,
  currency,
  identifier,
  number,
  select,
  text,
} from "@nuagrid/grid/column-preset";

// #region excerpt
// Each level has its own columns. An order row expands into a grid of its
// line items, and withRowExpansionColumn puts the caret on the order number.
const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: {},
      columns: [
        withRowExpansionColumn(identifier({ id: "number", name: "Order" })),
        // #elide
        text({ id: "customer", name: "Customer", edit: "default" }),
        select({
          id: "status",
          name: "Status",
          edit: "default",
          options: ["Open", "Packed", "Shipped"],
        }),
        // #endelide
      ],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "sku", name: "SKU", edit: "none" }),
        text({ id: "item", name: "Item", edit: "default" }),
        number({ id: "qty", name: "Qty", edit: "default" }),
        currency({ id: "price", name: "Price", edit: "default" }),
      ],
    },
  },
};
// #endregion

const line = (
  rowKey: string,
  sku: string,
  item: string,
  qty: number,
  price: number,
): TreeNode => ({
  rowKey,
  levelName: "lines",
  columns: { sku, item, qty, price },
});

const tree: TreeNode[] = [
  {
    rowKey: "1001",
    levelName: "orders",
    columns: { number: "SO-1001", customer: "Northwind Cafe", status: "Open" },
    children: {
      lines: [
        line("a", "BEAN-GUJI", "Ethiopia Guji, 1 kg", 6, 52),
        line("b", "FLT-02", "Paper filters, 100", 10, 4.5),
      ],
    },
  },
  {
    rowKey: "1002",
    levelName: "orders",
    columns: { number: "SO-1002", customer: "Harbor Books", status: "Packed" },
    children: { lines: [line("a", "KTL-GN", "Gooseneck kettle", 1, 64.9)] },
  },
  {
    rowKey: "1003",
    levelName: "orders",
    columns: { number: "SO-1003", customer: "Lumen Studio", status: "Shipped" },
    children: {
      lines: [
        line("a", "GRD-HND", "Hand grinder", 2, 89),
        line("b", "BEAN-HUI", "Colombia Huila, 1 kg", 3, 48),
        line("c", "TEA-SEN", "Sencha, 100 g", 4, 11.25),
      ],
    },
  },
];

const local = {
  sortMode: "client",
  filterMode: "none",
  paginationMode: "none",
} as const;
const presetChrome = columnPreset.chrome();

export default function OrdersAndLines() {
  const runtime = useGridRuntimeEffect(() => {
    const runtime = createGridRuntime({
      schema,
      dataSource: inMemoryGridDataSource({
        schema,
        tree,
        levels: { orders: local, lines: local },
      }),
    });
    // #region excerpt
    // Open the first order so the nesting is visible on load.
    runtime.root.childLevels?.expand(makeRowId(runtime.root.path, "1001"));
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
