// Landing demo: another user archives the row you are on. The grid refetches,
// sends an edit that was open on the removed row (the server answers that the
// order is gone), and moves the cursor to the nearest row that is still
// there, without taking focus.
import { useEffect, useRef, useState } from "react";
import {
  commitEach,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  cursorManagerFor,
  restGridDataSource,
  rowKeyOfRowId,
  sourceOwnedRowQuery,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, currency, text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "order", name: "Order", edit: "none" }),
        text({ id: "customer", name: "Customer", edit: "default" }),
        text({ id: "note", name: "Note", edit: "default" }),
        currency({ id: "total", name: "Total", edit: "none" }),
      ],
    },
  },
};

// --- A stand-in for your API, shared with other users. ---------------------
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const initial: [string, string, string, number][] = [
  ["SO-1001", "Northwind Cafe", "Deliver before 9", 412],
  ["SO-1002", "Harbor Books", "", 96],
  ["SO-1003", "Atlas Gym", "Call on arrival", 1280],
  ["SO-1004", "Lumen Studio", "", 240],
  ["SO-1005", "Pine & Co", "Gift wrap", 75],
  ["SO-1006", "Birch Dental", "", 530],
];
let store: TreeNode[] = [];
const resetStore = () => {
  store = initial.map(([order, customer, note, total]) => ({
    rowKey: order,
    levelName: "orders",
    columns: { order, customer, note, total },
  }));
};
resetStore();
// ---------------------------------------------------------------------------

const dataSource = () =>
  restGridDataSource({
    schema,
    endpoints: {
      orders: () => ({
        rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 100 }),
        fetchPage: async () => {
          await wait(500);
          return { nodes: store.map((node) => ({ ...node })) };
        },
        commit: commitEach({
          patchCell: async ({ rowKey, colId, value }) => {
            await wait(500);
            const index = store.findIndex((node) => node.rowKey === rowKey);
            if (index < 0) throw new Error("This order was archived.");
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

const presetChrome = columnPreset.chrome();
const DELAY = 4;

export default function DataChangesUnderYou() {
  const [countdown, setCountdown] = useState(0);
  const [message, setMessage] = useState(
    "Put the cursor on an order, then let another user archive it.",
  );
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const runtime = useGridRuntimeEffect(
    () => createGridRuntime({ schema, dataSource: dataSource() }),
    [],
  );

  useEffect(() => () => clearInterval(timer.current), []);

  // An edit open on the archived row is still sent: leaving the view is no
  // reason to drop it. The server's refusal arrives here.
  useEffect(
    () =>
      runtime?.on("failed", ({ op, reason }) => {
        if (op.kind === "set") {
          setMessage(`Your edit to ${op.rowKey} was sent, and the server answered: ${reason}`);
        }
      }),
    [runtime],
  );

  if (!runtime) return null;

  const cursorRowKey = () => {
    const cursor = cursorManagerFor(runtime).currentCellCursor();
    return cursor ? rowKeyOfRowId(cursor.rowId) : null;
  };

  // Another user archives whichever order the cursor is on when the
  // countdown ends; this grid learns about it by refetching.
  const archiveSoon = () => {
    let left = DELAY;
    setCountdown(left);
    setMessage("Click back into an order. Start editing its Note if you like.");
    timer.current = setInterval(async () => {
      left -= 1;
      setCountdown(left);
      if (left > 0) return;
      clearInterval(timer.current);
      const target = cursorRowKey() ?? store[0]?.rowKey;
      if (!target) return;
      store = store.filter((node) => node.rowKey !== target);
      await runtime.root.data.query?.refetch?.();
      const now = cursorRowKey();
      setMessage(
        now
          ? `Another user archived ${target}, and the cursor moved to ${now}.`
          : `Another user archived ${target}.`,
      );
    }, 1000);
  };

  const reset = async () => {
    resetStore();
    await runtime.root.data.query?.refetch?.();
    setMessage("Orders restored.");
  };

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="demo__toolbar">
        <button type="button" onClick={archiveSoon} disabled={countdown > 0}>
          {countdown > 0
            ? `Archiving the cursor's order in ${countdown} s…`
            : "Another user archives the cursor's order"}
        </button>
        <button type="button" onClick={reset}>
          Reset
        </button>
        <span role="status">{message}</span>
      </div>
      <GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />
    </GridRuntimeProvider>
  );
}
