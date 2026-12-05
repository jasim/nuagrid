// End-to-end runtime coverage over `restGridDataSource` for orders → lines →
// notes, exercised through load → sort → expand → edit → its answer
// (saved with the submitted value, saved with the server's value, refused)
// → refetch.
//
// The fake REST transport is a pair of injectable async stubs per level —
// each level keeps a deferred queue so a test can resolve/reject the n-th
// call deterministically without racing microtasks.

import { describe, expect, it } from "vitest";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";
import type {
  FetchPageRequest,
  FetchPageResponse,
  CommitOp,
  WriteAnswer,
} from "../data-sources/types";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { restGridDataSource } from "../data-sources/rest/rest-grid-source";
import type { RestEndpointFactory } from "../data-sources/rest/rest-grid-source";
import {
  commitEach,
  sourceOwnedRowQuery,
} from "../data-sources/rest/rest-level-source";
import {
  childPath,
  makeRowId,
  rootPath,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { ROW_MULTISELECT_LIST } from "../types/interaction";

// ---------------------------------------------------------------------
// Fixture: orders → lines → notes.
// ---------------------------------------------------------------------

const textColumn = (id: string, name: string) => ({
  id,
  name,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  compare: (a: unknown, b: unknown) =>
    String(a ?? "").localeCompare(String(b ?? "")),
});
const numberColumn = (id: string, name: string) => ({
  id,
  name,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  compare: (a: unknown, b: unknown) => (Number(a) || 0) - (Number(b) || 0),
});

const ordersColumns = [
  textColumn("id", "Id"),
  textColumn("customer", "Customer"),
  numberColumn("amount", "Amount"),
];
const linesColumns = [
  textColumn("id", "Id"),
  textColumn("sku", "SKU"),
  numberColumn("qty", "Qty"),
];
const notesColumns = [textColumn("id", "Id"), textColumn("text", "Text")];

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: ordersColumns,
      options: {},
      childLevels: ["lines"],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: linesColumns,
      options: {},
      childLevels: ["notes"],
    },
    notes: {
      name: "notes",
      rowHeaderColumn: "none",
      columns: notesColumns,
      options: {},
      childLevels: [],
    },
  },
};

