const orders = runtime.root;
const cursor = cursorManagerFor(runtime);

// Search and sort go to the data source through the level.
<input onChange={(e) => orders.data.query?.filter?.set({ q: e.target.value })} />
<button onClick={() => orders.data.query?.sort?.set([{ colId: "total", direction: "desc" }])}>
  Total, high first
</button>

// Expansion, cursor, and ranges are runtime commands.
<button onClick={() => orders.childLevels?.expandAll()}>Expand all</button>
<button onClick={() => orders.focusRow("1003", { colId: "status" })}>Find SO-1003</button>
<button onClick={() => cursor.setCellRange(lines.path, firstQty, lastQty)}>Select Qty</button>

// Writes go through the level, and the runtime reports each one once it is saved.
<button onClick={() => orders.writeCell({ rowId, colId: "status" }, "Shipped")}>Ship</button>
runtime.on("saved", ({ path, op, value }) => savedLog.push({ path, op, value }));
