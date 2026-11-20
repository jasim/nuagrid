import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  restGridDataSource,
  sourceOwnedRowQuery,
  useGridRuntimeEffect,
  withRowExpansionColumn,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  columnPreset,
  currency,
  date,
  select,
  deviceTimeZone,
  setDisplayTimeZone,
  text,
} from "@nuagrid/grid/column-preset";

setDisplayTimeZone(deviceTimeZone());

const schema: GridSchema = {
  rootLevel: "customers",
  levels: {
    customers: {
      name: "customers",
      rowHeaderColumn: "none",
      childLevels: ["invoices"],
      options: {},
      columns: [
        withRowExpansionColumn(text({ id: "name", name: "Customer" })),
        text({ id: "city", name: "City" }),
      ],
    },
    invoices: {
      name: "invoices",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "number", name: "Invoice" }),
        date({ id: "due", name: "Due" }),
        currency({ id: "total", name: "Total" }),
        select({
          id: "status",
          name: "Status",
          options: ["Draft", "Sent", "Paid"],
        }),
      ],
    },
  },
};

// --- A stand-in for your API: two endpoints with network latency. ---------
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const customers = [
  { id: "c1", name: "Northwind Cafe", city: "Portland" },
  { id: "c2", name: "Harbor Books", city: "Seattle" },
  { id: "c3", name: "Lumen Studio", city: "Oakland" },
];
const invoices: Record<string, [string, string, number, string][]> = {
  c1: [
    ["INV-1042", "2026-11-01", 3200, "Paid"],
    ["INV-1051", "2026-12-01", 1180, "Sent"],
  ],
  c2: [["INV-1047", "2026-11-15", 1475, "Sent"]],
  c3: [["INV-1049", "2026-11-20", 940, "Draft"]],
};
let harborAttempts = 0;

async function getCustomers() {
  await wait(600);
  return customers;
}

async function getInvoices(customerId: string) {
  await wait(900);
  // Harbor Books' first request fails, so the error stays inside its row.
  if (customerId === "c2" && harborAttempts++ === 0) {
    throw new Error("Invoices service timed out");
  }
  return invoices[customerId] ?? [];
}
// ---------------------------------------------------------------------------

// #region excerpt
// Each level gets its own endpoint. The child factory receives the parent
// row's key through `ancestors`, so it can call a per-customer URL.
const dataSource = () =>
  restGridDataSource({
    schema,
    endpoints: {
      customers: () => ({
        rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
        fetchPage: async () => ({
          nodes: (await getCustomers()).map((customer): TreeNode => ({
            rowKey: customer.id,
            levelName: "customers",
            columns: customer,
          })),
        }),
      }),
      invoices: ({ ancestors }) => {
        const customerId = ancestors.find(
          (a) => a.levelName === "customers",
        )!.rowKey;
        return {
          rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
          fetchPage: async () => ({
            nodes: (await getInvoices(customerId)).map(
              ([number, due, total, status]): TreeNode => ({
                rowKey: number,
                levelName: "invoices",
                columns: { number, due, total, status },
              }),
            ),
          }),
        };
      },
    },
  });
  // #endregion

const presetChrome = columnPreset.chrome();

export default function CustomerInvoices() {
  const runtime = useGridRuntimeEffect(
    () => createGridRuntime({ schema, dataSource: dataSource() }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