// ---------------------------------------------------------------------
// Test harness — controllable promises for each level's endpoints.
// ---------------------------------------------------------------------

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (err: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Drain queued microtasks. The rest source's promise chain is several
// awaits deep — a tight loop ensures we observe the settled state.
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

type SetOp = Extract<CommitOp, { kind: "set" }>;
type RemoveOp = Extract<CommitOp, { kind: "remove" }>;

// Per-level transport — hands every call back to the test as a deferred,
// so tests resolve/reject in whatever order they want.
type Transport = {
  fetchCalls: Array<{
    req: FetchPageRequest;
    deferred: Deferred<FetchPageResponse>;
  }>;
  patchCalls: Array<{
    req: SetOp;
    deferred: Deferred<WriteAnswer>;
  }>;
  removeCalls: Array<{
    req: RemoveOp;
    deferred: Deferred<void>;
  }>;
  fetchPage: (req: FetchPageRequest) => Promise<FetchPageResponse>;
  patchCell: (req: SetOp) => Promise<WriteAnswer>;
  removeNode: (req: RemoveOp) => Promise<void>;
};

function makeTransport(): Transport {
  const fetchCalls: Transport["fetchCalls"] = [];
  const patchCalls: Transport["patchCalls"] = [];
  const removeCalls: Transport["removeCalls"] = [];
  return {
    fetchCalls,
    patchCalls,
    removeCalls,
    fetchPage: async (req) => {
      const d = deferred<FetchPageResponse>();
      fetchCalls.push({ req, deferred: d });
      return d.promise;
    },
    patchCell: async (req) => {
      const d = deferred<WriteAnswer>();
      patchCalls.push({ req, deferred: d });
      return d.promise;
    },
    removeNode: async (req) => {
      const d = deferred<void>();
      removeCalls.push({ req, deferred: d });
      return d.promise;
    },
  };
}

// Endpoint factory wired around a per-level transport.
function endpointFor(t: Transport): RestEndpointFactory {
  return () => ({
    fetchPage: t.fetchPage,
    commit: commitEach({
      patchCell: t.patchCell,
      insertNode: async (op) => op.node,
      removeNode: t.removeNode,
    }),
    rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
  });
}

const ordersFixture = (): TreeNode[] => [
  {
    rowKey: "O1",
    levelName: "orders",
    columns: { id: "O1", customer: "Acme", amount: 100 },
  },
  {
    rowKey: "O2",
    levelName: "orders",
    columns: { id: "O2", customer: "Beta", amount: 200 },
  },
];

const linesFixture = (): TreeNode[] => [
  {
    rowKey: "L1",
    levelName: "lines",
    columns: { id: "L1", sku: "SKU-1", qty: 1 },
  },
  {
    rowKey: "L2",
    levelName: "lines",
    columns: { id: "L2", sku: "SKU-2", qty: 5 },
  },
];

// ---------------------------------------------------------------------
// E2E lifecycle.
// ---------------------------------------------------------------------

describe("GridRuntime over restGridDataSource — full lifecycle", () => {
  const ordersRoot = rootPath("orders");

  function buildRig(interaction = false) {
    const orders = makeTransport();
    const lines = makeTransport();
    const notes = makeTransport();
    const dataSource = restGridDataSource({
      schema,
      endpoints: {
        orders: endpointFor(orders),
        lines: endpointFor(lines),
        notes: endpointFor(notes),
      },
      // Fetch again right after a write is answered.
      refreshDelay: 0,
    });

    const events: Array<{ kind: string; payload: unknown }> = [];
    const runtime = createGridRuntime({
      schema,
      dataSource,
      ...(interaction ? { interaction: ROW_MULTISELECT_LIST } : {}),
      on: {
        saved: (p) => events.push({ kind: "saved", payload: p }),
        failed: (p) => events.push({ kind: "failed", payload: p }),
        levelStatusChanged: (p) =>
          events.push({ kind: "levelStatusChanged", payload: p }),
      },
    });
    return { runtime, orders, lines, notes, events };
  }

  it("loads the root: fetchPage fires once, status initialLoading → ready, snapshot carries the fetched nodes", async () => {
    const { runtime, orders } = buildRig();

    expect(orders.fetchCalls).toHaveLength(1);
    expect(runtime.root.data.state().status).toBe("initialLoading");

    orders.fetchCalls[0].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();

    const snap = runtime.root.data.state().snapshot;
    expect(snap.nodes.map((n) => n.columns.id)).toEqual(["O1", "O2"]);
    expect("pagination" in snap).toBe(false);
  });

  it("query.sort on the root issues exactly one new fetchPage with the descriptor", async () => {
    const { runtime, orders } = buildRig();
    orders.fetchCalls[0].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();

    runtime.root.data.query!.sort!.set([{ colId: "amount", direction: "asc" }]);
    expect(orders.fetchCalls).toHaveLength(2);
    expect(orders.fetchCalls[1].req.sort).toEqual([
      { colId: "amount", direction: "asc" },
    ]);
  });

  it("expanding a row resolves the child source once, transitions loading → ready", async () => {
    const { runtime, orders, lines } = buildRig();
    orders.fetchCalls[0].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();

    runtime.root.childLevels!.toggle(makeRowId(ordersRoot, "O1"));
    const linesPath = childPath(ordersRoot, "O1", "lines");

    expect(lines.fetchCalls).toHaveLength(1);
    expect(runtime.level(linesPath).data.state().status).toBe("initialLoading");

    lines.fetchCalls[0].deferred.resolve({
      nodes: linesFixture(),
      totalCount: 2,
    });
    await flush();

    expect(runtime.level(linesPath).data.state().status).toBe("ready");
    expect(
      runtime
        .level(linesPath)
        .data.state()
        .snapshot.nodes.map((n) => n.columns.id),
    ).toEqual(["L1", "L2"]);
  });

  it("writeCell saved: the server confirms the value; one saved event with it", async () => {
    const { runtime, orders, events } = buildRig();
    orders.fetchCalls[0].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();

    const coord = { rowId: makeRowId(ordersRoot, "O1"), colId: "amount" };
    runtime.root.writeCell(coord, 150);
    expect(orders.patchCalls).toHaveLength(1);
    // Nothing fires when the write is made.
    expect(events.filter((e) => e.kind === "saved")).toEqual([]);

    orders.patchCalls[0].deferred.resolve({ values: { amount: 150 } });
    await flush();

    const saved = events.filter((e) => e.kind === "saved").map((e) => e.payload);
    expect(saved).toEqual([
      {
        path: ordersRoot,
        op: expect.objectContaining({
          kind: "set",
          rowKey: "O1",
          colId: "amount",
          value: 150,
        }),
        value: 150,
      },
    ]);
    expect(events.filter((e) => e.kind === "failed")).toEqual([]);
  });

  it("writeCell saved with the server's value: the snapshot shows it before saved fires", async () => {
    const { runtime, orders, events } = buildRig();
    orders.fetchCalls[0].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();

    const shownWhenSaved: unknown[] = [];
    runtime.on("saved", () => {
      shownWhenSaved.push(
        runtime.root.data
          .state()
          .snapshot.nodes.find((n) => n.columns.id === "O1")?.columns.amount,
      );
    });

    const coord = { rowId: makeRowId(ordersRoot, "O1"), colId: "amount" };
    runtime.root.writeCell(coord, 150);
    orders.patchCalls[0].deferred.resolve({ values: { amount: 175 } });
    await flush();

    const updated = runtime.root.data
      .state()
      .snapshot.nodes.find((n) => n.columns.id === "O1");
    expect(updated?.columns.amount).toBe(175);
    expect(shownWhenSaved).toEqual([175]);

    const saved = events.filter((e) => e.kind === "saved").map((e) => e.payload);
    expect(saved).toEqual([
      {
        path: ordersRoot,
        op: expect.objectContaining({ kind: "set", rowKey: "O1", value: 150 }),
        value: 175,
      },
    ]);
  });

  it("writeCell refused: one failed { mark: 'rejected' }; the cell shows the server's value without a second write", async () => {
    const { runtime, orders, events } = buildRig();
    orders.fetchCalls[0].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();

    const coord = { rowId: makeRowId(ordersRoot, "O1"), colId: "amount" };
    runtime.root.writeCell(coord, 150);
    // Under commitEach a host function that throws refuses its op.
    orders.patchCalls[0].deferred.reject(
      new Error("403 Forbidden — column read-only"),
    );
    await flush();

    const snap = runtime.root.data.state().snapshot;
    expect(snap.nodes.find((n) => n.columns.id === "O1")?.columns.amount).toBe(
      100,
    );
    // The cell keeps the refusal and the user's value until it is edited
    // again.
    expect(snap.cellWrites?.get("O1")?.get("amount")).toEqual({
      kind: "rejected",
      reason: "403 Forbidden — column read-only",
      value: 150,
    });

    const failed = events.filter((e) => e.kind === "failed").map((e) => e.payload);
    expect(failed).toEqual([
      {
        path: ordersRoot,
        op: expect.objectContaining({ kind: "set", rowKey: "O1", value: 150 }),
        mark: "rejected",
        reason: "403 Forbidden — column read-only",
      },
    ]);
    expect(events.filter((e) => e.kind === "saved")).toEqual([]);
    expect(orders.patchCalls).toHaveLength(1);
  });

  it("refused REST removal brings the row back with its refusal", async () => {
    const { runtime, orders } = buildRig(true);
    orders.fetchCalls[0].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();

    const orderOne = makeRowId(ordersRoot, "O1");
    runtime.root.setRowSelection(new Set([orderOne]));
    runtimeInternalsFor(runtime).cursorManager.moveRowCursorTo({
      path: ordersRoot,
      rowId: orderOne,
    }, "take");
    const target = runtime.rowOperations.selectedDataTargets()[0]!;
    const removal = runtime.rowOperations.remove([target]);

    expect(orders.removeCalls).toHaveLength(1);
    expect(orders.removeCalls[0].req).toEqual({ kind: "remove", rowKey: "O1" });
    // The row leaves the view at once, and the cursor moves off it.
    expect(
      runtime.root.data.state().snapshot.nodes.map(({ rowKey }) => rowKey),
    ).toEqual(["O2"]);
    expect(
      runtimeInternalsFor(runtime).cursorManager.currentRowCursor(),
    ).toEqual({ path: ordersRoot, rowId: makeRowId(ordersRoot, "O2") });

    orders.removeCalls[0].deferred.reject(new Error("delete denied"));
    const result = await removal;

    expect(result).toMatchObject({
      kind: "partial",
      removed: [],
      refused: [{ target: { row: { id: orderOne } }, reason: "delete denied" }],
      failed: { row: { id: orderOne } },
    });
    expect(result.kind === "partial" && String(result.error)).toContain(
      "delete denied",
    );
    // The refused row is back, marked with the refusal; nothing was sent
    // again.
    const snap = runtime.root.data.state().snapshot;
    expect(snap.nodes.map(({ rowKey }) => rowKey)).toEqual(["O1", "O2"]);
    expect(snap.rowWrites?.get("O1")).toEqual({
      kind: "rejected",
      reason: "delete denied",
    });
    expect(orders.removeCalls).toHaveLength(1);
  });

  it("refetch issues a new fetchPage; status flips ready → refreshing → ready", async () => {
    const { runtime, orders, events } = buildRig();
    orders.fetchCalls[0].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();
    expect(runtime.root.data.state().status).toBe("ready");

    runtime.root.data.query!.refetch!();
    expect(orders.fetchCalls).toHaveLength(2);
    expect(runtime.root.data.state().status).toBe("refreshing");

    orders.fetchCalls[1].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();
    expect(runtime.root.data.state().status).toBe("ready");

    const statuses = events
      .filter((e) => e.kind === "levelStatusChanged")
      .map((e) => (e.payload as { status: string }).status);
    expect(statuses).toEqual(["ready", "refreshing", "ready"]);
  });
});

// ---------------------------------------------------------------------
// Success metrics — source-shaped rows and source swap.
// ---------------------------------------------------------------------

describe("Success metric: REST source rows are already shaped for display", () => {
  const ordersRoot = rootPath("orders");

  // Schema with one flat level — the bare-minimum scenario for a
  // 100×30-style table whose source owns query shaping.
  const flatSchema: GridSchema = {
    rootLevel: "orders",
    levels: {
      orders: {
        name: "orders",
        rowHeaderColumn: "none",
        columns: ordersColumns,
        options: {},
        childLevels: [],
      },
    },
  };

  // REST sources publish endpoint-shaped rows. Applying a sort descriptor
  // refetches, and the displayed row order remains exactly what the endpoint
  // returns.
  it("query.sort does not reorder displayed rows locally", async () => {
    // Source returns nodes in a deliberately scrambled-by-amount order.
    const orders = makeTransport();
    const dataSource = restGridDataSource({
      schema: flatSchema,
      endpoints: { orders: endpointFor(orders) },
    });
    const runtime = createGridRuntime({ schema: flatSchema, dataSource });

    orders.fetchCalls[0].deferred.resolve({
      nodes: [
        {
          rowKey: "O1",
          levelName: "orders",
          columns: { id: "O1", customer: "Acme", amount: 300 },
        },
        {
          rowKey: "O2",
          levelName: "orders",
          columns: { id: "O2", customer: "Beta", amount: 100 },
        },
        {
          rowKey: "O3",
          levelName: "orders",
          columns: { id: "O3", customer: "Gamma", amount: 200 },
        },
      ],
      totalCount: 3,
    });
    await flush();

    const before = runtime.root
      .displayedRows()
      .rows.map((r) => r.columns.amount);
    expect(before).toEqual([300, 100, 200]);

    // Apply a sort descriptor. The REST source refetches; we resolve it with
    // the SAME unsorted nodes.
    // If the pipeline ran withSort, the displayed order would be [100,200,300].
    runtime.root.data.query!.sort!.set([{ colId: "amount", direction: "asc" }]);
    orders.fetchCalls[1].deferred.resolve({
      nodes: [
        {
          rowKey: "O1",
          levelName: "orders",
          columns: { id: "O1", customer: "Acme", amount: 300 },
        },
        {
          rowKey: "O2",
          levelName: "orders",
          columns: { id: "O2", customer: "Beta", amount: 100 },
        },
        {
          rowKey: "O3",
          levelName: "orders",
          columns: { id: "O3", customer: "Gamma", amount: 200 },
        },
      ],
      totalCount: 3,
    });
    await flush();

    const after = runtime.root
      .displayedRows()
      .rows.map((r) => r.columns.amount);
    expect(after).toEqual([300, 100, 200]);
  });

  it("query.filter does not drop displayed rows locally", async () => {
    const orders = makeTransport();
    const dataSource = restGridDataSource({
      schema: flatSchema,
      endpoints: { orders: endpointFor(orders) },
    });
    const runtime = createGridRuntime({ schema: flatSchema, dataSource });
    orders.fetchCalls[0].deferred.resolve({
      nodes: [
        {
          rowKey: "O1",
          levelName: "orders",
          columns: { id: "O1", customer: "Acme", amount: 300 },
        },
        {
          rowKey: "O2",
          levelName: "orders",
          columns: { id: "O2", customer: "Beta", amount: 100 },
        },
      ],
      totalCount: 2,
    });
    await flush();

    // Apply a filter that, if run client-side, would exclude both rows.
    runtime.root.data.query!.filter!.set({ amount: () => false });
    // The REST source refetches; resolve with both rows still present
    // (endpoint's prerogative).
    orders.fetchCalls[1].deferred.resolve({
      nodes: [
        {
          rowKey: "O1",
          levelName: "orders",
          columns: { id: "O1", customer: "Acme", amount: 300 },
        },
        {
          rowKey: "O2",
          levelName: "orders",
          columns: { id: "O2", customer: "Beta", amount: 100 },
        },
      ],
      totalCount: 2,
    });
    await flush();

    const ids = runtime.root.displayedRows().rows.map((r) => r.columns.id);
    expect(ids).toEqual(["O1", "O2"]);
  });
});

describe("Success metric: switching source kinds requires no schema or component change", () => {
  const ordersRoot = rootPath("orders");
  const flatSchema: GridSchema = {
    rootLevel: "orders",
    levels: {
      orders: {
        name: "orders",
        rowHeaderColumn: "none",
        columns: ordersColumns,
        options: {},
        childLevels: [],
      },
    },
  };

  // The same `GridSchema` powers both source kinds — the runtime contract
  // is identical, only the construction-time wiring of `dataSource`
  // differs. Components that read `runtime.displayedRowsFor` cannot tell
  // which source provided the data.
  it("inMemoryGridDataSource and restGridDataSource present an identical displayedRows contract for the same schema", async () => {
    // 1) In-memory: the source ships fully resolved on construction, so
    //    the snapshot is `ready` immediately.
    const ds1 = inMemoryGridDataSource({
      schema: flatSchema,
      tree: ordersFixture(),
      levels: {
        orders: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    });
    const rt1 = createGridRuntime({ schema: flatSchema, dataSource: ds1 });
    expect(rt1.root.data.state().status).toBe("ready");
    const memRows = rt1.root.displayedRows().rows.map((r) => ({
      id: r.columns.id,
      amount: r.columns.amount,
    }));

    // 2) REST: the source loads asynchronously, but once `ready` exposes
    //    the same row shape through the same runtime API.
    const orders = makeTransport();
    const ds2 = restGridDataSource({
      schema: flatSchema,
      endpoints: { orders: endpointFor(orders) },
    });
    const rt2 = createGridRuntime({ schema: flatSchema, dataSource: ds2 });
    orders.fetchCalls[0].deferred.resolve({
      nodes: ordersFixture(),
      totalCount: 2,
    });
    await flush();

    const restRows = rt2.root.displayedRows().rows.map((r) => ({
      id: r.columns.id,
      amount: r.columns.amount,
    }));

    expect(memRows).toEqual([
      { id: "O1", amount: 100 },
      { id: "O2", amount: 200 },
    ]);
    expect(restRows).toEqual(memRows);
  });
});
