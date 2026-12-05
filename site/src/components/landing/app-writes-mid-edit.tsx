// Landing demo: the host application writes cells through the runtime while
// the user has an editor open. An untouched editor keeps the app's value; a
// value the user typed wins.
import { useEffect, useRef, useState } from "react";
import {
  commitEach,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  makeRowId,
  restGridDataSource,
  sourceOwnedRowQuery,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, number, text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "sku", name: "SKU", edit: "none" }),
        text({ id: "item", name: "Item", edit: "default" }),
        number({ id: "stock", name: "Stock", edit: "default" }),
      ],
    },
  },
};

// --- A stand-in for your API. -----------------------------------------------
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const store: TreeNode[] = [
  ["OAK-01", "Oak shelf", 42],
  ["ASH-02", "Ash side table", 18],
  ["PIN-03", "Pine bench", 120],
  ["WAL-04", "Walnut desk", 7],
].map(([sku, item, stock]) => ({
  rowKey: String(sku),
  levelName: "items",
  columns: { sku, item, stock },
}));

const dataSource = () =>
  restGridDataSource({
    schema,
    endpoints: {
      items: () => ({
        rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 100 }),
        fetchPage: async () => ({ nodes: store.map((node) => ({ ...node })) }),
        commit: commitEach({
          patchCell: async ({ rowKey, colId, value }) => {
            await wait(900);
            const index = store.findIndex((node) => node.rowKey === rowKey);
            store[index] = {
              ...store[index],
              columns: { ...store[index].columns, [colId]: value },
            };
            return {};
          },
        }),
      }),
    },
  });
// ---------------------------------------------------------------------------

const presetChrome = columnPreset.chrome();
const DELAY = 4;

export default function AppWritesMidEdit() {
  const [countdown, setCountdown] = useState(0);
  const [message, setMessage] = useState(
    "Your app can write cells through the same runtime the keyboard uses.",
  );
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const runtime = useGridRuntimeEffect(
    () => createGridRuntime({ schema, dataSource: dataSource() }),
    [],
  );

  useEffect(() => () => clearInterval(timer.current), []);

  if (!runtime) return null;

  // What an app's "receive shipment" handler would do: one runtime write
  // per row. Each save shows on its cell like a typed edit.
  const restockSoon = () => {
    let left = DELAY;
    setCountdown(left);
    setMessage("Open a Stock editor now, with Enter or by typing.");
    timer.current = setInterval(() => {
      left -= 1;
      setCountdown(left);
      if (left > 0) return;
      clearInterval(timer.current);
      const level = runtime.root;
      for (const node of store) {
        level.writeCell(
          { rowId: makeRowId(level.path, node.rowKey), colId: "stock" },
          Number(node.columns.stock) + 50,
        );
      }
      setMessage(
        "Your app added 50 to every Stock. Press Enter on an untouched editor and the app's value stays; a number you typed wins.",
      );
    }, 1000);
  };

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="demo__toolbar">
        <button type="button" onClick={restockSoon} disabled={countdown > 0}>
          {countdown > 0 ? `Shipment arrives in ${countdown} s…` : "Receive a shipment"}
        </button>
        <span role="status">{message}</span>
      </div>
      <GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />
    </GridRuntimeProvider>
  );
}
