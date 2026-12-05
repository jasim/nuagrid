import { describe, expect, it, vi } from "vitest";
import { rootPath, type GridPath } from "../../types/identity";
import type { GridSchema } from "../../types/schema";
import type { CommitOp, CommitResult } from "../types";
import type { AncestorChain } from "./ancestor";
import { ancestor } from "./ancestor";
import { restGridDataSource } from "./rest-grid-source";
import {
  sourceOwnedRowQuery,
  type RestLevelSourceOpts,
} from "./rest-level-source";

const textColumn = (id: string, name: string) => ({
  id,
  name,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
});
const numberColumn = (id: string, name: string) => ({
  id,
  name,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
});

const orderColumns = [
  textColumn("id", "Id"),
  textColumn("customer", "Customer"),
];
const lineColumns = [textColumn("id", "Id"), numberColumn("amount", "Amount")];
const noteColumns = [textColumn("id", "Id"), textColumn("text", "Text")];

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: orderColumns,
      options: {},
      childLevels: ["lines"],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: lineColumns,
      options: {},
      childLevels: ["notes"],
    },
    notes: {
      name: "notes",
      rowHeaderColumn: "none",
      columns: noteColumns,
      options: {},
      childLevels: [],
    },
  },
};

function makeOpts(): RestLevelSourceOpts {
  return {
    fetchPage: async () => ({ nodes: [] }),
    rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
  };
}

