// Standalone landing specimen: two-level nested sales orders and editable line
// items. Arrow keys step directly from an order row into its lines and back
// out. Editing Qty or Unit price recomputes the line total, the child level's
// Subtotal footer row, and the parent order's Order total.
import {
  GridLevel,
  GridRuntimeProvider,
  childPath,
  createGridRuntime,
  inMemoryGridDataSource,
  makeRowId,
  useGridRuntimeEffect,
  withRowExpansionColumn,
  type GridPath,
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

const statusTone: Record<string, string> = {
  Open: "low",
  Packed: "active",
  Shipped: "paused",
};

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: {},
      columns: [
        withRowExpansionColumn(
          identifier({ id: "number", name: "Order", width: { min: 112, max: 128 } }),
        ),
        text({ id: "customer", name: "Customer", edit: "default", width: { min: 160 } }),
        text({ id: "date", name: "Order date", edit: "none", width: { min: 96, max: 112 } }),
        select({
          id: "status",
          name: "Status",
          edit: "default",
          options: ["Open", "Packed", "Shipped"],
          width: { min: 104, max: 120 },
          renderCell: ({ value, defaultContent }) => (
            <span className={`hero-pill hero-pill--${statusTone[String(value)] ?? "paused"}`}>
              {defaultContent}
            </span>
          ),
        }),
        number({ id: "units", name: "Units", edit: "none", width: { min: 68, max: 80 } }),
        currency({ id: "total", name: "Order total", edit: "none", width: { min: 108, max: 124 } }),
      ],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "sku", name: "SKU", width: { min: 104, max: 120 } }),
        text({ id: "item", name: "Line item", edit: "default", width: { min: 180 } }),
        number({ id: "qty", name: "Qty", edit: "default", width: { min: 68, max: 82 } }),
        currency({ id: "price", name: "Unit price", edit: "default", width: { min: 96, max: 112 } }),
        currency({ id: "lineTotal", name: "Line total", edit: "none", width: { min: 104, max: 120 } }),
      ],
    },
  },
};

type RawLine = readonly [string, string, string, number, number];

function buildOrder(
  rowKey: string,
  number: string,
  customer: string,
  date: string,
  status: string,
  rawLines: readonly RawLine[],
): TreeNode {
  const lineNodes: TreeNode[] = rawLines.map(([key, sku, item, qty, price]) => ({
    rowKey: key,
    levelName: "lines",
    columns: { sku, item, qty, price, lineTotal: qty * price },
  }));
  const units = rawLines.reduce((sum, [, , , qty]) => sum + qty, 0);
  const total = rawLines.reduce((sum, [, , , qty, price]) => sum + qty * price, 0);
  return {
    rowKey,
    levelName: "orders",
    columns: { number, customer, date, status, units, total },
    children: { lines: lineNodes },
  };
}

const seedOrders: TreeNode[] = [
  buildOrder("1001", "SO-1001", "Northwind Cafe", "Nov 22", "Open", [
    ["a", "BEAN-GUJI", "Ethiopia Guji, 1 kg", 6, 48],
    ["b", "BEAN-HUI", "Colombia Huila, 1 kg", 4, 44],
    ["c", "FLT-V60", "bleached paper filters, 100 ct", 10, 6.5],
  ]),
  buildOrder("1002", "SO-1002", "Harbor Books & Tea", "Nov 23", "Packed", [
    ["a", "TEA-SEN", "Uji Sencha green tea, 250 g", 8, 22],
    ["b", "KTL-GN", "Variable-temp gooseneck kettle", 2, 79],
  ]),
  buildOrder("1003", "SO-1003", "Lumen Design Studio", "Nov 24", "Shipped", [
    ["a", "GRD-HND", "Precision hand grinder", 3, 89],
    ["b", "DRP-CER", "Ceramic pour-over dripper", 3, 26],
  ]),
];

// Normalize initial lowercase item label above
(seedOrders[0].children!.lines as TreeNode[])[2] = {
  rowKey: "c",
  levelName: "lines",
  columns: {
    sku: "FLT-V60",
    item: "Bleached paper filters, 100 ct",
    qty: 10,
    price: 6.5,
    lineTotal: 65,
  },
};

const presetChrome = columnPreset.chrome();

export default function OrdersSpecimen() {
  const runtime = useGridRuntimeEffect(() => {
    const rt = createGridRuntime({
      schema,
      dataSource: inMemoryGridDataSource({
        schema,
        tree: seedOrders,
        levels: {
          orders: {
            sortMode: "client",
            filterMode: "none",
            paginationMode: "none",
          },
          lines: {
            sortMode: "client",
            filterMode: "none",
            paginationMode: "none",
            aggregator: (nodes) => ({
              perRowRollup: new Map(),
              footerRows: [
                {
                  rowKey: "subtotal",
                  columns: {
                    item: "Order subtotal",
                    qty: nodes.reduce(
                      (sum, n) => sum + Number(n.columns.qty ?? 0),
                      0,
                    ),
                    lineTotal: nodes.reduce(
                      (sum, n) => sum + Number(n.columns.lineTotal ?? 0),
                      0,
                    ),
                  },
                },
              ],
            }),
          },
        },
      }),
    });

    const orderKeyByChildPath = new Map<GridPath, string>(
      seedOrders.map((o) => [
        childPath(rt.root.path, o.rowKey, "lines"),
        o.rowKey,
      ]),
    );

    let syncing = false;
    rt.on("saved", (event) => {
      if (syncing) return;
      const orderKey = orderKeyByChildPath.get(event.path);
      if (!orderKey) return;

      syncing = true;
      try {
        const lineLevel = rt.level(event.path);
        let units = 0;
        let total = 0;
        for (const row of lineLevel.displayedRows().rows) {
          if (row.kind !== "data") continue;
          const qty = Number(row.columns.qty ?? 0);
          const price = Number(row.columns.price ?? 0);
          const lineTotal = (Number.isFinite(qty) ? qty : 0) * (Number.isFinite(price) ? price : 0);
          units += Number.isFinite(qty) ? qty : 0;
          total += lineTotal;
          if (Number(row.columns.lineTotal ?? 0) !== lineTotal) {
            lineLevel.writeCell({ rowId: row.id, colId: "lineTotal" }, lineTotal);
          }
        }
        const orderRowId = makeRowId(rt.root.path, orderKey);
        rt.root.writeCell({ rowId: orderRowId, colId: "units" }, units);
        rt.root.writeCell({ rowId: orderRowId, colId: "total" }, total);
      } finally {
        syncing = false;
      }
    });

    rt.root.childLevels?.expand(makeRowId(rt.root.path, "1001"));
    return rt;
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
