import { describe, expect, it, vi } from "vitest";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { inMemoryLevelSource } from "../data-sources/memory/in-memory-level-source";
import { RESET } from "../data-sources/nodes-change";
import type {
  AdapterLevel,
  CellEdit,
  CommitEndpoint,
  CommitResult,
  FetchAnswer,
  GridDataSource,
  LevelDataSource,
  LevelSnapshot,
  SourceLoadResult,
} from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import {
  childPath,
  makeLevelRowId,
  makeRowId,
  pathOfRowId,
  rootPath,
  rowKeyOfRowId,
  trailingEdge,
  type GridPath,
  type RowKey,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { ColumnSchema, GridSchema, LevelSchema } from "../types/schema";
import {
  CELL_EDITING_GRID,
  CELL_GRID_WITH_ACTIVE_ROW,
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  CELL_PRIMARY_WITH_SIDE_PANEL_ROW,
  ROW_MULTISELECT_LIST,
  ROW_PRIMARY_MASTER_DETAIL,
  ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
} from "../types/interaction";
import type { GridInteractionConfig } from "../types/interaction";
import { rowInteractionStatusFor } from "../types/row-selection";
import { displayedRowById } from "../types/level-row";

const TestEditor = () => null;
const rowsRoot = rootPath("rows");
const reportRoot = rootPath("cat");

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const cols: ColumnSchema[] = [
  {
    id: "name",
    name: "Name",
    renderCell: ({ value }) => String(value ?? ""),
    edit: {
      editor: TestEditor,
      startsOn: ["enter", "type", "doubleClick"],
    },
  },
  {
    id: "qty",
    name: "Qty",
    renderCell: ({ value }) => String(value ?? ""),
    compare: (a, b) => (Number(a) || 0) - (Number(b) || 0),
    edit: {
      editor: TestEditor,
      startsOn: ["enter", "type", "doubleClick"],
    },
  },
];

const textColumn = (id: string, name: string): ColumnSchema => ({
  id,
  name,
  renderCell: ({ value }) => String(value ?? ""),
});

const tableSchema: GridSchema = {
  rootLevel: "rows",
  levels: {
    rows: {
      name: "rows",
      rowHeaderColumn: "none",
      columns: cols,
      options: {
        allowPhantoms: true,
      },
      childLevels: [],
    },
  },
};

const tableNodes = (): TreeNode[] => [
  {
    rowKey: "a",
    levelName: "rows",
    columns: { id: "a", name: "Apple", qty: 1 },
  },
  {
    rowKey: "b",
    levelName: "rows",
    columns: { id: "b", name: "Banana", qty: 2 },
  },
];

const reportSchema: GridSchema = {
  rootLevel: "cat",
  levels: {
    cat: {
      name: "cat",
      rowHeaderColumn: "none",
      columns: [
        {
          id: "name",
          name: "C",
          renderCell: ({ value }) => String(value ?? ""),
        },
      ],
      options: {},
      childLevels: ["items"],
    } as LevelSchema,
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [
        {
          id: "name",
          name: "I",
          renderCell: ({ value }) => String(value ?? ""),
        },
      ],
      options: {},
      childLevels: [],
    } as LevelSchema,
  },
};

const reportTree: TreeNode[] = [
  {
    rowKey: "Fruit",
    levelName: "cat",
    columns: { name: "Fruit" },
    children: {
      items: [
        { rowKey: "Apple", levelName: "items", columns: { name: "Apple" } },
        {
          rowKey: "Banana",
          levelName: "items",
          columns: { name: "Banana" },
        },
      ],
    },
  },
];

const booksSchema: GridSchema = {
  rootLevel: "books",
  levels: {
    books: {
      name: "books",
      rowHeaderColumn: "none",
      columns: [textColumn("title", "Title")],
      options: {
        allowPhantoms: true,
      },
      childLevels: ["quotes"],
    },
    quotes: {
      name: "quotes",
      rowHeaderColumn: "none",
      columns: [textColumn("text", "Quote")],
      options: {
        allowPhantoms: true,
      },
      childLevels: [],
    },
  },
};

function tableDataSource() {
  return inMemoryGridDataSource({
    schema: tableSchema,
    tree: tableNodes(),
    levels: {
      rows: { sortMode: "none", filterMode: "none", paginationMode: "none" },
    },
  });
}

function dataSourceWithRoot(source: LevelDataSource): GridDataSource {
  return {
    rootSource: () => source,
    resolveChild: () => {
      throw new Error("not used");
    },
    canHaveChildRows: () => true,
    dispose: () => {},
  };
}

// The table's in-memory data source, with the root level's `edit` inputs
// recorded: a write fires no event when it is made, so tests count these.
function tableDataSourceWithEdits(schema: GridSchema = tableSchema) {
  const inner = inMemoryGridDataSource({
    schema,
    tree: tableNodes(),
    levels: {
      rows: { sortMode: "none", filterMode: "none", paginationMode: "none" },
    },
  });
  const edits = vi.fn<(edits: readonly CellEdit[]) => void>();
  const dataSource: GridDataSource = {
    ...inner,
    rootSource: () => {
      const source = inner.rootSource();
      const write = source.write!;
      return {
        ...source,
        write: {
          ...write,
          edit: (changes) => {
            edits(changes);
            write.edit(changes);
          },
        },
      };
    },
  };
  return { dataSource, edits };
}

type TestLevelSnapshot = {
  readonly status?: "initialLoading" | "ready";
  readonly nodes: readonly TreeNode[];
  readonly footerRows?: LevelSnapshot["footerRows"];
};

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Promise<T>).then === "function"
  );
}

// One level path behind an adapter over the data source's kernel. Its fetch
// answers at once with the rows the test published, or, for a level that
// starts `initialLoading`, once the first rows are published. Its commit
// answers an insert with `createNode` (by default the node as it is), and a
// set or remove at once, keeping what it saved. A write without a promise is
// answered, fetched again and published in the task it is made in.
function testLevel(
  initial: TestLevelSnapshot,
  options: {
    readonly canAppendRow?: () => boolean;
    readonly createNode?: (
      node: TreeNode,
      atIndex: number | undefined,
    ) => TreeNode | Promise<TreeNode>;
  } = {},
) {
  let rows: FetchAnswer = {
    nodes: initial.nodes,
    ...(initial.footerRows ? { footerRows: initial.footerRows } : {}),
  };
  let firstLoad: ReturnType<typeof deferred<FetchAnswer>> | null =
    initial.status === "initialLoading" ? deferred<FetchAnswer>() : null;
  let canAppendRow = options.canAppendRow ?? (() => true);
  let notify: (() => void) | null = null;
  const createNode = vi.fn(
    options.createNode ?? ((node: TreeNode) => node),
  );
  // The server keeps what it saves, so the fetch after a write shows it.
  const save = (nodes: readonly TreeNode[]) => {
    rows = { ...rows, nodes };
  };
  const commit = vi.fn<CommitEndpoint>((ops) => {
    const answers = ops.map((op): unknown => {
      try {
        switch (op.kind) {
          case "insert": {
            const answer = createNode(op.node, op.atIndex);
            const keep = (node: TreeNode) => {
              save([...rows.nodes, node]);
              return node;
            };
            return isPromise(answer) ? answer.then(keep) : keep(answer);
          }
          case "set":
            save(
              rows.nodes.map((node) =>
                node.rowKey === op.rowKey
                  ? { ...node, columns: { ...node.columns, [op.colId]: op.value } }
                  : node,
              ),
            );
            return {};
          case "remove":
            save(rows.nodes.filter((node) => node.rowKey !== op.rowKey));
            return {};
        }
      } catch (error) {
        return Promise.reject(error);
      }
    });
    const fulfilled = (value: unknown): CommitResult => ({
      status: "fulfilled",
      value: value as TreeNode,
    });
    if (!answers.some(isPromise)) return answers.map(fulfilled);
    return Promise.all(
      answers.map((answer) =>
        Promise.resolve(answer).then(fulfilled, (reason): CommitResult => ({
          status: "rejected",
          reason,
        })),
      ),
    );
  });
  const level: AdapterLevel = {
    fetch: () => ({ request: {}, answer: firstLoad ? firstLoad.promise : rows }),
    commit,
    canAppendRow: () => canAppendRow(),
  };
  return {
    level,
    createNode,
    commit,
    setCanAppendRow: (next: () => boolean) => {
      canAppendRow = next;
    },
    // The server's rows change: the level fetches them.
    publish: (next: TestLevelSnapshot) => {
      rows = {
        nodes: next.nodes,
        ...(next.footerRows ? { footerRows: next.footerRows } : {}),
      };
      if (firstLoad) {
        const load = firstLoad;
        firstLoad = null;
        load.resolve(rows);
        return;
      }
      notify?.();
    },
    bind: (next: () => void) => {
      notify = next;
    },
  };
}

type TestLevel = ReturnType<typeof testLevel>;

// A data source over test levels, one per path.
function testDataSource(
  root: GridPath,
  levels: (path: GridPath) => TestLevel,
): GridDataSource {
  const known = new Map<GridPath, TestLevel>();
  const notifiers = new Set<(path: GridPath) => void>();
  return syncGridDataSource({
    rootPath: root,
    level: (path) => {
      let level = known.get(path);
      if (!level) known.set(path, (level = levels(path)));
      level.bind(() => {
        for (const notify of notifiers) notify(path);
      });
      return level.level;
    },
    canHaveChildRows: () => true,
    refreshDelay: 0,
    onRowsChanged: (notify) => {
      notifiers.add(notify);
      return () => notifiers.delete(notify);
    },
  });
}

function rootTestDataSource(level: TestLevel): GridDataSource {
  return testDataSource(rowsRoot, () => level);
}

function reportDataSource(): GridDataSource {
  return inMemoryGridDataSource({
    schema: reportSchema,
    tree: reportTree,
    levels: {
      cat: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      items: { sortMode: "none", filterMode: "none", paginationMode: "none" },
    },
  });
}

