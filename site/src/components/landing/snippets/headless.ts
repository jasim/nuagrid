import {
  createGridRuntime,
  cursorManagerFor,
  childPath,
  makeRowId,
} from "@nuagrid/grid";

const runtime = createGridRuntime({ schema, dataSource });
const orders = runtime.root;

// Expand order 1001, just as pressing Space on its Order cell does.
orders.childLevels?.expand(makeRowId(orders.path, "1001"));

// Place the cell cursor on a line item inside order 1001.
const lines = childPath(orders.path, "1001", "lines");
cursorManagerFor(runtime).moveCellCursorTo({
  path: lines,
  rowId: makeRowId(lines, "a"),
  colId: "qty",
});

// Read the exact rows that the React view renders.
runtime.level(lines).displayedRows().rows;
