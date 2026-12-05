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
  number,
  deviceTimeZone,
  setDisplayTimeZone,
  text,
  timestamp,
} from "@nuagrid/grid/column-preset";

setDisplayTimeZone(deviceTimeZone());

const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      // This API does not sort, so the headers don't offer it.
      columns: [
        text({ id: "sku", name: "SKU", edit: "none", sortable: false }),
        text({ id: "name", name: "Item", edit: "none", sortable: false }),
        text({ id: "bin", name: "Bin", edit: "none", sortable: false }),
        number({ id: "counted", name: "Counted", edit: "default", sortable: false }),
        timestamp({
          id: "countedAt",
          name: "Last counted",
          edit: "none",
          sortable: false,
        }),
      ],
    },
  },
};

// --- A stand-in for your API. It validates writes and stamps the time. ----
type Item = {
  sku: string;
  name: string;
  bin: string;
  counted: number;
  countedAt: string;
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const items: Item[] = [
  ["BEAN-GUJI", "Ethiopia Guji, 1 kg", "A-01", 42],
  ["BEAN-HUI", "Colombia Huila, 1 kg", "A-02", 18],
  ["FLT-02", "Paper filters, 100", "B-11", 240],
  ["GRD-HND", "Hand grinder", "C-04", 5],
  ["KTL-GN", "Gooseneck kettle", "C-05", 12],
  ["TEA-SEN", "Sencha, 100 g", "A-07", 0],
].map(([sku, name, bin, counted]) => ({
  sku: String(sku),
  name: String(name),
  bin: String(bin),
  counted: Number(counted),
  countedAt: "2026-11-02T09:30:00Z",
}));

async function listItems() {
  await wait(400);
  return items;
}

async function saveCount(sku: string, value: unknown) {
  await wait(500);
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(
      `A count must be a whole number of zero or more, not "${String(value)}".`,
    );
  }
  const item = items.find((candidate) => candidate.sku === sku)!;
  item.counted = value;
  item.countedAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  return item;
}
// ---------------------------------------------------------------------------

const toNode = (item: Item): TreeNode => ({
  rowKey: item.sku,
  levelName: "items",
  columns: item,
});

const dataSource = () =>
  restGridDataSource({
    schema,
    endpoints: {
      items: () => ({
        rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 100 }),
        fetchPage: async () => ({ nodes: (await listItems()).map(toNode) }),
        // #region excerpt
        // The server answers each change with the row's values it holds: the
        // accepted count and the time it was taken. A thrown error refuses
        // that edit.
        commit: commitEach({
          patchCell: async ({ rowKey, value }) => {
            const saved = await saveCount(rowKey, value);
            return {
              values: { counted: saved.counted, countedAt: saved.countedAt },
            };
          },
        }),
        // #endregion
      }),
    },
  });

const presetChrome = columnPreset.chrome();

export default function InventoryCounts() {
  const [message, setMessage] = useState(
    "Edit a count. Try -3 or 2.5 to see the server refuse it.",
  );
  const runtime = useGridRuntimeEffect(
    () => createGridRuntime({ schema, dataSource: dataSource() }),
    [],
  );

  // #region excerpt
  useEffect(() => {
    if (!runtime) return;
    const offSaved = runtime.on("saved", ({ op }) => {
      if (op.kind === "set") setMessage(`Saved ${op.rowKey}.`);
    });
    // The cell already shows the last value the server reported, with a
    // rejected mark. The host explains why.
    const offFailed = runtime.on("failed", ({ reason }) =>
      setMessage(`Not saved: ${reason}`),
    );
    return () => {
      offSaved();
      offFailed();
    };
  }, [runtime]);
  // #endregion

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="catalog-demo-toolbar" role="status">
        {message}
      </div>
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