describe("GridRuntime", () => {

  it("rejects cell-grid row headers without independent row selection", () => {
    const rowHeaderSchema: GridSchema = {
      ...tableSchema,
      levels: {
        rows: {
          ...tableSchema.levels.rows,
          rowHeaderColumn: "empty-selectable-cell",
        },
      },
    };

    expect(() =>
      createGridRuntime({
        schema: rowHeaderSchema,
        dataSource: tableDataSource(),
        interaction: CELL_EDITING_GRID,
      }),
    ).toThrow(/row headers require independent row selection/);

    const runtime = createGridRuntime({
      schema: rowHeaderSchema,
      dataSource: tableDataSource(),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    runtime.dispose();
  });

  it("rejects ambiguous click and double-click row activation", () => {
    expect(() =>
      createGridRuntime({
        schema: tableSchema,
        dataSource: tableDataSource(),
        interaction: {
          ...CELL_GRID_WITH_ACTIVE_ROW,
          activeRow: {
            kind: "from-active-cell",
            activation: { startsOn: ["click", "doubleClick"] },
          },
        },
      }),
    ).toThrow(/cannot assign both click and doubleClick/);
  });

  it("uses one immutable interaction configuration internally and publicly", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: ROW_PRIMARY_MASTER_DETAIL,
    });

    expect(rt.interaction).toBe(runtimeInternalsFor(rt).interaction);
    expect(rt.interaction.activeRow).not.toHaveProperty("activation");
    expect(Object.isFrozen(rt.interaction)).toBe(true);
  });

  it("root displayedRows is identity-stable across no-op calls", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
    });
    const a = rt.root.displayedRows();
    const b = rt.root.displayedRows();
    expect(a).toBe(b);
  });

  it("root displayedRowSequence is identity-stable across no-op calls", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
    });
    const a = rt.root.displayedRowSequence();
    const b = rt.root.displayedRowSequence();

    expect(a).toBe(b);
    expect(a.rows).toEqual([
      { id: makeRowId(rowsRoot, "a"), kind: "data" },
      { id: makeRowId(rowsRoot, "b"), kind: "data" },
    ]);
  });

  it("controllerFor returns the same instance per path", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
    });
    const internals = runtimeInternalsFor(rt);
    const c1 = internals.controllerFor(rowsRoot);
    const c2 = internals.controllerFor(rowsRoot);
    expect(c1).toBe(c2);
  });

  it("guards public state reads after disposal", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
    });

    rt.dispose();
    rt.dispose();

    expect(() => rt.root.data.state()).toThrow(
      "GridRuntime has been disposed.",
    );
    expect(() => rt.root.displayedRows()).toThrow(
      "GridRuntime has been disposed.",
    );
  });

  it("drops an open edit on disposal, after which its editor callbacks do nothing", () => {
    const { dataSource, edits } = tableDataSourceWithEdits();
    const handler = vi.fn();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource,
      on: { saved: handler },
    });
    const c = runtimeInternalsFor(rt).controllerFor(rowsRoot);
    c.startEdit({ rowId: makeRowId(rowsRoot, "a"), colId: "qty" }, "doubleClick");
    const callbacks = c.editorCallbacks(c.getState().editing!.id, "tabular");
    callbacks.setValue(7);

    rt.dispose();

    expect(c.getState().editing).toBe(null);
    expect(() => {
      callbacks.setValue(8);
      callbacks.cancel();
      callbacks.commit(9);
    }).not.toThrow();
    expect(edits).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("guards retained source views after disposal", async () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: inMemoryGridDataSource({
        schema: tableSchema,
        tree: tableNodes(),
        levels: {
          rows: {
            sortMode: "client",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
    });
    const source = rt.root.data;

    rt.dispose();

    expect(() => source.state().snapshot).toThrow(
      "GridRuntime has been disposed.",
    );
    expect(() => source.subscribe(() => {})).toThrow(
      "GridRuntime has been disposed.",
    );
    await expect(
      source.query!.sort!.set([{ colId: "qty", direction: "asc" }]),
    ).rejects.toThrow("GridRuntime has been disposed.");
  });

  it("allows retained source-view unsubscribe after disposal", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
    });
    const source = rt.root.data;
    const unsubscribe = source.subscribe(() => {});

    rt.dispose();

    expect(() => unsubscribe()).not.toThrow();
  });

  it("distinguishes missing child sources from missing root sources", () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: reportDataSource(),
    });
    const unresolvedChildPath = childPath(
      reportRoot,
      "Fruit" as RowKey,
      "items",
    );

    expect(() => rt.level(unresolvedChildPath)).toThrow(
      "Grid level is no longer registered.",
    );
  });

  it("writeCell flows through the source and emits saved once the write is answered", () => {
    const { dataSource, edits } = tableDataSourceWithEdits();
    const saved = vi.fn();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource,
      on: { saved },
    });
    const coord = { rowId: makeRowId(rowsRoot, "a"), colId: "qty" };
    expect(rt.root.writeCell(coord, 99)).toBe(true);
    const displayed = rt.root.displayedRows();
    const updated = displayedRowById(displayed, makeRowId(rowsRoot, "a"));
    expect(updated?.columns.qty).toBe(99);
    expect(edits).toHaveBeenCalledWith([
      { rowKey: "a", colId: "qty", value: 99 },
    ]);
    // In memory, the write is answered in the task it is made in.
    expect(saved).toHaveBeenCalledOnce();
    expect(saved).toHaveBeenCalledWith({
      path: rowsRoot,
      op: expect.objectContaining({
        kind: "set",
        rowKey: "a",
        colId: "qty",
        value: 99,
      }),
      value: 99,
    });
  });

  it("sourceFor returns a read view with writable verbs hidden", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
    });
    const src = rt.root.data;
    expect(src.canWrite).toBe(true);
    expect("write" in src).toBe(false);
    expect("dispose" in src).toBe(false);
    expect(src.state().snapshot.nodes).toHaveLength(2);
  });

  it("sourceFor returns a live view for read and query operations", async () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: inMemoryGridDataSource({
        schema: tableSchema,
        tree: tableNodes(),
        levels: {
          rows: { sortMode: "client", filterMode: "none", paginationMode: "none" },
        },
      }),
    });
    const source = rt.root.data;
    const keys = () => source.state().snapshot.nodes.map((node) => node.rowKey);
    expect(keys()).toEqual(["a", "b"]);

    await source.query!.sort!.set([{ colId: "qty", direction: "desc" }]);

    expect(keys()).toEqual(["b", "a"]);
  });

  it("blocks editing and direct writes on a readonly source", () => {
    const readonlyDataSource: GridDataSource = {
      rootSource() {
        const writable = inMemoryLevelSource({
          initialNodes: tableNodes(),
          columns: tableSchema.levels.rows.columns,
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        });
        const readonly: LevelDataSource = {
          state: writable.state,
          subscribe: writable.subscribe,
          query: writable.query,
          dispose: writable.dispose,
        };
        return readonly;
      },
      resolveChild() {
        throw new Error("not used");
      },
      canHaveChildRows: () => true,
      dispose() {},
    };
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: readonlyDataSource,
    });
    const coord = { rowId: makeRowId(rowsRoot, "a"), colId: "qty" };
    const internals = runtimeInternalsFor(rt);
    internals.controllerFor(rowsRoot).startEdit(coord, "doubleClick");
    expect(internals.controllerFor(rowsRoot).getState().editing).toBeNull();
    expect(() => rt.root.writeCell(coord, 7)).toThrow(/readonly/);
  });

  it("expandRow resolves the child source exactly once per (path, rowKey, childLevel)", () => {
    const inner = reportDataSource();
    const resolveChild = vi.fn(inner.resolveChild);
    const dataSource: GridDataSource = {
      rootSource: inner.rootSource,
      resolveChild,
      canHaveChildRows: () => true,
      dispose: inner.dispose,
    };
    const rt = createGridRuntime({ schema: reportSchema, dataSource });
    const fruitRow = makeRowId(reportRoot, "Fruit");
    rt.root.childLevels!.toggle(fruitRow);
    rt.root.childLevels!.toggle(fruitRow); // collapse
    rt.root.childLevels!.toggle(fruitRow); // re-expand
    expect(resolveChild).toHaveBeenCalledTimes(1);
    expect(resolveChild.mock.calls[0]).toEqual([reportRoot, "Fruit", "items"]);
    const itemsPath = childPath(reportRoot, "Fruit", "items");
    const items = rt.level(itemsPath).displayedRows();
    expect(items.rows.map((r) => r.columns.name)).toEqual(["Apple", "Banana"]);
  });

  it("schemaAt returns a level schema for any well-formed path", () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: reportDataSource(),
    });
    expect(rt.schemaAt(reportRoot).name).toBe("cat");
    // Works for an unmaterialized child path — looked up by level name.
    const itemsPath = childPath(reportRoot, "Fruit", "items");
    expect(rt.schemaAt(itemsPath).name).toBe("items");
  });

  it("registeredLevels omits a child until its source is registered", () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: reportDataSource(),
    });
    const fruitRow = makeRowId(reportRoot, "Fruit");
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      reportRoot,
    ]);
    rt.root.childLevels!.toggle(fruitRow);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      reportRoot,
      childPath(reportRoot, "Fruit", "items"),
    ]);
    // Source survives collapse — materialization is "registered", not
    // "currently expanded".
    rt.root.childLevels!.toggle(fruitRow);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      reportRoot,
      childPath(reportRoot, "Fruit", "items"),
    ]);
  });

  it("registeredLevels includes root immediately and is stable until registry changes", () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: reportDataSource(),
    });
    const first = rt.registeredLevels();
    const second = rt.registeredLevels();

    expect(first.map((level) => level.path)).toEqual([reportRoot]);
    expect(second).toBe(first);

    rt.root.childLevels!.toggle(makeRowId(reportRoot, "Fruit"));
    const afterExpand = rt.registeredLevels();
    expect(afterExpand).not.toBe(first);
    expect(afterExpand.map((level) => level.path)).toEqual([
      reportRoot,
      childPath(reportRoot, "Fruit", "items"),
    ]);
    expect(rt.registeredLevels()).toBe(afterExpand);
  });

  it("materializedChildren returns child paths in schema declaration order", () => {
    const multiChildSchema: GridSchema = {
      rootLevel: "cat",
      levels: {
        cat: {
          name: "cat",
          rowHeaderColumn: "none",
          columns: [textColumn("name", "C")],
          options: {},
          childLevels: ["a", "b"],
        } as LevelSchema,
        a: {
          name: "a",
          rowHeaderColumn: "none",
          columns: [textColumn("v", "V")],
          options: {},
          childLevels: [],
        } as LevelSchema,
        b: {
          name: "b",
          rowHeaderColumn: "none",
          columns: [textColumn("v", "V")],
          options: {},
          childLevels: [],
        } as LevelSchema,
      },
    };
    const tree: TreeNode[] = [
      {
        rowKey: "X",
        levelName: "cat",
        columns: { name: "X" },
        children: { a: [], b: [] },
      },
    ];
    const ds = inMemoryGridDataSource({
      schema: multiChildSchema,
      tree,
      levels: {
        cat: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        a: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        b: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    });
    const rt = createGridRuntime({ schema: multiChildSchema, dataSource: ds });
    const root = rootPath("cat");
    const xRow = makeRowId(root, "X");
    rt.root.childLevels!.toggle(xRow);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      root,
      childPath(root, "X", "a"),
      childPath(root, "X", "b"),
    ]);
  });

  it("notifies subscribeLevels listeners when a child source is resolved", () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: reportDataSource(),
    });
    let ticks = 0;
    rt.subscribeLevels(() => {
      ticks += 1;
    });
    rt.root.childLevels!.toggle(makeRowId(reportRoot, "Fruit"));
    expect(ticks).toBe(1);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      reportRoot,
      childPath(reportRoot, "Fruit", "items"),
    ]);
    // Re-expanding does not re-resolve, so no extra tick.
    rt.root.childLevels!.toggle(makeRowId(reportRoot, "Fruit"));
    rt.root.childLevels!.toggle(makeRowId(reportRoot, "Fruit"));
    expect(ticks).toBe(1);
  });

  it("emits saved and failed as a writable source answers writes", async () => {
    const level = testLevel(
      { nodes: tableNodes() },
      {
        createNode: (node) =>
          node.rowKey === "bad"
            ? Promise.reject(new Error("validation failed"))
            : node,
      },
    );
    const saved = vi.fn();
    const failed = vi.fn();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      on: { saved, failed },
    });

    rt.root.writeCell({ rowId: makeRowId(rowsRoot, "a"), colId: "qty" }, 5);
    expect(saved).toHaveBeenCalledWith({
      path: rowsRoot,
      op: expect.objectContaining({ kind: "set", rowKey: "a", colId: "qty", value: 5 }),
      value: 5,
    });

    await rt.root
      .createRow({ rowKey: "bad", levelName: "rows", columns: { name: "Bad" } })
      .catch(() => {});
    expect(failed).toHaveBeenCalledWith({
      path: rowsRoot,
      op: expect.objectContaining({ kind: "insert" }),
      mark: "rejected",
      reason: "validation failed",
    });
    rt.dispose();
  });

  it("emits levelStatusChanged when a source's status transitions", async () => {
    const level = testLevel({ status: "initialLoading", nodes: [] });
    const handler = vi.fn();
    createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      on: { levelStatusChanged: handler },
    });
    level.publish({ nodes: [] });
    await flushMicrotasks();
    expect(handler).toHaveBeenCalledWith({ path: rowsRoot, status: "ready" });
  });

  it("keeps displayed rows stable across status-only source emissions", async () => {
    const nodes = tableNodes();
    const footerRows = [{ rowKey: "total" as RowKey, columns: { qty: 3 } }];
    const answer = deferred<FetchAnswer>();
    let fetches = 0;
    const dataSource = syncGridDataSource({
      rootPath: rowsRoot,
      level: () => ({
        fetch: () => {
          fetches += 1;
          return {
            request: {},
            answer: fetches === 1 ? { nodes, footerRows } : answer.promise,
          };
        },
      }),
      canHaveChildRows: () => true,
    });
    const rt = createGridRuntime({ schema: tableSchema, dataSource });
    const before = rt.root.displayedRows();

    // ready → refreshing → ready, with the same rows.
    const refetch = rt.root.data.query!.refetch!();
    expect(rt.root.data.state().status).toBe("refreshing");
    expect(rt.root.displayedRows()).toBe(before);
    answer.resolve({ nodes, footerRows });
    await refetch;

    expect(rt.root.data.state().status).toBe("ready");
    expect(rt.root.displayedRows()).toBe(before);
  });

  it("dispose tears down sources, controllers, and the data-source", () => {
    const sourceDispose = vi.fn();
    const dataSourceDispose = vi.fn();
    const writable = inMemoryLevelSource({
      initialNodes: tableNodes(),
      columns: tableSchema.levels.rows.columns,
      sortMode: "none",
      filterMode: "none",
      paginationMode: "none",
    });
    const original = writable.dispose;
    const source = {
      ...writable,
      dispose: () => {
        sourceDispose();
        original();
      },
    };
    const dataSource: GridDataSource = {
      rootSource: () => source,
      resolveChild() {
        throw new Error("not used");
      },
      canHaveChildRows: () => true,
      dispose: dataSourceDispose,
    };
    const rt = createGridRuntime({ schema: tableSchema, dataSource });
    const controller = runtimeInternalsFor(rt).controllerFor(rowsRoot);
    controller.startEdit(
      { rowId: makeRowId(rowsRoot, "a"), colId: "name" },
      "doubleClick",
    );
    expect(controller.getState().editing).not.toBeNull();
    rt.dispose();
    // The controller's teardown drops the edit it held.
    expect(controller.getState().editing).toBeNull();
    expect(sourceDispose).toHaveBeenCalledTimes(1);
    expect(dataSourceDispose).toHaveBeenCalledTimes(1);
  });

  it("controller commitEdit drives a write through the runtime", () => {
    const { dataSource, edits } = tableDataSourceWithEdits();
    const handler = vi.fn();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource,
      on: { saved: handler },
    });
    const internals = runtimeInternalsFor(rt);
    const c = internals.controllerFor(rowsRoot);
    const coord = { rowId: makeRowId(rowsRoot, "a"), colId: "qty" };
    internals.cursorManager.setCellRange(rowsRoot, coord, coord, "take");
    c.startEdit(coord, "doubleClick");
    c.commitEdit(42, "stay", "tabular");
    expect(edits).toHaveBeenCalledWith([
      { rowKey: "a", colId: "qty", value: 42 },
    ]);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        path: rowsRoot,
        op: expect.objectContaining({ kind: "set", rowKey: "a", colId: "qty", value: 42 }),
        value: 42,
      }),
    );
  });

  it("controller commitEdit fans out across a single-column multi-row selection", () => {
    const { dataSource, edits } = tableDataSourceWithEdits();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource,
    });
    const internals = runtimeInternalsFor(rt);
    const c = internals.controllerFor(rowsRoot);
    const aQty = { rowId: makeRowId(rowsRoot, "a"), colId: "qty" };
    const bQty = { rowId: makeRowId(rowsRoot, "b"), colId: "qty" };

    internals.cursorManager.setCellRange(rowsRoot, aQty, bQty, "take");
    c.startEdit(aQty, "doubleClick");
    c.commitEdit(42, "stay", "tabular");

    expect(rt.root.displayedRow(aQty.rowId)?.columns.qty).toBe(42);
    expect(rt.root.displayedRow(bQty.rowId)?.columns.qty).toBe(42);
    expect(rt.root.displayedRow(aQty.rowId)?.columns.name).toBe("Apple");
    // One write, of both cells.
    expect(edits).toHaveBeenCalledOnce();
    expect(edits).toHaveBeenCalledWith([
      { rowKey: "a", colId: "qty", value: 42 },
      { rowKey: "b", colId: "qty", value: 42 },
    ]);
  });

  it("controller commitEdit keeps multi-column selections to one cell", () => {
    const { dataSource, edits } = tableDataSourceWithEdits();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource,
    });
    const internals = runtimeInternalsFor(rt);
    const c = internals.controllerFor(rowsRoot);
    const aName = { rowId: makeRowId(rowsRoot, "a"), colId: "name" };
    const aQty = { rowId: makeRowId(rowsRoot, "a"), colId: "qty" };
    const bQty = { rowId: makeRowId(rowsRoot, "b"), colId: "qty" };

    internals.cursorManager.setCellRange(rowsRoot, aName, bQty, "take");
    c.startEdit(aQty, "doubleClick");
    c.commitEdit(42, "stay", "tabular");

    expect(rt.root.displayedRow(aQty.rowId)?.columns.qty).toBe(42);
    expect(rt.root.displayedRow(bQty.rowId)?.columns.qty).toBe(2);
    expect(edits).toHaveBeenCalledOnce();
    expect(edits).toHaveBeenCalledWith([
      { rowKey: "a", colId: "qty", value: 42 },
    ]);
  });

  it("controller commitEdit without selection keeps the single-cell write", () => {
    const { dataSource, edits } = tableDataSourceWithEdits();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource,
    });
    const c = runtimeInternalsFor(rt).controllerFor(rowsRoot);
    const coord = { rowId: makeRowId(rowsRoot, "a"), colId: "qty" };

    c.startEdit(coord, "doubleClick");
    c.commitEdit(42, "stay", "tabular");

    expect(rt.root.displayedRow(coord.rowId)?.columns.qty).toBe(42);
    expect(rt.root.displayedRow(makeRowId(rowsRoot, "b"))?.columns.qty).toBe(2);
    expect(edits).toHaveBeenCalledOnce();
    expect(edits).toHaveBeenCalledWith([
      { rowKey: "a", colId: "qty", value: 42 },
    ]);
  });

  it("controller commitEdit fans out to draft cells, saving only the data cells", () => {
    const handler = vi.fn();
    const phantomRowKey = "draft1";
    const phantomRowId = makeLevelRowId(rowsRoot, "phantom", phantomRowKey);
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      phantomRows: {},
      on: { saved: handler },
    });
    rt.root.drafts.add(phantomRowKey, { id: "c", name: "", qty: null });
    const internals = runtimeInternalsFor(rt);
    const c = internals.controllerFor(rowsRoot);
    const bQty = { rowId: makeRowId(rowsRoot, "b"), colId: "qty" };
    const phantomQty = { rowId: phantomRowId, colId: "qty" };

    internals.cursorManager.setCellRange(rowsRoot, bQty, phantomQty, "take");
    c.startEdit(bQty, "doubleClick");
    c.commitEdit(42, "stay", "tabular");

    expect(rt.root.displayedRow(makeRowId(rowsRoot, "a"))?.columns.qty).toBe(1);
    expect(rt.root.displayedRow(bQty.rowId)?.columns.qty).toBe(42);
    expect(rt.root.displayedRow(phantomRowId)?.columns.qty).toBe(42);
    // The data cell's set is saved; the draft's value waits for its save.
    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith({
      path: rowsRoot,
      op: expect.objectContaining({ kind: "set", rowKey: "b", colId: "qty", value: 42 }),
      value: 42,
    });
  });

  describe("clearing cells with Delete and Backspace", () => {
    // Name disables clearing, so the keys leave it as is; Qty clears.
    const clearSchema: GridSchema = {
      ...tableSchema,
      levels: {
        rows: {
          ...tableSchema.levels.rows,
          columns: [{ ...cols[0], disableBackspaceCellClear: true }, cols[1]],
        },
      },
    };
    const key = (name: string) =>
      ({
        key: name,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
      }) as KeyboardEvent;

    function readonlyClearSource(): LevelDataSource {
      const writable = inMemoryLevelSource({
        initialNodes: tableNodes(),
        columns: clearSchema.levels.rows.columns,
        sortMode: "none",
        filterMode: "none",
        paginationMode: "none",
      });
      return {
        state: writable.state,
        subscribe: writable.subscribe,
        query: writable.query,
        dispose: writable.dispose,
      };
    }

    // `handler` records the writes made: the source's `edit` inputs.
    function clearRuntime(options: { readonly writable?: boolean } = {}) {
      const tracked = tableDataSourceWithEdits(clearSchema);
      const handler = tracked.edits;
      const dataSource =
        options.writable === false
          ? dataSourceWithRoot(readonlyClearSource())
          : tracked.dataSource;
      const rt = createGridRuntime({
        schema: clearSchema,
        dataSource,
      });
      const internals = runtimeInternalsFor(rt);
      return {
        rt,
        handler,
        cursorManager: internals.cursorManager,
        controller: internals.controllerFor(rowsRoot),
      };
    }

    const aName = { rowId: makeRowId(rowsRoot, "a"), colId: "name" };
    const aQty = { rowId: makeRowId(rowsRoot, "a"), colId: "qty" };
    const bQty = { rowId: makeRowId(rowsRoot, "b"), colId: "qty" };

    it("clears a selection within the column in one mutation", () => {
      const { rt, handler, cursorManager, controller } = clearRuntime();
      cursorManager.setCellRange(rowsRoot, aQty, bQty, "take");

      expect(controller.handleKey(key("Delete"), "tabular")).toBe(true);

      expect(rt.root.displayedRow(aQty.rowId)?.columns.qty).toBe(null);
      expect(rt.root.displayedRow(bQty.rowId)?.columns.qty).toBe(null);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith([
        { rowKey: "a", colId: "qty", value: null },
        { rowKey: "b", colId: "qty", value: null },
      ]);
    });

    it("clears the focused cell when no range is selected", () => {
      const { rt, cursorManager, controller } = clearRuntime();
      cursorManager.moveCellCursorTo({ path: rowsRoot, ...aQty }, "take");

      expect(controller.handleKey(key("Backspace"), "tabular")).toBe(true);

      expect(rt.root.displayedRow(aQty.rowId)?.columns.qty).toBe(null);
      expect(rt.root.displayedRow(bQty.rowId)?.columns.qty).toBe(2);
    });

    it("leaves a column that disables clearing unchanged", () => {
      const { rt, handler, cursorManager, controller } = clearRuntime();
      cursorManager.moveCellCursorTo({ path: rowsRoot, ...aName }, "take");

      expect(controller.handleKey(key("Delete"), "tabular")).toBe(false);
      expect(rt.root.displayedRow(aName.rowId)?.columns.name).toBe("Apple");
      expect(handler).not.toHaveBeenCalled();
    });

    it("does not clear cells of a readonly source", () => {
      const { rt, handler, cursorManager, controller } = clearRuntime({
        writable: false,
      });
      cursorManager.moveCellCursorTo({ path: rowsRoot, ...aQty }, "take");

      expect(controller.handleKey(key("Delete"), "tabular")).toBe(false);
      expect(rt.root.displayedRow(aQty.rowId)?.columns.qty).toBe(1);
      expect(handler).not.toHaveBeenCalled();
    });
  });

  it("subscribeDisplayedRowSequence wakes on create and remove", async () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
    });
    const listener = vi.fn();
    const before = rt.root.displayedRowSequence();
    rt.root.subscribeDisplayedRowSequence(listener);

    await rt.root.createRow({
      rowKey: "c",
      levelName: "rows",
      columns: { id: "c", name: "Cherry", qty: 3 },
    });

    // The host's row is a draft the host adds, then saved: the sequence
    // wakes as the draft shows and as it becomes the data row.
    expect(listener).toHaveBeenCalled();
    const afterInsertCalls = listener.mock.calls.length;
    const afterInsert = rt.root.displayedRowSequence();
    expect(afterInsert).not.toBe(before);
    expect(afterInsert.rows.map((row) => row.id)).toEqual([
      makeRowId(rowsRoot, "a"),
      makeRowId(rowsRoot, "b"),
      makeRowId(rowsRoot, "c"),
    ]);

    await rt.root.removeRow("c");

    expect(listener).toHaveBeenCalledTimes(afterInsertCalls + 1);
    expect(rt.root.displayedRowSequence()).not.toBe(afterInsert);
  });

  it("subscribeDisplayedRows wakes on both content and structure changes", async () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
    });
    const listener = vi.fn();
    const before = rt.root.displayedRows();
    rt.root.subscribeDisplayedRows(listener);

    rt.root.writeCell({ rowId: makeRowId(rowsRoot, "a"), colId: "qty" }, 99);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(rt.root.displayedRows()).not.toBe(before);

    await rt.root.createRow({
      rowKey: "c",
      levelName: "rows",
      columns: { id: "c", name: "Cherry", qty: 3 },
    });

    // The host's draft shows, then becomes the saved row.
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("subscribeDisplayedRow wakes on a single-cell edit without waking the row sequence", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
    });
    const sequence = vi.fn();
    const row = vi.fn();
    const before = rt.root.displayedRowSequence();
    rt.root.subscribeDisplayedRowSequence(sequence);
    rt.root.subscribeDisplayedRow(makeRowId(rowsRoot, "a"), row);

    rt.root.writeCell({ rowId: makeRowId(rowsRoot, "a"), colId: "qty" }, 99);

    expect(sequence).not.toHaveBeenCalled();
    expect(rt.root.displayedRowSequence()).toBe(before);
    expect(row).toHaveBeenCalledTimes(1);
    expect(rt.root.displayedRow(makeRowId(rowsRoot, "a"))?.columns.qty).toBe(
      99,
    );
  });

  it("phantom changes notify row sequence and phantom row subscribers precisely", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      phantomRows: {},
    });
    const sequence = vi.fn();
    const before = rt.root.displayedRowSequence();
    rt.root.subscribeDisplayedRowSequence(sequence);

    rt.root.drafts.add("draft1", { name: "X" });

    const phantomId = makeLevelRowId(rowsRoot, "phantom", "draft1");
    const afterAdd = rt.root.displayedRowSequence();
    expect(sequence).toHaveBeenCalledTimes(1);
    expect(afterAdd).not.toBe(before);
    expect(rt.root.displayedRow(phantomId)?.kind).toBe("phantom");

    const phantomRow = vi.fn();
    rt.root.subscribeDisplayedRow(phantomId, phantomRow);
    expect(rt.root.drafts.setCell("draft1", "name", "Y")).toBe(true);

    expect(sequence).toHaveBeenCalledTimes(1);
    expect(rt.root.displayedRowSequence()).toBe(afterAdd);
    expect(phantomRow).toHaveBeenCalledTimes(1);

    rt.root.drafts.remove("draft1");
    expect(sequence).toHaveBeenCalledTimes(2);
    expect(rt.root.displayedRowSequence()).not.toBe(afterAdd);
    expect(phantomRow).toHaveBeenCalledTimes(2);
  });

  it("source emission for one path does not wake row-sequence subscribers for another path", async () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: reportDataSource(),
    });
    rt.root.childLevels!.toggle(makeRowId(reportRoot, "Fruit"));
    const itemsPath = childPath(reportRoot, "Fruit", "items") as GridPath;
    const rootList = vi.fn();
    const childList = vi.fn();
    rt.root.subscribeDisplayedRowSequence(rootList);
    rt.level(itemsPath).subscribeDisplayedRowSequence(childList);

    await rt.level(itemsPath).createRow({
      rowKey: "Cherry",
      levelName: "items",
      columns: { name: "Cherry" },
    });

    expect(rootList).not.toHaveBeenCalled();
    expect(childList).toHaveBeenCalledTimes(1);
  });

  it("drafts exposed through the root level reach the displayed rows", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      phantomRows: {},
    });
    rt.root.drafts.add("draft1", { name: "X" });
    const displayed = rt.root.displayedRows();
    expect(displayed.rows.some((r) => r.kind === "phantom")).toBe(true);
    rt.root.drafts.remove("draft1");
    const after = rt.root.displayedRows();
    expect(after.rows.every((r) => r.kind !== "phantom")).toBe(true);
  });

  it("base grid does not auto-create blank phantoms without lifecycle config", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: inMemoryGridDataSource({
        schema: tableSchema,
        tree: [],
        levels: {
          rows: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
    });

    expect(rt.root.drafts.get()).toHaveLength(0);
    expect(rt.root.displayedRows().rows).toEqual([]);
  });

  it("empty ready writable phantom-enabled levels get one editable phantom row", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: inMemoryGridDataSource({
        schema: tableSchema,
        tree: [],
        levels: {
          rows: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
      phantomRows: {},
    });
    const phantoms = rt.root.drafts.get();
    expect(phantoms).toHaveLength(1);
    expect(phantoms[0].state).toEqual({ kind: "editing" });
    expect(rt.root.displayedRows().rows.map((row) => row.kind)).toEqual([
      "phantom",
    ]);
  });

  it("editing a phantom row makes a draft, sending and emitting nothing", () => {
    const level = testLevel({ nodes: [] });
    const saved = vi.fn();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
      on: { saved },
    });

    const phantomRow = rt.root.drafts.get()[0];
    rt.root.writeCell(
      {
        rowId: makeLevelRowId(rowsRoot, "phantom", phantomRow.rowKey),
        colId: "name",
      },
      "New row",
    );

    expect(level.commit).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    expect(rt.root.drafts.get()[0].columns.name).toBe("New row");
  });

  it("ArrowDown at the last row creates or reuses one blank phantom", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      phantomRows: {},
    });
    const internals = runtimeInternalsFor(rt);
    const lastDataCursor = {
      path: rowsRoot,
      rowId: makeRowId(rowsRoot, "b"),
      colId: "qty",
    };
    internals.cursorManager.moveCellCursorTo(lastDataCursor, "take");

    internals.coordinator.navigateCell(
      rowsRoot,
      {
        type: "moveRow",
        direction: "down",
        colPolicy: "preserve",
        extend: false,
      },
      "tabular",
    );
    const firstTarget = internals.cursorManager.currentCellCursor();
    expect(firstTarget).not.toBeNull();
    expect(rt.root.displayedRow(firstTarget!.rowId)?.kind).toBe("phantom");
    expect(rt.root.drafts.get()).toHaveLength(1);

    internals.coordinator.navigateCell(
      rowsRoot,
      {
        type: "moveRow",
        direction: "down",
        colPolicy: "preserve",
        extend: false,
      },
      "tabular",
    );
    expect(rt.root.drafts.get()).toHaveLength(1);
    expect(internals.cursorManager.currentCellCursor()).toEqual(firstTarget);
  });

  it("ArrowDown at a non-final page boundary does not create a phantom", () => {
    const level = testLevel(
      {
        nodes: tableNodes(),
      },
      { canAppendRow: () => false },
    );
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
    });
    const internals = runtimeInternalsFor(rt);
    const lastPageRowCursor = {
      path: rowsRoot,
      rowId: makeRowId(rowsRoot, "b"),
      colId: "qty",
    };
    internals.cursorManager.moveCellCursorTo(lastPageRowCursor, "take");

    internals.coordinator.navigateCell(
      rowsRoot,
      {
        type: "moveRow",
        direction: "down",
        colPolicy: "preserve",
        extend: false,
      },
      "tabular",
    );

    expect(rt.root.drafts.get()).toHaveLength(0);
    expect(internals.cursorManager.currentCellCursor()).toEqual(
      lastPageRowCursor,
    );
  });

  it("ArrowDown before a footer requests a loaded-row boundary instead of creating a phantom", () => {
    const level = testLevel(
      {
        nodes: [
          {
            rowKey: "b",
            levelName: "rows",
            columns: { id: "b", name: "Banana", qty: 2 },
          },
        ],
        footerRows: [{ rowKey: "total", columns: { qty: 2 } }],
      },
      { canAppendRow: () => false },
    );
    let rt: ReturnType<typeof createGridRuntime>;
    const onLoadedRowsBoundary = vi.fn(
      (): Promise<SourceLoadResult> =>
        Promise.resolve({ kind: "unchanged", state: rt.root.data.state() }),
    );
    rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
      onLoadedRowsBoundary,
    });
    const internals = runtimeInternalsFor(rt);
    const lastDataCursor = {
      path: rowsRoot,
      rowId: makeRowId(rowsRoot, "b"),
      colId: "qty",
    };
    internals.cursorManager.moveCellCursorTo(lastDataCursor, "take");

    internals.coordinator.navigateCell(
      rowsRoot,
      {
        type: "moveRow",
        direction: "down",
        colPolicy: "preserve",
        extend: false,
      },
      "tabular",
    );

    expect(rt.root.drafts.get()).toHaveLength(0);
    expect(onLoadedRowsBoundary).toHaveBeenCalledWith({
      kind: "cell",
      loadPath: rowsRoot,
      direction: "after",
      origin: lastDataCursor,
      colPolicy: "preserve",
      extend: false,
    });
    expect(internals.cursorManager.currentCellCursor()).toEqual(lastDataCursor);
  });

  it("requestLoadedRowsBoundary returns false while the source snapshot is loading", () => {
    const mutable = testLevel({
      status: "initialLoading",
      nodes: tableNodes(),
    });
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(mutable),
    });

    const accepted = runtimeInternalsFor(rt).requestLoadedRowsBoundary({
      kind: "cell",
      loadPath: rowsRoot,
      direction: "after",
      origin: {
        path: rowsRoot,
        rowId: makeRowId(rowsRoot, "b"),
        colId: "name",
      },
      colPolicy: "preserve",
      extend: false,
    });

    expect(accepted).toBe(false);
  });

  it("does not record pending loaded-row boundary navigation while loading", async () => {
    const mutable = testLevel({
      status: "initialLoading",
      nodes: tableNodes(),
    });
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(mutable),
    });

    expect(
      runtimeInternalsFor(rt).requestLoadedRowsBoundary({
        kind: "cell",
        loadPath: rowsRoot,
        direction: "after",
        origin: {
          path: rowsRoot,
          rowId: makeRowId(rowsRoot, "b"),
          colId: "name",
        },
        colPolicy: "preserve",
        extend: false,
      }),
    ).toBe(false);

    mutable.publish({
      nodes: [
        {
          rowKey: "c",
          levelName: "rows",
          columns: { id: "c", name: "Cherry", qty: 3 },
        },
      ],
    });
    await flushMicrotasks();
    expect(rt.root.data.state().status).toBe("ready");

    expect(
      runtimeInternalsFor(rt).cursorManager.currentCellCursor(),
    ).toBeNull();
  });

  it("returns false when the host loaded-row boundary hook declines", () => {
    const mutable = testLevel({
      nodes: [
        {
          rowKey: "b",
          levelName: "rows",
          columns: { id: "b", name: "Banana", qty: 2 },
        },
      ],
    });
    const onLoadedRowsBoundary = vi.fn(() => false as const);
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(mutable),
      onLoadedRowsBoundary,
    });

    const accepted = runtimeInternalsFor(rt).requestLoadedRowsBoundary({
      kind: "cell",
      loadPath: rowsRoot,
      direction: "before",
      origin: { path: rowsRoot, rowId: makeRowId(rowsRoot, "b"), colId: "qty" },
      colPolicy: "preserve",
      extend: false,
    });

    expect(accepted).toBe(false);
    expect(onLoadedRowsBoundary).toHaveBeenCalledOnce();
  });

  it("ready loaded-row boundary navigation records and resolves focus after host load", async () => {
    const mutable = testLevel({
      nodes: [
        {
          rowKey: "b",
          levelName: "rows",
          columns: { id: "b", name: "Banana", qty: 2 },
        },
      ],
    });
    let rt: ReturnType<typeof createGridRuntime>;
    const onLoadedRowsBoundary = vi.fn(async () => {
      mutable.publish({
        nodes: [
          {
            rowKey: "c",
            levelName: "rows",
            columns: { id: "c", name: "Cherry", qty: 3 },
          },
        ],
      });
      const state = rt.root.data.state();
      if (state.status !== "ready") throw new Error("expected ready");
      return { kind: "ready" as const, state };
    });
    rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(mutable),
      onLoadedRowsBoundary,
    });

    expect(
      runtimeInternalsFor(rt).requestLoadedRowsBoundary({
        kind: "cell",
        loadPath: rowsRoot,
        direction: "after",
        origin: {
          path: rowsRoot,
          rowId: makeRowId(rowsRoot, "b"),
          colId: "qty",
        },
        colPolicy: "preserve",
        extend: false,
      }),
    ).toBe(true);
    await flushMicrotasks();

    expect(runtimeInternalsFor(rt).cursorManager.currentCellCursor()).toEqual({
      path: rowsRoot,
      rowId: makeRowId(rowsRoot, "c"),
      colId: "qty",
    });
  });

  it("ArrowDown at the final datasource row of a paginated source creates a phantom", () => {
    const level = testLevel({
      nodes: [
        {
          rowKey: "c",
          levelName: "rows",
          columns: { id: "c", name: "Cherry", qty: 3 },
        },
      ],
    });
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
    });
    const internals = runtimeInternalsFor(rt);
    internals.cursorManager.moveCellCursorTo({
      path: rowsRoot,
      rowId: makeRowId(rowsRoot, "c"),
      colId: "qty",
    }, "take");

    internals.coordinator.navigateCell(
      rowsRoot,
      {
        type: "moveRow",
        direction: "down",
        colPolicy: "preserve",
        extend: false,
      },
      "tabular",
    );

    expect(rt.root.drafts.get()).toHaveLength(1);
    const target = internals.cursorManager.currentCellCursor();
    expect(target).not.toBeNull();
    expect(rt.root.displayedRow(target!.rowId)?.kind).toBe("phantom");
  });

  it("does not eagerly create an empty-path phantom for an empty non-final page", () => {
    const level = testLevel({ nodes: [] }, { canAppendRow: () => false });
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
    });

    expect(rt.root.drafts.get()).toHaveLength(0);
    expect(rt.root.displayedRows().rows).toHaveLength(0);
  });

  it("creates an empty-path phantom on the first page when total count is unknown", () => {
    const level = testLevel({
      nodes: [],
    });

    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
    });

    expect(rt.root.drafts.get()).toHaveLength(1);
    expect(rt.root.displayedRows().rows.map((row) => row.kind)).toEqual([
      "phantom",
    ]);
  });

  it("removes a blank append phantom when the source leaves the append boundary", () => {
    const source = testLevel({
      nodes: [
        {
          rowKey: "c",
          levelName: "rows",
          columns: { id: "c", name: "Cherry", qty: 3 },
        },
      ],
    });
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(source),
      phantomRows: {},
    });
    const internals = runtimeInternalsFor(rt);
    internals.cursorManager.moveCellCursorTo({
      path: rowsRoot,
      rowId: makeRowId(rowsRoot, "c"),
      colId: "qty",
    }, "take");
    internals.coordinator.navigateCell(
      rowsRoot,
      {
        type: "moveRow",
        direction: "down",
        colPolicy: "preserve",
        extend: false,
      },
      "tabular",
    );
    expect(rt.root.drafts.get()).toHaveLength(1);

    source.setCanAppendRow(() => false);
    source.publish({
      nodes: tableNodes(),
    });

    expect(rt.root.drafts.get()).toHaveLength(0);
    expect(
      rt.root.displayedRows().rows.some((row) => row.kind === "phantom"),
    ).toBe(false);
  });

  it("leaving a nonblank phantom row creates one authoritative row", async () => {
    const saved = vi.fn();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: inMemoryGridDataSource({
        schema: tableSchema,
        tree: [],
        levels: {
          rows: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
      phantomRows: {},
      on: { saved },
    });
    const internals = runtimeInternalsFor(rt);
    const phantomRow = rt.root.drafts.get()[0];
    const rowId = makeLevelRowId(rowsRoot, "phantom", phantomRow.rowKey);
    internals.cursorManager.moveCellCursorTo({
      path: rowsRoot,
      rowId,
      colId: "name",
    }, "take");
    expect(rt.root.writeCell({ rowId, colId: "id" }, "c")).toBe(true);
    rt.root.writeCell({ rowId, colId: "name" }, "Cherry");

    internals.cursorManager.clearCellCursor();
    await flushMicrotasks();

    // The draft became the data row. What remains is the runtime's blank
    // entry row, which a value typed into the first one put below it.
    expect(
      rt.root.drafts.get().map((draft) => [draft.columns, draft.state]),
    ).toEqual([[{}, { kind: "editing" }]]);
    expect(
      rt.root.data.state().snapshot.nodes.map((node) => node.columns.id),
    ).toEqual(["c"]);
    // One write, the draft's insert, saved under its own key.
    expect(saved).toHaveBeenCalledTimes(1);
    expect(saved).toHaveBeenCalledWith({
      path: rowsRoot,
      op: expect.objectContaining({ kind: "insert" }),
      node: {
        rowKey: phantomRow.rowKey,
        levelName: "rows",
        columns: { id: "c", name: "Cherry" },
      },
      draftKey: phantomRow.rowKey,
    });
  });

  it("leaving a nonblank child-level phantom row creates one child row", async () => {
    const booksRoot = rootPath("books");
    const quotesPath = childPath(booksRoot, "book-1", "quotes");
    const books = testLevel({
      nodes: [
        {
          rowKey: "book-1",
          levelName: "books",
          columns: { id: "book-1", title: "Dune" },
        },
      ],
    });
    const quotes = testLevel(
      {
        nodes: [
          {
            rowKey: "quote-1",
            levelName: "quotes",
            columns: { id: "quote-1", text: "Fear is the mind-killer." },
          },
          {
            rowKey: "quote-2",
            levelName: "quotes",
            columns: { id: "quote-2", text: "The sleeper must awaken." },
          },
        ],
      },
      {
        // The server keys the new quote.
        createNode: (node) => ({
          rowKey: "quote-3",
          levelName: "quotes",
          columns: { id: "quote-3", ...node.columns },
        }),
      },
    );
    const createQuoteNode = quotes.createNode;
    const saved = vi.fn();
    const rt = createGridRuntime({
      schema: booksSchema,
      dataSource: testDataSource(booksRoot, (path) => {
        if (path === booksRoot) return books;
        expect(path).toBe(quotesPath);
        return quotes;
      }),
      phantomRows: {},
      on: { saved },
    });
    rt.root.childLevels!.toggle(makeRowId(booksRoot, "book-1"));
    const internals = runtimeInternalsFor(rt);
    const quotesLevel = rt.level(quotesPath);

    internals.cursorManager.moveCellCursorTo({
      path: quotesPath,
      rowId: makeRowId(quotesPath, "quote-2"),
      colId: "text",
    }, "take");
    internals.coordinator.navigateCell(
      quotesPath,
      {
        type: "moveRow",
        direction: "down",
        colPolicy: "preserve",
        extend: false,
      },
      "tabular",
    );

    expect(rt.root.drafts.get()).toHaveLength(0);
    const quotePhantoms = quotesLevel.drafts.get();
    expect(quotePhantoms).toHaveLength(1);
    const phantomRow = quotePhantoms[0];
    const phantomRowId = makeLevelRowId(
      quotesPath,
      "phantom",
      phantomRow.rowKey,
    );
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path: quotesPath,
      rowId: phantomRowId,
      colId: "text",
    });
    expect(quotesLevel.displayedRow(phantomRowId)?.kind).toBe("phantom");

    quotesLevel.writeCell(
      { rowId: phantomRowId, colId: "text" },
      "The mystery of life isn't a problem to solve.",
    );
    expect(createQuoteNode).not.toHaveBeenCalled();

    internals.cursorManager.clearCellCursor();
    await flushMicrotasks();

    expect(createQuoteNode).toHaveBeenCalledTimes(1);
    expect(createQuoteNode).toHaveBeenCalledWith(
      {
        rowKey: phantomRow.rowKey,
        levelName: "quotes",
        columns: { text: "The mystery of life isn't a problem to solve." },
      },
      undefined,
    );
    expect(quotesLevel.drafts.get()).toHaveLength(0);
    expect(saved).toHaveBeenCalledWith({
      path: quotesPath,
      op: expect.objectContaining({ kind: "insert" }),
      node: {
        rowKey: "quote-3",
        levelName: "quotes",
        columns: {
          id: "quote-3",
          text: "The mystery of life isn't a problem to solve.",
        },
      },
      draftKey: phantomRow.rowKey,
    });
    expect(
      quotesLevel.displayedRows().rows.map((row) => row.id),
    ).toContain(makeRowId(quotesPath, "quote-3"));
  });

  it("double commitPhantomRow reuses the pending create", async () => {
    const created = deferred<TreeNode>();
    const level = testLevel({ nodes: [] }, { createNode: () => created.promise });
    const createNode = level.createNode;
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
    });
    rt.root.drafts.add("draft1", { id: "c", name: "Cherry" });

    const first = rt.root.drafts.commit("draft1");
    const second = rt.root.drafts.commit("draft1");

    // The second call waits on the insert already out.
    expect(createNode).toHaveBeenCalledTimes(1);

    const serverNode: TreeNode = {
      rowKey: "c",
      levelName: "rows",
      columns: { id: "c", name: "Cherry" },
    };
    created.resolve(serverNode);
    await expect(first).resolves.toEqual({ node: serverNode });
    await expect(second).resolves.toEqual({ node: serverNode });
    expect(createNode).toHaveBeenCalledTimes(1);
  });

  it("cursor leave plus direct commit does not create a phantom twice", async () => {
    const created = deferred<TreeNode>();
    const level = testLevel({ nodes: [] }, { createNode: () => created.promise });
    const createNode = level.createNode;
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
    });
    const internals = runtimeInternalsFor(rt);
    const phantomRow = rt.root.drafts.get()[0];
    const rowId = makeLevelRowId(rowsRoot, "phantom", phantomRow.rowKey);
    internals.cursorManager.moveCellCursorTo({
      path: rowsRoot,
      rowId,
      colId: "name",
    }, "take");
    rt.root.writeCell({ rowId, colId: "id" }, "c");

    internals.cursorManager.clearCellCursor();
    const direct = rt.root.drafts.commit(phantomRow.rowKey);

    expect(createNode).toHaveBeenCalledTimes(1);
    created.resolve({ rowKey: "c", levelName: "rows", columns: { id: "c" } });
    await expect(direct).resolves.toEqual({
      node: { rowKey: "c", levelName: "rows", columns: { id: "c" } },
    });
    expect(createNode).toHaveBeenCalledTimes(1);
  });

  // A saving draft takes edits: they are sets queued behind its insert,
  // which goes out with the values the draft had when it was saved.
  it("committing a phantom snapshots columns and queues edits made while saving behind the insert", async () => {
    const created = deferred<TreeNode>();
    const level = testLevel({ nodes: [] }, { createNode: () => created.promise });
    const createNode = level.createNode;
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
    });
    rt.root.drafts.add("draft1", { id: "c", name: "Cherry" });
    const rowId = makeLevelRowId(rowsRoot, "phantom", "draft1");

    const promise = rt.root.drafts.commit("draft1");

    expect(rt.root.writeCell({ rowId, colId: "name" }, "Changed")).toBe(true);
    expect(
      rt.root.drafts.get().find((draft) => draft.rowKey === "draft1")?.columns
        .name,
    ).toBe("Changed");
    expect(createNode).toHaveBeenCalledWith(
      {
        rowKey: "draft1",
        levelName: "rows",
        columns: { id: "c", name: "Cherry" },
      },
      undefined,
    );

    expect(
      rt.root.drafts.setCell("draft1", "name", "Direct channel edit"),
    ).toBe(true);
    expect(
      rt.root.drafts.get().find((draft) => draft.rowKey === "draft1")?.columns
        .name,
    ).toBe("Direct channel edit");
    // Only the insert is out; the edits wait behind it.
    expect(level.commit).toHaveBeenCalledTimes(1);

    created.resolve({
      rowKey: "c",
      levelName: "rows",
      columns: { id: "c", name: "Cherry" },
    });
    await promise;
    await flushMicrotasks();
    expect(createNode.mock.calls[0][0].columns.name).toBe("Cherry");
    // The queued edit goes out as a set on the saved row.
    const sets = level.commit.mock.calls
      .slice(1)
      .flatMap(([ops]) => ops)
      .filter((op) => op.kind === "set");
    expect(sets.at(-1)).toMatchObject({
      kind: "set",
      rowKey: "c",
      colId: "name",
      value: "Direct channel edit",
    });
    expect(rt.root.displayedRow(makeRowId(rowsRoot, "c"))?.columns.name).toBe(
      "Direct channel edit",
    );
  });

  it("failed phantom row creates keep the phantom with failure state", async () => {
    const failed = vi.fn();
    const level = testLevel(
      { nodes: [] },
      {
        createNode: () => {
          throw new Error("validation failed");
        },
      },
    );
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: rootTestDataSource(level),
      phantomRows: {},
      on: { failed },
    });
    const internals = runtimeInternalsFor(rt);
    const phantomRow = rt.root.drafts.get()[0];
    const rowId = makeLevelRowId(rowsRoot, "phantom", phantomRow.rowKey);
    internals.cursorManager.moveCellCursorTo({
      path: rowsRoot,
      rowId,
      colId: "name",
    }, "take");
    rt.root.writeCell({ rowId, colId: "name" }, "Cherry");

    internals.cursorManager.clearCellCursor();
    await flushMicrotasks();

    const draft = () =>
      rt.root.drafts.get().find((row) => row.rowKey === phantomRow.rowKey)!;
    // The refused draft stays, above the blank entry row.
    expect(rt.root.drafts.get().map((row) => row.rowKey)[0]).toBe(
      phantomRow.rowKey,
    );
    expect(draft().state).toEqual({
      kind: "failed",
      reason: "validation failed",
    });
    expect(failed).toHaveBeenCalledWith({
      path: rowsRoot,
      op: expect.objectContaining({
        kind: "insert",
        node: expect.objectContaining({ rowKey: phantomRow.rowKey }),
      }),
      mark: "rejected",
      reason: "validation failed",
    });

    // Editing the refused draft keeps the refusal beside it until it is
    // saved again; saving again sends the values on screen.
    rt.root.writeCell({ rowId, colId: "name" }, "Cherry retry");
    expect(draft().state).toEqual({
      kind: "failed",
      reason: "validation failed",
    });
    expect(draft().columns.name).toBe("Cherry retry");
    await rt.root.drafts.commit(phantomRow.rowKey).catch(() => {});
    expect(level.createNode).toHaveBeenCalledTimes(2);
    expect(level.createNode.mock.calls[1][0].columns.name).toBe("Cherry retry");
  });

  it("a cell write on a different path does not invalidate sibling pipelines", () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: reportDataSource(),
    });
    rt.root.childLevels!.toggle(makeRowId(reportRoot, "Fruit"));
    const itemsPath = childPath(reportRoot, "Fruit", "items") as GridPath;
    const beforeChild = rt.level(itemsPath).displayedRows();
    rt.root.writeCell(
      { rowId: makeRowId(reportRoot, "Fruit"), colId: "name" },
      "Fruit!",
    );
    expect(rt.level(itemsPath).displayedRows()).toBe(beforeChild);
  });

  it("createRow and removeRow are runtime verbs and emit saved", async () => {
    const saved = vi.fn();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      on: { saved },
    });
    const node: TreeNode = {
      rowKey: "c",
      levelName: "rows",
      columns: { id: "c", name: "Cherry", qty: 3 },
    };
    await expect(rt.root.createRow(node)).resolves.toEqual({ node });
    expect(
      rt.root.data.state().snapshot.nodes.map((n) => n.columns.id),
    ).toEqual(["a", "b", "c"]);
    expect(saved).toHaveBeenLastCalledWith({
      path: rowsRoot,
      op: { kind: "insert", node },
      node,
      draftKey: "c",
    });

    await rt.root.removeRow("b");
    expect(
      rt.root.data.state().snapshot.nodes.map((n) => n.columns.id),
    ).toEqual(["a", "c"]);
    expect(saved).toHaveBeenLastCalledWith({
      path: rowsRoot,
      op: { kind: "remove", rowKey: "b" },
    });
  });

  it("plans and applies cursor continuation before a row removal", async () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const b = makeRowId(rowsRoot, "b");
    const c = makeRowId(rowsRoot, "c");
    await rt.root.createRow({
      rowKey: "c",
      levelName: "rows",
      columns: { id: "c", name: "Cherry", qty: 3 },
    });
    const internals = runtimeInternalsFor(rt);
    internals.cursorManager.moveCellCursorTo({
      path: rowsRoot,
      rowId: b,
      colId: "qty",
    }, "take");
    internals.controllerFor(rowsRoot).flushEffects();

    const continuation = internals.planCursorContinuationForRowRemoval([
      { path: rowsRoot, rowId: b },
    ]);
    expect(continuation).toEqual({
      kind: "cell",
      target: { path: rowsRoot, rowId: c, colId: "qty" },
    });

    internals.applyCursorContinuation(continuation);

    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path: rowsRoot,
      rowId: c,
      colId: "qty",
    });
    expect(
      internals
        .controllerFor(rowsRoot)
        .effects.getState()
        .map((effect) => effect.type),
    ).toEqual(["focusContainer", "scrollFocusIntoView"]);

    await rt.root.removeRow("b");
    expect(internals.cursorManager.currentCellCursor()?.rowId).toBe(c);
  });

  it("records the latest selection gesture lead and clears it with selection", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const a = makeRowId(rowsRoot, "a");
    const b = makeRowId(rowsRoot, "b");

    const internals = runtimeInternalsFor(rt);
    rt.root.selectRow(a);
    expect(internals.coordinator.getState().rowSelectionLead).toEqual({
      path: rowsRoot,
      rowId: a,
    });

    rt.root.extendRowSelectionTo(b);
    expect(internals.coordinator.getState().rowSelectionLead).toEqual({
      path: rowsRoot,
      rowId: b,
    });

    rt.root.clearRowSelection();
    expect(internals.coordinator.getState().rowSelectionLead).toBe(null);
  });

  describe("Shift gestures on row selection", () => {
    // Rows r1..r15 in key order. `qty` is the sort key; by default it follows
    // the key order.
    function fifteenRows(
      qtyOf: (n: number) => number = (n) => n,
      interaction: GridInteractionConfig = ROW_MULTISELECT_LIST,
    ) {
      const rt = createGridRuntime({
        schema: tableSchema,
        dataSource: inMemoryGridDataSource({
          schema: tableSchema,
          tree: Array.from({ length: 15 }, (_, i) => ({
            rowKey: `r${i + 1}`,
            levelName: "rows",
            columns: { id: `r${i + 1}`, name: `r${i + 1}`, qty: qtyOf(i + 1) },
          })),
          levels: {
            rows: {
              sortMode: "client",
              // The filter value is the list of row ids to hide.
              filterMode: "client",
              compileFilter: (hidden: readonly string[] | undefined) =>
                hidden
                  ? (columns) => !hidden.includes(String(columns.id))
                  : undefined,
              paginationMode: "none",
            },
          },
        }),
        interaction,
      });
      const internals = runtimeInternalsFor(rt);
      const shiftArrow = (direction: "up" | "down") =>
        internals.coordinator.navigateRow(rowsRoot, {
          type: "moveActiveRow",
          direction,
          extend: true,
        });
      return { rt, internals, shiftArrow };
    }
    const id = (n: number) => makeRowId(rowsRoot, `r${n}`);
    const ids = (...ns: number[]) => ns.map(id);
    const span = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => id(from + i));

    it("keeps the anchor when a range is extended upward", () => {
      const { rt } = fifteenRows();

      rt.root.selectRow(id(10));
      rt.root.extendRowSelectionTo(id(5));
      expect(rt.root.selectedRowIds()).toEqual(span(5, 10));

      // Shift-extending again moves the head, so the selection now runs from
      // the original anchor at row 10 down to row 12.
      rt.root.extendRowSelectionTo(id(12));
      expect(rt.root.selectedRowIds()).toEqual(span(10, 12));
    });

    it("Shift+Up grows past two rows and Shift+Down shrinks it back", () => {
      const { rt, internals, shiftArrow } = fifteenRows();
      internals.cursorManager.moveRowCursorTo(
        { path: rowsRoot, rowId: id(10) },
        "take",
      );

      shiftArrow("up");
      shiftArrow("up");
      shiftArrow("up");
      expect(rt.root.selectedRowIds()).toEqual(span(7, 10));

      shiftArrow("down");
      expect(rt.root.selectedRowIds()).toEqual(span(8, 10));
    });

    it("Shift-tick adds the range to rows ticked before it", () => {
      const { rt } = fifteenRows();

      rt.root.toggleRowSelection(id(3));
      rt.root.toggleRowSelection(id(7));
      rt.root.extendRowSelectionTo(id(10));

      expect(rt.root.selectedRowIds()).toEqual([id(3), ...span(7, 10)]);
    });

    it("moving the cursor anchors the next Shift+arrow and keeps ticks", () => {
      const { rt, internals, shiftArrow } = fifteenRows();

      rt.root.toggleRowSelection(id(2));
      rt.root.toggleRowSelection(id(5));
      internals.cursorManager.moveRowCursorTo(
        { path: rowsRoot, rowId: id(10) },
        "take",
      );
      shiftArrow("down");

      expect(rt.root.selectedRowIds()).toEqual(ids(2, 5, 10, 11));
    });

    it("a sort keeps exactly the rows that were selected", async () => {
      // Sorted by qty, r2 moves to the end, out from between r1 and r3.
      const { rt } = fifteenRows((n) => (n === 2 ? 100 : n));

      rt.root.selectRow(id(1));
      rt.root.extendRowSelectionTo(id(3));
      await rt.root.data.query!.sort!.set([{ colId: "qty", direction: "asc" }]);

      // r2 is still selected, now displayed last; no row between r1 and r3
      // in the new order was added.
      expect(rt.root.selectedRowIds()).toEqual(ids(1, 3, 2));
    });

    it("clearing the selection ends the Shift gesture", () => {
      const { rt } = fifteenRows();

      rt.root.selectRow(id(10));
      rt.root.extendRowSelectionTo(id(5));
      rt.root.clearRowSelection();
      rt.root.extendRowSelectionTo(id(12));

      expect(rt.root.selectedRowIds()).toEqual(ids(12));
    });

    it("a host-set selection ends the Shift gesture", () => {
      const { rt } = fifteenRows();

      rt.root.selectRow(id(10));
      rt.root.setRowSelection(new Set(ids(1, 2)));
      rt.root.extendRowSelectionTo(id(12));

      expect(rt.root.selectedRowIds()).toEqual(ids(12));
    });

    it("a keyboard Shift extension records its head row as the lead", () => {
      const { internals, shiftArrow } = fifteenRows();

      internals.cursorManager.moveRowCursorTo(
        { path: rowsRoot, rowId: id(5) },
        "take",
      );
      shiftArrow("down");
      shiftArrow("down");

      expect(internals.coordinator.getState().rowSelectionLead).toEqual({
        path: rowsRoot,
        rowId: id(7),
      });
    });

    it("a tick dropped while hidden does not come back on the next Shift", async () => {
      const { rt } = fifteenRows();

      rt.root.toggleRowSelection(id(3));
      rt.root.toggleRowSelection(id(7));
      await rt.root.data.query!.filter!.set(["r3"]);
      await rt.root.data.query!.filter!.set(undefined);
      rt.root.extendRowSelectionTo(id(10));

      expect(rt.root.selectedRowIds()).toEqual(span(7, 10));
    });

    it("hiding the anchor row ends the Shift gesture, even once shown again", async () => {
      const { rt } = fifteenRows();

      rt.root.toggleRowSelection(id(3));
      rt.root.toggleRowSelection(id(7));
      await rt.root.data.query!.filter!.set(["r7"]);
      await rt.root.data.query!.filter!.set(undefined);
      rt.root.extendRowSelectionTo(id(10));

      expect(rt.root.selectedRowIds()).toEqual(ids(10));
    });

    it("a Shift move that only moves the cursor still moves the anchor", () => {
      const { rt, internals } = fifteenRows(undefined, {
        ...ROW_MULTISELECT_LIST,
        activeRow: {
          ...ROW_MULTISELECT_LIST.activeRow,
          keyboard: {
            ...ROW_MULTISELECT_LIST.activeRow.keyboard,
            shiftArrows: "move-active-row",
          },
        },
      });

      internals.cursorManager.moveRowCursorTo(
        { path: rowsRoot, rowId: id(2) },
        "take",
      );
      internals.cursorManager.extendRowSelectionToCursor({
        path: rowsRoot,
        rowId: id(8),
      }, "take");
      rt.root.extendRowSelectionTo(id(10));

      expect(rt.root.selectedRowIds()).toEqual(span(8, 10));
    });

    it("a tick inside an earlier range survives reversing direction", () => {
      const { rt } = fifteenRows();

      rt.root.toggleRowSelection(id(5));
      rt.root.toggleRowSelection(id(3));
      rt.root.extendRowSelectionTo(id(7));
      expect(rt.root.selectedRowIds()).toEqual(span(3, 7));

      // Storing the previous head and undoing the old range would drop r5.
      rt.root.extendRowSelectionTo(id(1));
      expect(rt.root.selectedRowIds()).toEqual(ids(1, 2, 3, 5));
    });

    it("a plain click after ticks starts a fresh range", () => {
      const { rt } = fifteenRows();

      rt.root.toggleRowSelection(id(3));
      rt.root.selectRow(id(10));
      rt.root.extendRowSelectionTo(id(12));

      expect(rt.root.selectedRowIds()).toEqual(span(10, 12));
    });

    it("Shift after unticking the anchor still selects the range", () => {
      const { rt } = fifteenRows();

      rt.root.toggleRowSelection(id(1));
      rt.root.toggleRowSelection(id(3));
      rt.root.toggleRowSelection(id(5));
      rt.root.toggleRowSelection(id(5));
      // There is no range-deselect gesture: Shift always selects.
      rt.root.extendRowSelectionTo(id(7));

      expect(rt.root.selectedRowIds()).toEqual(ids(1, 3, 5, 6, 7));
    });

    it("in range mode a Shift gesture selects one unbroken run", () => {
      const { rt } = fifteenRows(undefined, {
        ...ROW_MULTISELECT_LIST,
        selectedRows: { ...ROW_MULTISELECT_LIST.selectedRows, mode: "range" },
      });

      rt.root.toggleRowSelection(id(3));
      rt.root.toggleRowSelection(id(7));
      expect(rt.root.selectedRowIds()).toEqual(ids(7));
      rt.root.extendRowSelectionTo(id(10));

      expect(rt.root.selectedRowIds()).toEqual(span(7, 10));
    });

    it("in single mode a Shift gesture selects only the head", () => {
      const { rt } = fifteenRows(undefined, {
        ...ROW_MULTISELECT_LIST,
        selectedRows: { ...ROW_MULTISELECT_LIST.selectedRows, mode: "single" },
      });

      rt.root.selectRow(id(3));
      rt.root.extendRowSelectionTo(id(7));

      expect(rt.root.selectedRowIds()).toEqual(ids(7));
    });

    it("changing the host's set after setRowSelection does not change the selection", () => {
      const { rt } = fifteenRows();
      const hostSet = new Set(ids(1));

      rt.root.setRowSelection(hostSet);
      hostSet.add(id(2));

      expect(rt.root.selectedRowIds()).toEqual(ids(1));
    });
  });

  describe("Shift gestures across levels (bug 21)", () => {
    // Root rows o1..o5, each with lines o<n>-1..o<n>-3. o1 is expanded.
    function nestedOrders(
      interaction: GridInteractionConfig = CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    ) {
      const lines = (key: string): TreeNode[] =>
        [1, 2, 3].map((n) => ({
          rowKey: `${key}-${n}`,
          levelName: "items",
          columns: { name: `${key}-${n}` },
        }));
      const none = {
        sortMode: "none",
        filterMode: "none",
        paginationMode: "none",
      } as const;
      const rt = createGridRuntime({
        schema: reportSchema,
        dataSource: inMemoryGridDataSource({
          schema: reportSchema,
          tree: ["o1", "o2", "o3", "o4", "o5"].map((key) => ({
            rowKey: key,
            levelName: "cat",
            columns: { name: key },
            children: { items: lines(key) },
          })),
          levels: { cat: none, items: none },
        }),
        interaction,
      });
      rt.root.childLevels!.expand(makeRowId(reportRoot, "o1"));
      const linesPath = childPath(reportRoot, "o1", "items");
      return {
        rt,
        o: (key: string) => makeRowId(reportRoot, key),
        linesPath,
        line: (n: number) => makeRowId(linesPath, `o1-${n}`),
      };
    }

    it("a tick in a child level keeps the root's ticks and anchor for the next Shift-tick there", () => {
      const { rt, o, linesPath, line } = nestedOrders();
      rt.root.toggleRowSelection(o("o1"));
      rt.root.toggleRowSelection(o("o2"));
      rt.level(linesPath).toggleRowSelection(line(1));
      rt.root.extendRowSelectionTo(o("o4"));

      // The run starts at o2, the root's own last tick, and o1 stays ticked.
      expect(rt.root.selectedRowIds()).toEqual(
        ["o1", "o2", "o3", "o4"].map(o),
      );
      expect(rt.level(linesPath).selectedRowIds()).toEqual([line(1)]);
    });

    it("a tick in the root keeps a child level's anchor for the next Shift-tick there", () => {
      const { rt, o, linesPath, line } = nestedOrders();
      rt.level(linesPath).toggleRowSelection(line(1));
      rt.root.toggleRowSelection(o("o3"));
      rt.level(linesPath).extendRowSelectionTo(line(3));

      expect(rt.level(linesPath).selectedRowIds()).toEqual(
        [1, 2, 3].map(line),
      );
      expect(rt.root.selectedRowIds()).toEqual([o("o3")]);
    });

    it("a host write to a child level's selection leaves the root's Shift anchor in place", () => {
      const { rt, o, linesPath, line } = nestedOrders();
      rt.root.toggleRowSelection(o("o2"));
      rt.level(linesPath).setRowSelection(new Set([line(2)]));
      rt.root.extendRowSelectionTo(o("o4"));

      expect(rt.root.selectedRowIds()).toEqual(["o2", "o3", "o4"].map(o));
    });

    it("in a row list, Shift+Down from a child level into the root extends from the root's own anchor", () => {
      const { rt, o, linesPath, line } = nestedOrders(ROW_MULTISELECT_LIST);
      const cursorManager = runtimeInternalsFor(rt).cursorManager;
      cursorManager.moveRowCursorTo({ path: reportRoot, rowId: o("o1") }, "take");
      cursorManager.moveRowCursorTo({ path: linesPath, rowId: line(3) }, "take");
      cursorManager.extendRowSelectionToCursor(
        { path: reportRoot, rowId: o("o2") },
        "take",
      );

      // The root's anchor is o1, where the cursor last stood in the root.
      expect(rt.root.selectedRowIds()).toEqual([o("o1"), o("o2")]);
    });

    // Root rows o1 and o2 from a source the test publishes again, each with
    // lines o<n>-1..o<n>-5. o1 is expanded.
    function ordersPublishedAgain() {
      const order = (key: string): TreeNode => ({
        rowKey: key,
        levelName: "cat",
        columns: { name: key },
      });
      let orders = [order("o1"), order("o2")];
      const notifiers = new Set<(path: GridPath) => void>();
      const rt = createGridRuntime({
        schema: reportSchema,
        dataSource: syncGridDataSource({
          rootPath: reportRoot,
          level: (path) => ({
            fetch: () => {
              if (path === reportRoot)
                return { request: {}, answer: { nodes: orders } };
              const parentRowKey = trailingEdge(path)!.parentRowKey;
              return {
                request: {},
                answer: {
                  nodes: [1, 2, 3, 4, 5].map((n) => ({
                    rowKey: `${parentRowKey}-${n}`,
                    levelName: "items",
                    columns: { name: `${parentRowKey}-${n}` },
                  })),
                },
              };
            },
          }),
          canHaveChildRows: () => true,
          onRowsChanged: (notify) => {
            notifiers.add(notify);
            return () => notifiers.delete(notify);
          },
        }),
        interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      });
      const o = (key: string) => makeRowId(reportRoot, key);
      rt.root.childLevels!.expand(o("o1"));
      const linesPath = childPath(reportRoot, "o1", "items");
      return {
        rt,
        o,
        linesPath,
        line: (n: number) => makeRowId(linesPath, `o1-${n}`),
        // The server's orders change: the root level fetches them, and the
        // fetch lands in the same task.
        publish: (keys: readonly string[]) => {
          orders = keys.map(order);
          for (const notify of notifiers) notify(reportRoot);
        },
      };
    }

    for (const tickElsewhere of [false, true]) {
      it(`a level that leaves and comes back starts without its old Shift anchor${tickElsewhere ? ", also after a tick in another level" : ""}`, () => {
        const { rt, o, linesPath, line, publish } = ordersPublishedAgain();
        rt.level(linesPath).toggleRowSelection(line(1));
        rt.level(linesPath).toggleRowSelection(line(3));
        if (tickElsewhere) rt.root.toggleRowSelection(o("o2"));

        publish(["o2"]);
        publish(["o1", "o2"]);
        rt.root.childLevels!.expand(o("o1"));
        expect(rt.level(linesPath).selectedRowIds()).toEqual([]);
        rt.level(linesPath).extendRowSelectionTo(line(4));

        expect(rt.level(linesPath).selectedRowIds()).toEqual([line(4)]);
      });
    }
  });

  it("skips an expanded child subtree when its parent row is removed", () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: inMemoryGridDataSource({
        schema: reportSchema,
        tree: [
          ...reportTree,
          { rowKey: "Veg", levelName: "cat", columns: { name: "Veg" } },
        ],
        levels: {
          cat: { sortMode: "none", filterMode: "none", paginationMode: "none" },
          items: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const fruit = makeRowId(reportRoot, "Fruit");
    const itemsPath = childPath(reportRoot, "Fruit", "items");
    rt.root.childLevels!.toggle(fruit);
    const internals = runtimeInternalsFor(rt);
    internals.cursorManager.moveCellCursorTo({
      path: itemsPath,
      rowId: makeRowId(itemsPath, "Apple"),
      colId: "name",
    }, "take");

    expect(
      internals.planCursorContinuationForRowRemoval([
        { path: reportRoot, rowId: fruit },
      ]),
    ).toEqual({
      kind: "cell",
      target: {
        path: reportRoot,
        rowId: makeRowId(reportRoot, "Veg"),
        colId: "name",
      },
    });
  });

  it("cursorManager rejects cursor commands from the wrong interaction mode", () => {
    const rowList = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: ROW_MULTISELECT_LIST,
    });
    expect(() =>
      runtimeInternalsFor(rowList).cursorManager.moveCellCursorTo({
        path: rowsRoot,
        rowId: makeRowId(rowsRoot, "a"),
        colId: "name",
      }, "take"),
    ).toThrow(/cell-grid interaction/);
    expect(runtimeInternalsFor(rowList).coordinator.getState().cellCursor).toBe(
      null,
    );

    const cellGrid = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: CELL_GRID_WITH_ACTIVE_ROW,
    });
    expect(() =>
      runtimeInternalsFor(cellGrid).cursorManager.extendRowSelectionToCursor({
        path: rowsRoot,
        rowId: makeRowId(rowsRoot, "a"),
      }, "take"),
    ).toThrow(/row-list interaction/);
    expect(runtimeInternalsFor(cellGrid).coordinator.getState().rowCursor).toBe(
      null,
    );
  });

  it("controller startEdit is a no-op in row-list mode", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: ROW_MULTISELECT_LIST,
    });

    const controller = runtimeInternalsFor(rt).controllerFor(rowsRoot);
    controller.startEdit(
      { rowId: makeRowId(rowsRoot, "a"), colId: "name" },
      "doubleClick",
    );

    expect(controller.getState().editing).toBe(null);
  });

  it("row selection reconciliation preserves identity on no-op normalization", () => {
    const rowSelectionChanged = vi.fn();
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: ROW_MULTISELECT_LIST,
      on: { rowSelectionChanged },
    });
    rt.root.setRowSelection(new Set([makeRowId(rowsRoot, "a")]));
    rowSelectionChanged.mockClear();
    const internals = runtimeInternalsFor(rt);
    const selection = internals.controllerFor(rowsRoot).getState().rowSelection;
    internals.invalidateDisplayedRows(rowsRoot, RESET);

    expect(internals.controllerFor(rowsRoot).getState().rowSelection).toBe(
      selection,
    );
    expect(rowSelectionChanged).not.toHaveBeenCalled();
  });

  it("derived row projections preserve identity across unchanged reads", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: CELL_PRIMARY_WITH_SIDE_PANEL_ROW,
    });

    expect(rt.root.selectedRowIds()).toBe(rt.root.selectedRowIds());
    expect(rt.root.rowInteractionSnapshot()).toBe(
      rt.root.rowInteractionSnapshot(),
    );

    runtimeInternalsFor(rt).cursorManager.moveCellCursorTo({
      path: rowsRoot,
      rowId: makeRowId(rowsRoot, "a"),
      colId: "name",
    }, "take");

    rt.root.setRowSelection(new Set([makeRowId(rowsRoot, "b")]));

    expect(rt.root.activeRow()).not.toBeNull();
    expect(rt.root.selectedRows()).toHaveLength(1);
    expect(rt.root.activeRow()).toBe(rt.root.activeRow());
    expect(rt.root.selectedRows()).toBe(rt.root.selectedRows());
    expect(rt.root.selectedRowIds()).toBe(rt.root.selectedRowIds());
    expect(rt.root.rowInteractionSnapshot()).toBe(
      rt.root.rowInteractionSnapshot(),
    );
  });

  it("publishes the active row when its cursor or displayed values change", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: ROW_PRIMARY_MASTER_DETAIL,
    });
    const changed = vi.fn();
    const rowId = makeRowId(rowsRoot, "a");
    rt.subscribeActiveRow(changed);

    runtimeInternalsFor(rt).cursorManager.moveRowCursorTo({
      path: rowsRoot,
      rowId,
    }, "take");

    expect(rt.activeRow()).toEqual(
      expect.objectContaining({
        level: rt.root,
        row: expect.objectContaining({
          id: rowId,
          kind: "data",
          columns: expect.objectContaining({ name: "Apple" }),
        }),
      }),
    );
    expect(changed).toHaveBeenCalledTimes(1);

    rt.root.writeCell({ rowId, colId: "name" }, "Apricot");

    expect(rt.activeRow()?.row.columns.name).toBe("Apricot");
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("emits configured row activation independently of listener count", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
    });
    const rowId = makeRowId(rowsRoot, "a");
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = rt.on("rowActivated", first);
    const unsubscribeSecond = rt.on("rowActivated", second);
    runtimeInternalsFor(rt).cursorManager.moveRowCursorTo({
      path: rowsRoot,
      rowId,
    }, "take");
    const controller = runtimeInternalsFor(rt).controllerFor(rowsRoot);
    const enter = {
      key: "Enter",
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
    } as KeyboardEvent;

    expect(controller.handleKey(enter, "tabular")).toBe(true);
    expect(first).toHaveBeenCalledWith({
      activeRow: rt.activeRow(),
      trigger: { kind: "keyboard", gesture: "enter" },
    });
    expect(second).toHaveBeenCalledTimes(1);

    unsubscribeFirst();
    unsubscribeSecond();
    expect(controller.handleKey(enter, "tabular")).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("activates a row from a cell-grid pointer command", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: {
        ...CELL_GRID_WITH_ACTIVE_ROW,
        activeRow: {
          kind: "from-active-cell",
          activation: { startsOn: ["click"] },
        },
      },
    });
    const activated = vi.fn();
    rt.on("rowActivated", activated);
    const rowId = makeRowId(rowsRoot, "a");

    expect(
      runtimeInternalsFor(rt).controllerFor(rowsRoot).handleCellPointer(
        { rowId, colId: "name" },
        {
          gesture: "click",
          button: 0,
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
        },
        "tabular",
      ),
    ).toBe(true);
    expect(rt.activeRow()).toEqual(
      expect.objectContaining({
        level: expect.objectContaining({ path: rowsRoot }),
        row: expect.objectContaining({ id: rowId }),
      }),
    );
    expect(activated).toHaveBeenCalledWith({
      activeRow: rt.activeRow(),
      trigger: { kind: "pointer", gesture: "click" },
    });
  });

  it("does not activate a focusable structural row in cell-grid mode", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: inMemoryGridDataSource({
        schema: tableSchema,
        tree: [
          {
            kind: "subtotal",
            rowKey: "total",
            levelName: "rows",
            columns: { name: "Total", qty: 3 },
          },
        ],
        levels: {
          rows: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
      interaction: {
        ...CELL_GRID_WITH_ACTIVE_ROW,
        activeRow: {
          kind: "from-active-cell",
          activation: { startsOn: ["enter"] },
        },
      },
    });
    const activated = vi.fn();
    rt.on("rowActivated", activated);
    const rowId = makeLevelRowId(rowsRoot, "subtotal", "total");
    const row = rt.root.displayedRow(rowId);
    expect(row?.rowSelectable).toBe(false);

    runtimeInternalsFor(rt).cursorManager.moveCellCursorTo({
      path: rowsRoot,
      rowId,
      colId: "name",
    }, "take");
    const handled = runtimeInternalsFor(rt)
      .controllerFor(rowsRoot)
      .handleKey(
        {
          key: "Enter",
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
          altKey: false,
        } as KeyboardEvent,
        "tabular",
      );

    // A subtotal is no record, so it never activates, as in a row list.
    expect(handled).toBe(false);
    expect(activated).not.toHaveBeenCalled();
    expect(rt.activeRow()?.row.id).toBe(rowId);
  });

  it("does not put the row cursor on a structural row in row-list mode", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: inMemoryGridDataSource({
        schema: tableSchema,
        tree: [
          { rowKey: "a", levelName: "rows", columns: { name: "A", qty: 1 } },
          {
            kind: "subtotal",
            rowKey: "total",
            levelName: "rows",
            columns: { name: "Total", qty: 1 },
          },
        ],
        levels: {
          rows: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        },
      }),
      interaction: {
        ...ROW_PRIMARY_MASTER_DETAIL,
        activeRow: {
          ...ROW_PRIMARY_MASTER_DETAIL.activeRow,
          activation: { startsOn: ["click"] },
        },
      },
    });
    const activated = vi.fn();
    rt.on("rowActivated", activated);
    const internals = runtimeInternalsFor(rt);
    const subtotal = makeLevelRowId(rowsRoot, "subtotal", "total");

    const handled = internals.controllerFor(rowsRoot).handleRowPointer(
      subtotal,
      {
        gesture: "click",
        button: 0,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      },
    );

    expect(handled).toBe(false);
    expect(activated).not.toHaveBeenCalled();
    expect(rt.activeRow()).toBe(null);
    expect(() =>
      internals.cursorManager.moveRowCursorTo({
        path: rowsRoot,
        rowId: subtotal,
      }, "take"),
    ).toThrow(/not a displayed row that can hold the row cursor/);
    expect(() =>
      internals.cursorManager.moveRowCursorTo({
        path: rowsRoot,
        rowId: makeRowId(rowsRoot, "missing"),
      }, "take"),
    ).toThrow(/not a displayed row that can hold the row cursor/);
  });

  it("gives cell editing precedence over conflicting row activation", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: {
        ...CELL_GRID_WITH_ACTIVE_ROW,
        activeRow: {
          kind: "from-active-cell",
          activation: { startsOn: ["enter", "doubleClick"] },
        },
      },
    });
    const activated = vi.fn();
    rt.on("rowActivated", activated);
    const rowId = makeRowId(rowsRoot, "a");
    const controller = runtimeInternalsFor(rt).controllerFor(rowsRoot);

    expect(
      controller.handleCellPointer(
        { rowId, colId: "name" },
        {
          gesture: "doubleClick",
          button: 0,
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
        },
        "tabular",
      ),
    ).toBe(true);
    expect(controller.getState().editing?.coord).toEqual({
      rowId,
      colId: "name",
    });
    expect(activated).not.toHaveBeenCalled();

    controller.cancelEdit();
    expect(
      controller.handleKey(
        {
          key: "Enter",
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
          altKey: false,
        } as KeyboardEvent,
        "tabular",
      ),
    ).toBe(true);
    expect(controller.getState().editing?.editStart).toEqual({
      trigger: "enter",
    });
    expect(activated).not.toHaveBeenCalled();
  });

  it("gives cell activation precedence over row activation on Enter", () => {
    const cellActivated = vi.fn();
    const activationSchema: GridSchema = {
      rootLevel: "rows",
      levels: {
        rows: {
          name: "rows",
          rowHeaderColumn: "none",
          columns: [
            {
              ...textColumn("name", "Name"),
              activation: {
                startsOn: ["enter"],
                describe: "Open cell",
                run: cellActivated,
              },
            },
          ],
          options: {},
          childLevels: [],
        },
      },
    };
    const rt = createGridRuntime({
      schema: activationSchema,
      dataSource: inMemoryGridDataSource({
        schema: activationSchema,
        tree: [{ rowKey: "a", levelName: "rows", columns: { name: "Apple" } }],
        levels: {
          rows: {
            sortMode: "none",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
      interaction: {
        ...CELL_GRID_WITH_ACTIVE_ROW,
        activeRow: {
          kind: "from-active-cell",
          activation: { startsOn: ["enter"] },
        },
      },
    });
    const rowActivated = vi.fn();
    rt.on("rowActivated", rowActivated);
    const rowId = makeRowId(rowsRoot, "a");
    runtimeInternalsFor(rt).cursorManager.moveCellCursorTo({
      path: rowsRoot,
      rowId,
      colId: "name",
    }, "take");

    expect(
      runtimeInternalsFor(rt)
        .controllerFor(rowsRoot)
        .handleKey(
          {
            key: "Enter",
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            altKey: false,
          } as KeyboardEvent,
          "tabular",
        ),
    ).toBe(true);
    expect(cellActivated).toHaveBeenCalledTimes(1);
    expect(rowActivated).not.toHaveBeenCalled();
  });

  it("row interaction snapshot projects active and selected row chrome", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: ROW_MULTISELECT_LIST,
    });
    const a = makeRowId(rowsRoot, "a");
    const b = makeRowId(rowsRoot, "b");
    const c = makeRowId(rowsRoot, "c");

    runtimeInternalsFor(rt).cursorManager.moveRowCursorTo({
      path: rowsRoot,
      rowId: a,
    }, "take");
    rt.root.setRowSelection(new Set([a, b]));

    const snapshot = rt.root.rowInteractionSnapshot();
    expect(snapshot.activeRowId).toBe(a);
    expect(snapshot.selectedRowIds).toEqual([a, b]);
    expect(rowInteractionStatusFor(a, snapshot)).toBe("cursor-selected");
    expect(rowInteractionStatusFor(b, snapshot)).toBe("selected");
    expect(rowInteractionStatusFor(c, snapshot)).toBe("idle");
  });

  it("row operation targets project rows covered by cell selection", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: CELL_EDITING_GRID,
    });
    const a = makeRowId(rowsRoot, "a");
    const b = makeRowId(rowsRoot, "b");

    runtimeInternalsFor(rt).cursorManager.setCellRange(
      rowsRoot,
      { rowId: a, colId: "name" },
      { rowId: b, colId: "qty" }, "take",
    );

    expect(
      rt.rowOperations.targets().map((target) => ({
        rowId: target.row.id,
        rowKey: rowKeyOfRowId(target.row.id),
      })),
    ).toEqual([
      { rowId: a, rowKey: "a" },
      { rowId: b, rowKey: "b" },
    ]);
  });

  it("row operation targets prefer explicit row selection over cell selection", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const a = makeRowId(rowsRoot, "a");
    const b = makeRowId(rowsRoot, "b");

    runtimeInternalsFor(rt).cursorManager.setCellRange(
      rowsRoot,
      { rowId: a, colId: "name" },
      { rowId: a, colId: "qty" }, "take",
    );
    rt.root.setRowSelection(new Set([b]));

    expect(
      rt.rowOperations.targets().map((target) => ({
        rowId: target.row.id,
        rowKey: rowKeyOfRowId(target.row.id),
      })),
    ).toEqual([{ rowId: b, rowKey: "b" }]);
  });

  it("rowOperations.targets reads all registered levels", () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: reportDataSource(),
      interaction: CELL_EDITING_GRID,
    });
    const fruit = makeRowId(reportRoot, "Fruit");
    rt.root.childLevels!.toggle(fruit);
    const itemsPath = childPath(reportRoot, "Fruit", "items") as GridPath;

    runtimeInternalsFor(rt).cursorManager.setCellRange(
      itemsPath,
      { rowId: makeRowId(itemsPath, "Apple"), colId: "name" },
      { rowId: makeRowId(itemsPath, "Banana"), colId: "name" }, "take",
    );

    expect(
      rt.rowOperations.targets().map((target) => ({
        path: pathOfRowId(target.row.id),
        rowKey: rowKeyOfRowId(target.row.id),
      })),
    ).toEqual([
      { path: itemsPath, rowKey: "Apple" },
      { path: itemsPath, rowKey: "Banana" },
    ]);
  });

  it("selectedRows does not notify when a new set has the same rows", () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: tableDataSource(),
      interaction: ROW_MULTISELECT_LIST,
    });
    const a = makeRowId(rowsRoot, "a");
    const b = makeRowId(rowsRoot, "b");

    rt.root.setRowSelection(new Set([a, b]));
    const before = rt.root.selectedRows();

    const selectedRowsChanged = vi.fn();
    const selectedRowIdsChanged = vi.fn();
    const rowInteractionChanged = vi.fn();
    rt.root.subscribeSelectedRows(selectedRowsChanged);
    rt.root.subscribeSelectedRowIds(selectedRowIdsChanged);
    rt.root.subscribeRowInteractionSnapshot(rowInteractionChanged);

    rt.root.setRowSelection(new Set([b, a]));

    expect(rt.root.selectedRows()).toBe(before);
    expect(rt.root.selectedRowIds()).toEqual([a, b]);
    expect(selectedRowsChanged).not.toHaveBeenCalled();
    expect(selectedRowIdsChanged).not.toHaveBeenCalled();
    expect(rowInteractionChanged).not.toHaveBeenCalled();
  });

  it("selected row id subscribers wake when displayed order changes", async () => {
    const rt = createGridRuntime({
      schema: tableSchema,
      dataSource: inMemoryGridDataSource({
        schema: tableSchema,
        tree: tableNodes(),
        levels: {
          rows: {
            sortMode: "client",
            filterMode: "none",
            paginationMode: "none",
          },
        },
      }),
      interaction: ROW_MULTISELECT_LIST,
    });
    const a = makeRowId(rowsRoot, "a");
    const b = makeRowId(rowsRoot, "b");
    const selectedRowsChanged = vi.fn();
    const selectedRowIdsChanged = vi.fn();

    rt.root.setRowSelection(new Set([a, b]));
    expect(rt.root.selectedRowIds()).toEqual([a, b]);

    rt.root.subscribeSelectedRows(selectedRowsChanged);
    rt.root.subscribeSelectedRowIds(selectedRowIdsChanged);

    await rt.root.data.query!.sort!.set([{ colId: "qty", direction: "desc" }]);

    expect(rt.root.selectedRows()).toEqual(new Set([a, b]));
    expect(rt.root.selectedRowIds()).toEqual([b, a]);
    expect(selectedRowsChanged).not.toHaveBeenCalled();
    expect(selectedRowIdsChanged).toHaveBeenCalledTimes(1);
  });

  it("active row is path-local in cell-grid mode", () => {
    const rt = createGridRuntime({
      schema: reportSchema,
      dataSource: reportDataSource(),
      interaction: CELL_GRID_WITH_ACTIVE_ROW,
    });
    rt.root.childLevels!.toggle(makeRowId(reportRoot, "Fruit"));
    const itemsPath = childPath(reportRoot, "Fruit", "items") as GridPath;
    const rootActive = vi.fn();
    const childActive = vi.fn();
    const globalActive = vi.fn();
    rt.root.subscribeActiveRow(rootActive);
    rt.level(itemsPath).subscribeActiveRow(childActive);
    rt.subscribeActiveRow(globalActive);

    const internals = runtimeInternalsFor(rt);
    internals.cursorManager.moveCellCursorTo({
      path: reportRoot,
      rowId: makeRowId(reportRoot, "Fruit"),
      colId: "name",
    }, "take");
    expect(rootActive).toHaveBeenCalledTimes(1);
    expect(childActive).not.toHaveBeenCalled();
    expect(globalActive).toHaveBeenCalledTimes(1);

    internals.cursorManager.moveCellCursorTo({
      path: itemsPath,
      rowId: makeRowId(itemsPath, "Apple"),
      colId: "name",
    }, "take");
    expect(rootActive).toHaveBeenCalledTimes(2);
    expect(childActive).toHaveBeenCalledTimes(1);
    expect(globalActive).toHaveBeenCalledTimes(2);
    expect(rt.root.activeRow()).toBe(null);
    expect(rt.level(itemsPath).activeRow()).toEqual({
      path: itemsPath,
      rowId: makeRowId(itemsPath, "Apple"),
    });
    expect(rt.activeRow()).toEqual(
      expect.objectContaining({
        level: expect.objectContaining({ path: itemsPath }),
        row: expect.objectContaining({ id: makeRowId(itemsPath, "Apple") }),
      }),
    );

    rt.level(itemsPath).writeCell(
      { rowId: makeRowId(itemsPath, "Apple"), colId: "name" },
      "Apricot",
    );
    expect(rt.activeRow()?.row.columns.name).toBe("Apricot");
    expect(globalActive).toHaveBeenCalledTimes(3);
  });
});
