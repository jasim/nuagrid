// Landing demo: edits saved to a slow server. Each cell shows its own save:
// dimmed while pending, marked when refused, and corrected when the server
// stores something else. A switch takes the server down, so it refuses every
// save.
import { useEffect, useState } from "react";
import {
  commitEach,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  restGridDataSource,
  sourceOwnedRowQuery,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  columnPreset,
  currency,
  number,
  text,
} from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "products",
  levels: {
    products: {
      name: "products",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "sku", name: "SKU", edit: "none" }),
        text({ id: "product", name: "Product", edit: "default" }),
        currency({ id: "price", name: "Price", edit: "default" }),
        number({ id: "stock", name: "Stock", edit: "default" }),
      ],
    },
  },
};

// --- A stand-in for your API: slow, with rules of its own. -----------------
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const SHELF_LIMIT = 500;
let serverDown = false;
const store: TreeNode[] = [
  ["OAK-01", "Oak shelf", 129, 42],
  ["ASH-02", "Ash side table", 249, 18],
  ["PIN-03", "Pine bench", 89, 120],
  ["WAL-04", "Walnut desk", 640, 7],
  ["BIR-05", "Birch stool", 59, 260],
].map(([sku, product, price, stock]) => ({
  rowKey: String(sku),
  levelName: "products",
  columns: { sku, product, price, stock },
}));

async function saveCell(rowKey: string, colId: string, value: unknown) {
  await wait(1200);
  if (serverDown) throw new Error("Server unavailable.");
  if (colId === "price" && !(typeof value === "number" && value > 0)) {
    throw new Error("Price must be more than zero.");
  }
  // The server caps stock at the shelf limit and stores the capped value.
  const stored =
    colId === "stock" && typeof value === "number"
      ? Math.min(value, SHELF_LIMIT)
      : value;
  const index = store.findIndex((node) => node.rowKey === rowKey);
  store[index] = {
    ...store[index],
    columns: { ...store[index].columns, [colId]: stored },
  };
  return stored;
}
// ---------------------------------------------------------------------------

const dataSource = () =>
  restGridDataSource({
    schema,
    endpoints: {
      products: () => ({
        rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 100 }),
        fetchPage: async () => ({ nodes: store.map((node) => ({ ...node })) }),
        // Each change settles on its own. The value returned is what the
        // server stored; the grid shows it. A thrown error refuses the change.
        commit: commitEach({
          patchCell: async ({ rowKey, colId, value }) => ({
            values: { [colId]: await saveCell(rowKey, colId, value) },
          }),
        }),
      }),
    },
  });

const presetChrome = columnPreset.chrome();
const label: Record<string, string> = { product: "Product", price: "Price", stock: "Stock" };

export default function SavingEdits() {
  const [down, setDown] = useState(false);
  const [message, setMessage] = useState(
    "Edit a cell. It dims until the server answers, about a second later.",
  );
  const runtime = useGridRuntimeEffect(
    () => createGridRuntime({ schema, dataSource: dataSource() }),
    [],
  );

  useEffect(() => {
    if (!runtime) return;
    const offSaved = runtime.on("saved", ({ op, value }) => {
      if (op.kind !== "set") return;
      const cell = `${label[op.colId] ?? op.colId} of ${op.rowKey}`;
      if (Object.is(value, op.value)) setMessage(`Saved ${cell}.`);
      else
        setMessage(
          `The server stored ${String(value)} for ${cell}, not ${String(op.value)}. The grid shows what it stored.`,
        );
    });
    const offFailed = runtime.on("failed", ({ op, reason }) => {
      if (op.kind !== "set") return;
      const cell = `${label[op.colId] ?? op.colId} of ${op.rowKey}`;
      setMessage(`Not saved: ${reason} ${cell} shows its saved value.`);
    });
    return () => {
      offSaved();
      offFailed();
    };
  }, [runtime]);

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="demo__toolbar">
        <button
          type="button"
          aria-pressed={down}
          onClick={() => {
            serverDown = !down;
            setDown(!down);
          }}
        >
          {down ? "Server is down" : "Take the server down"}
        </button>
        <span role="status">{message}</span>
      </div>
      <GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />
    </GridRuntimeProvider>
  );
}