describe("restGridDataSource", () => {
  it("rootSource invokes the root factory with ancestors=[] once, and builds a fresh level source on each call", () => {
    const ordersFactory = vi.fn(
      ({ ancestors }: { ancestors: AncestorChain }) => {
        expect(ancestors).toEqual([]);
        return makeOpts();
      },
    );
    const ds = restGridDataSource({
      schema,
      endpoints: { orders: ordersFactory },
    });
    const a = ds.rootSource();
    const b = ds.rootSource();
    // The contract: a data source never hands out a level source it
    // returned before. The adapter level for the path is built once.
    expect(a).not.toBe(b);
    expect(ordersFactory).toHaveBeenCalledTimes(1);
  });

  it("resolveChild on the root passes a single-entry chain to the child factory", () => {
    const linesFactory = vi.fn(
      ({ ancestors }: { ancestors: AncestorChain }) => {
        expect(ancestors).toEqual([{ levelName: "orders", rowKey: "O1" }]);
        return makeOpts();
      },
    );
    const ds = restGridDataSource({
      schema,
      endpoints: {
        orders: () => makeOpts(),
        lines: linesFactory,
      },
    });
    ds.resolveChild(rootPath("orders"), "O1", "lines");
    expect(linesFactory).toHaveBeenCalledTimes(1);
  });

  it("resolveChild at depth 2 passes the full chain leading down to (but not including) the child level", () => {
    const notesFactory = vi.fn(
      ({ ancestors }: { ancestors: AncestorChain }) => {
        expect(ancestors).toEqual([
          { levelName: "orders", rowKey: "O1" },
          { levelName: "lines", rowKey: "L7" },
        ]);
        return makeOpts();
      },
    );
    const ds = restGridDataSource({
      schema,
      endpoints: {
        orders: () => makeOpts(),
        lines: () => makeOpts(),
        notes: notesFactory,
      },
    });
    ds.resolveChild("orders.O1.lines" as GridPath, "L7", "notes");
    expect(notesFactory).toHaveBeenCalledTimes(1);
  });

  it("ancestor() helper inside a factory returns rowKeys; throws with the rendered chain for missing names", () => {
    const linesFactory = vi.fn(
      ({ ancestors }: { ancestors: AncestorChain }) => {
        expect(ancestor(ancestors, "orders")).toBe("O1");
        expect(() => ancestor(ancestors, "odders")).toThrow(
          /No ancestor at level 'odders' — chain is \[orders→O1\]/,
        );
        return makeOpts();
      },
    );
    const ds = restGridDataSource({
      schema,
      endpoints: {
        orders: () => makeOpts(),
        lines: linesFactory,
      },
    });
    ds.resolveChild(rootPath("orders"), "O1", "lines");
    expect(linesFactory).toHaveBeenCalledTimes(1);
  });

  it("resolveChild called twice returns a fresh source each time (no internal cache)", () => {
    const ds = restGridDataSource({
      schema,
      endpoints: {
        orders: () => makeOpts(),
        lines: () => makeOpts(),
      },
    });
    const a = ds.resolveChild(rootPath("orders"), "O1", "lines");
    const b = ds.resolveChild(rootPath("orders"), "O1", "lines");
    expect(a).not.toBe(b);
  });

  it("dispose closes the level sources it built: their loads settle as disposed", async () => {
    const ds = restGridDataSource({
      schema,
      endpoints: {
        orders: () => makeOpts(),
        lines: () => makeOpts(),
      },
    });
    const root = ds.rootSource();
    const lines = ds.resolveChild(rootPath("orders"), "O1", "lines");
    const rootSub = vi.fn();
    const linesSub = vi.fn();
    root.subscribe(rootSub);
    lines.subscribe(linesSub);

    ds.dispose();

    // The data source is one kernel for every level: closing it releases
    // them all, and waits for nothing.
    await expect(
      root.query!.sort!.set([{ colId: "id", direction: "asc" }]),
    ).resolves.toEqual({ kind: "disposed" });
    await expect(
      lines.query!.sort!.set([{ colId: "id", direction: "asc" }]),
    ).resolves.toEqual({ kind: "disposed" });
    expect(rootSub).not.toHaveBeenCalled();
    expect(linesSub).not.toHaveBeenCalled();
  });

  it("throws at construction when schema.rootLevel is not in schema.levels", () => {
    const bad: GridSchema = {
      rootLevel: "missing",
      levels: { orders: schema.levels.orders },
    };
    expect(() =>
      restGridDataSource({
        schema: bad,
        endpoints: { orders: () => makeOpts() },
      }),
    ).toThrow(/rootLevel 'missing' not found/);
  });

  it("throws when a level used at runtime has no entry in endpoints", () => {
    const ds = restGridDataSource({
      schema,
      endpoints: {
        orders: () => makeOpts(),
        lines: () => makeOpts(),
      },
    });
    expect(() =>
      ds.resolveChild("orders.O1.lines" as GridPath, "L7", "notes"),
    ).toThrow(/endpoints has no entry for level 'notes'/);
  });

  it("rejects a parentPath whose root segment doesn't match schema.rootLevel", () => {
    const ds = restGridDataSource({
      schema,
      endpoints: {
        orders: () => makeOpts(),
        lines: () => makeOpts(),
      },
    });
    expect(() =>
      ds.resolveChild("warehouses.W1.lines" as GridPath, "L7", "notes"),
    ).toThrow(/does not match schema\.rootLevel 'orders'/);
  });

  // A level's changes outlive it: the runtime disposes a child level when its
  // parent row leaves, and builds it again when the row comes back.
  it("sends a disposed level's changes in order, and the rebuilt level fetches after them", async () => {
    const flush = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    let fetches = 0;
    const commits: Array<{
      ops: readonly CommitOp[];
      answer: (results: readonly CommitResult[]) => void;
    }> = [];
    const ds = restGridDataSource({
      schema,
      refreshDelay: 0,
      endpoints: {
        orders: () => makeOpts(),
        lines: () => {
          return {
            rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
            fetchPage: async () => {
              fetches += 1;
              return {
                nodes: [
                  { rowKey: "L1", levelName: "lines", columns: { id: "L1" } },
                ],
              };
            },
            commit: (ops) =>
              new Promise((resolve) => commits.push({ ops, answer: resolve })),
          };
        },
      },
    });
    const first = ds.resolveChild(rootPath("orders"), "O1", "lines");
    await flush();
    first.write!.edit([{ rowKey: "L1", colId: "id", value: "x" }]);
    first.write!.edit([{ rowKey: "L1", colId: "amount", value: 2 }]);
    first.dispose();

    const second = ds.resolveChild(rootPath("orders"), "O1", "lines");
    await flush();
    // The rebuilt level fetches when it opens.
    expect(fetches).toBe(2);
    // One commit is in flight per data source: the rebuilt level's change
    // waits too.
    second.write!.edit([{ rowKey: "L1", colId: "id", value: "z" }]);

    expect(commits.map((c) => c.ops.map((op) => op.kind === "set" && op.value))).toEqual([["x"]]);
    commits[0].answer([{ status: "fulfilled", value: {} }]);
    await flush();
    expect(commits[1].ops.map((op) => op.kind === "set" && op.value)).toEqual([
      2,
      "z",
    ]);
    expect(fetches).toBe(2);

    commits[1].answer([
      { status: "fulfilled", value: {} },
      { status: "fulfilled", value: {} },
    ]);
    await flush();
    expect(fetches).toBe(3);
    expect(second.state().snapshot.cellWrites).toBeUndefined();
  });

  it("sends the writes of levels of different parents one commit at a time, in order, each through its own endpoint", async () => {
    const flush = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    const commits: Array<{
      order: string;
      answer: (results: readonly CommitResult[]) => void;
    }> = [];
    const ds = restGridDataSource({
      schema,
      endpoints: {
        orders: () => makeOpts(),
        lines: ({ ancestors }) => ({
          rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
          fetchPage: async () => ({
            nodes: [
              { rowKey: "L1", levelName: "lines", columns: { id: "L1" } },
            ],
          }),
          commit: (ops) =>
            new Promise((resolve) =>
              commits.push({
                order: ancestor(ancestors, "orders"),
                answer: () =>
                  resolve(ops.map(() => ({ status: "fulfilled", value: {} }))),
              }),
            ),
        }),
      },
    });
    const one = ds.resolveChild(rootPath("orders"), "O1", "lines");
    const two = ds.resolveChild(rootPath("orders"), "O2", "lines");
    await flush();
    one.write!.edit([{ rowKey: "L1", colId: "id", value: "x" }]);
    two.write!.edit([{ rowKey: "L1", colId: "id", value: "y" }]);
    await flush();
    expect(commits.map((c) => c.order)).toEqual(["O1"]);
    commits[0].answer([]);
    await flush();
    expect(commits.map((c) => c.order)).toEqual(["O1", "O2"]);
    ds.dispose();
  });
});
