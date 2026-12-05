import { describe, expect, it, vi } from "vitest";
import { controllerFor } from "./runtime-controls";
import type {
  AdapterLevel,
  CommitEndpoint,
  CommitResult,
  FetchAnswer,
  GridDataSource,
  LevelDataSource,
  LevelSourceState,
  SourceLoadResult,
} from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import { DataSourceClosedError } from "../sync/driver";
import {
  childPath,
  makeRowId,
  rootPath,
  rowKeyOfRowId,
  trailingEdge,
  type GridPath,
  type RowKey,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  ROW_MULTISELECT_LIST,
} from "../types/interaction";
import {
  createGridRuntime,
  runtimeInternalsFor,
  type LoadedRowsBoundaryEvent,
} from "./runtime";

const textColumn = {
  id: "name",
  name: "Name",
  renderCell: ({ value }: { readonly value: unknown }) => String(value ?? ""),
};

const flatSchema: GridSchema = {
  rootLevel: "rows",
  levels: {
    rows: {
      name: "rows",
      rowHeaderColumn: "none",
      columns: [textColumn],
      options: { allowPhantoms: true },
      childLevels: [],
    },
  },
};

const hierarchySchema: GridSchema = {
  rootLevel: "groups",
  levels: {
    groups: {
      name: "groups",
      rowHeaderColumn: "none",
      columns: [textColumn],
      options: {},
      childLevels: ["items"],
    },
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [textColumn],
      options: {},
      childLevels: [],
    },
  },
};

const flatNodes = (): TreeNode[] => [
  { rowKey: "a", levelName: "rows", columns: { name: "Alpha" } },
  { rowKey: "b", levelName: "rows", columns: { name: "Beta" } },
  { rowKey: "c", levelName: "rows", columns: { name: "Gamma" } },
];

const groupNodes = (): TreeNode[] => [
  { rowKey: "fruit", levelName: "groups", columns: { name: "Fruit" } },
  { rowKey: "veg", levelName: "groups", columns: { name: "Vegetables" } },
];

const itemNodes = (): TreeNode[] => [
  { rowKey: "apple", levelName: "items", columns: { name: "Apple" } },
  { rowKey: "banana", levelName: "items", columns: { name: "Banana" } },
];

const flatPath = rootPath("rows");
const groupsPath = rootPath("groups");
const fruitItemsPath = childPath(groupsPath, "fruit", "items");

// The server side of one level path, behind an adapter over the data
// source's kernel. Its endpoints answer at once unless an option returns a
// promise, so a write without one is answered, fetched again and published
// in the task it is made in.
type MutableSourceApi = {
  // The rows the server holds.
  readonly nodes: () => readonly TreeNode[];
  // Changes the rows the server holds, telling nobody.
  readonly setNodes: (nodes: readonly TreeNode[]) => void;
  // Changes the rows the server holds and says so (`onRowsChanged`): the
  // grid fetches the level, and the fetch lands in the same task.
  readonly publish: (nodes: readonly TreeNode[]) => void;
};

type MutableSourceOptions = {
  // The server's remove of a row. Throws or rejects to refuse it; by default
  // the row leaves the server's rows.
  readonly removeNode?: (
    rowKey: RowKey,
    api: MutableSourceApi,
  ) => void | Promise<void>;
  // The server's insert. Returns the saved row; by default the node is saved
  // as it is, at its index or at the end.
  readonly createNode?: (
    node: TreeNode,
    atIndex: number | undefined,
  ) => TreeNode | Promise<TreeNode>;
  // The answer to a fetch; by default the server's rows.
  readonly fetch?: (api: MutableSourceApi) => FetchAnswer | Promise<FetchAnswer>;
};

type MutableSourceHarness = MutableSourceApi & {
  readonly level: AdapterLevel;
  // The server endpoints the grid called, op by op.
  readonly removeNode: ReturnType<
    typeof vi.fn<(rowKey: RowKey) => void | Promise<void>>
  >;
  readonly createNode: ReturnType<
    typeof vi.fn<(node: TreeNode, atIndex: number | undefined) => TreeNode | Promise<TreeNode>>
  >;
  readonly commit: ReturnType<typeof vi.fn<CommitEndpoint>>;
  readonly fetch: ReturnType<typeof vi.fn<() => FetchAnswer | Promise<FetchAnswer>>>;
  // The grid disposed a level source the data source built for this path.
  readonly dispose: ReturnType<typeof vi.fn<() => void>>;
  // The level source last built for this path.
  readonly current: () => LevelDataSource | undefined;
  // Wiring for the data source: how to say the rows changed, and the level
  // source it built.
  readonly bind: (notify: () => void) => void;
  readonly built: (source: LevelDataSource) => void;
};

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Promise<T>).then === "function"
  );
}

function mutableSource(
  initialNodes: readonly TreeNode[],
  options: MutableSourceOptions = {},
): MutableSourceHarness {
  let nodes = initialNodes;
  let notify: (() => void) | null = null;
  let current: LevelDataSource | undefined;
  const api: MutableSourceApi = {
    nodes: () => nodes,
    setNodes(next) {
      nodes = next;
    },
    publish(next) {
      nodes = next;
      notify?.();
    },
  };
  const removeNode = vi.fn((rowKey: RowKey) => {
    if (options.removeNode) return options.removeNode(rowKey, api);
    nodes = nodes.filter((node) => node.rowKey !== rowKey);
  });
  const createNode = vi.fn(
    (node: TreeNode, atIndex: number | undefined) => {
      if (options.createNode) return options.createNode(node, atIndex);
      const next = nodes.slice();
      next.splice(atIndex ?? next.length, 0, node);
      nodes = next;
      return node;
    },
  );
  const commit = vi.fn<CommitEndpoint>((ops) => {
    const answers = ops.map((op): unknown => {
      try {
        switch (op.kind) {
          case "set":
            nodes = nodes.map((node) =>
              node.rowKey === op.rowKey
                ? { ...node, columns: { ...node.columns, [op.colId]: op.value } }
                : node,
            );
            return {};
          case "insert":
            return createNode(op.node, op.atIndex);
          case "remove":
            return removeNode(op.rowKey);
        }
      } catch (error) {
        return Promise.reject(error);
      }
    });
    if (!answers.some(isPromise)) {
      return answers.map((value): CommitResult => ({
        status: "fulfilled",
        value: value as TreeNode | undefined,
      }));
    }
    return Promise.all(
      answers.map((answer) =>
        Promise.resolve(answer).then(
          (value): CommitResult => ({
            status: "fulfilled",
            value: value as TreeNode | undefined,
          }),
          (reason): CommitResult => ({ status: "rejected", reason }),
        ),
      ),
    );
  });
  const fetch = vi.fn(() =>
    options.fetch ? options.fetch(api) : { nodes },
  );
  const level: AdapterLevel = {
    fetch: () => ({ request: {}, answer: fetch() }),
    commit,
    canAppendRow: () => true,
  };
  return {
    ...api,
    level,
    removeNode,
    createNode,
    commit,
    fetch,
    dispose: vi.fn(),
    current: () => current,
    bind(next) {
      notify = next;
    },
    built(source) {
      current = source;
    },
  };
}

// A data source over the harnesses, one per level path. A level source it
// builds tells its harness when the grid disposes it; `extendLevel` may
// replace it with one that misbehaves.
function harnessDataSource(
  root: GridPath,
  levels: (path: GridPath) => MutableSourceHarness,
  options: {
    readonly dispose?: () => void;
    readonly extendLevel?: (
      path: GridPath,
      source: LevelDataSource,
    ) => LevelDataSource;
  } = {},
): GridDataSource {
  const known = new Map<GridPath, MutableSourceHarness>();
  const harnessAt = (path: GridPath) => {
    let harness = known.get(path);
    if (!harness) known.set(path, (harness = levels(path)));
    return harness;
  };
  const notifiers = new Set<(path: GridPath) => void>();
  return syncGridDataSource(
    {
      rootPath: root,
      level: (path) => {
        const harness = harnessAt(path);
        harness.bind(() => {
          for (const notify of notifiers) notify(path);
        });
        return harness.level;
      },
      canHaveChildRows: () => true,
      refreshDelay: 0,
      onRowsChanged: (notify) => {
        notifiers.add(notify);
        return () => notifiers.delete(notify);
      },
      ...(options.dispose ? { dispose: options.dispose } : {}),
    },
    {
      extendLevel: (path, source) => {
        const harness = harnessAt(path);
        const owned: LevelDataSource = {
          ...source,
          dispose: () => {
            harness.dispose();
            source.dispose();
          },
        };
        const built = options.extendLevel
          ? options.extendLevel(path, owned)
          : owned;
        harness.built(built);
        return built;
      },
    },
  );
}

const EMPTY = mutableSource([]);

function dataSourceWithRoot(
  root: MutableSourceHarness,
  dispose = vi.fn<() => void>(),
): GridDataSource {
  return harnessDataSource(flatPath, (path) => (path === flatPath ? root : EMPTY), {
    dispose,
  });
}

function hierarchyDataSource(
  root: MutableSourceHarness,
  child: MutableSourceHarness,
  dispose = vi.fn<() => void>(),
): GridDataSource {
  return harnessDataSource(
    groupsPath,
    (path) => {
      if (path === groupsPath) return root;
      if (path === fruitItemsPath) return child;
      return mutableSource([]);
    },
    { dispose },
  );
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

function readyLoadResult(source: MutableSourceHarness): SourceLoadResult {
  const state = source.current()!.state();
  if (state.status !== "ready") throw new Error("Expected a ready source.");
  return { kind: "ready", state };
}

function selectedHierarchyTargets(
  runtime: ReturnType<typeof createGridRuntime>,
): {
  readonly childPath: GridPath;
  readonly fruit: ReturnType<typeof makeRowId>;
  readonly apple: ReturnType<typeof makeRowId>;
  readonly banana: ReturnType<typeof makeRowId>;
} {
  const fruit = makeRowId(groupsPath, "fruit");
  runtime.root.childLevels!.expand(fruit);
  const itemsPath = childPath(groupsPath, "fruit", "items");
  const apple = makeRowId(itemsPath, "apple");
  const banana = makeRowId(itemsPath, "banana");
  runtime.root.setRowSelection(new Set([fruit]));
  runtime.level(itemsPath).setRowSelection(new Set([apple, banana]));
  return { childPath: itemsPath, fruit, apple, banana };
}

describe("runtime lifecycle acceptance", () => {
  it("reuses unchanged adapted rows when a new source array changes only one raw node", () => {
    const initial = flatNodes();
    const source = mutableSource(initial);
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
    });
    const path = rootPath("rows");
    const a = makeRowId(path, "a");
    const b = makeRowId(path, "b");
    const beforeA = runtime.root.displayedRow(a);
    const beforeB = runtime.root.displayedRow(b);
    const aChanged = vi.fn();
    const bChanged = vi.fn();
    const sequenceChanged = vi.fn();
    runtime.root.subscribeDisplayedRow(a, aChanged);
    runtime.root.subscribeDisplayedRow(b, bChanged);
    runtime.root.subscribeDisplayedRowSequence(sequenceChanged);

    source.publish([
      { ...initial[0], columns: { name: "Alpha updated" } },
      initial[1],
      initial[2],
    ]);

    expect(runtime.root.displayedRow(a) === beforeA).toBe(false);
    expect(runtime.root.displayedRow(b) === beforeB).toBe(true);
    expect(aChanged).toHaveBeenCalledOnce();
    expect(bChanged).not.toHaveBeenCalled();
    expect(sequenceChanged).not.toHaveBeenCalled();
  });

  // A level source that publishes a snapshot with a duplicate row key (the
  // kernel never does; this one is wrapped to misbehave). The state keeps
  // the last usable rows as an error, frozen, and refuses writes.
  it("rejects a snapshot with duplicate row keys and freezes the synthetic identity-error state", () => {
    const server = mutableSource(flatNodes());
    let broken = false;
    const duplicate = flatNodes();
    duplicate[1] = { ...duplicate[1], rowKey: duplicate[0].rowKey };
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: harnessDataSource(flatPath, () => server, {
        extendLevel: (_path, source) => ({
          ...source,
          state: (): LevelSourceState => {
            const state = source.state();
            return broken
              ? {
                  status: "ready",
                  snapshot: { ...state.snapshot, nodes: duplicate },
                }
              : state;
          },
        }),
      }),
    });
    const priorRows = runtime.root.displayedRows();
    broken = true;
    // The level fetches; the source publishes the broken snapshot.
    server.publish(flatNodes().map((node) => ({ ...node })));

    const adapted = runtime.root.data.state();
    expect(adapted.status).toBe("refreshError");
    expect(Object.isFrozen(adapted)).toBe(true);
    expect(runtime.root.displayedRows()).toBe(priorRows);
    expect(() =>
      runtime.root.writeCell(
        { rowId: makeRowId(rootPath("rows"), "a"), colId: "name" },
        "Changed",
      ),
    ).toThrow("invalid row identity");
    expect(server.commit).not.toHaveBeenCalled();
  });

  // The registry is the one check of row keys for every source, so a
  // misbehaving source's row without a key is caught there too, before the
  // displayed rows are derived from it.
  it("rejects a snapshot with a row that has no key as an identity error", () => {
    const server = mutableSource(flatNodes());
    let broken = false;
    const keyless = flatNodes();
    keyless[1] = { ...keyless[1], rowKey: undefined as unknown as string };
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: harnessDataSource(flatPath, () => server, {
        extendLevel: (_path, source) => ({
          ...source,
          state: (): LevelSourceState => {
            const state = source.state();
            return broken
              ? { status: "ready", snapshot: { ...state.snapshot, nodes: keyless } }
              : state;
          },
        }),
      }),
    });
    const priorRows = runtime.root.displayedRows();
    broken = true;
    server.publish(flatNodes().map((node) => ({ ...node })));

    const adapted = runtime.root.data.state();
    expect(adapted.status).toBe("refreshError");
    expect(adapted.error?.message).toContain("TreeNode.rowKey is required");
    expect(runtime.root.displayedRows()).toBe(priorRows);
  });

  it("classifies an identity error by whether the level has loaded, not by its row count", () => {
    const server = mutableSource([]);
    let broken = false;
    const duplicate = flatNodes();
    duplicate[1] = { ...duplicate[1], rowKey: duplicate[0].rowKey };
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: harnessDataSource(flatPath, () => server, {
        extendLevel: (_path, source) => ({
          ...source,
          state: (): LevelSourceState => {
            const state = source.state();
            return broken
              ? {
                  status: "ready",
                  snapshot: { ...state.snapshot, nodes: duplicate },
                }
              : state;
          },
        }),
      }),
    });
    expect(runtime.root.data.state().snapshot.nodes).toEqual([]);
    broken = true;
    server.publish(flatNodes());

    // The level loaded (with zero rows) before the bad snapshot arrived.
    expect(runtime.root.data.state().status).toBe("refreshError");
  });

  it("selectedDataTargets uses row selection only and never cell selection", () => {
    const source = mutableSource(flatNodes());
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const path = rootPath("rows");
    const a = makeRowId(path, "a");
    const b = makeRowId(path, "b");

    runtimeInternalsFor(runtime).cursorManager.setCellRange(
      path,
      { rowId: a, colId: "name" },
      { rowId: b, colId: "name" }, "take",
    );

    expect(
      runtime.rowOperations.targets().map(({ row }) => rowKeyOfRowId(row.id)),
    ).toEqual(["a", "b"]);
    expect(runtime.rowOperations.selectedDataTargets()).toEqual([]);

    runtime.root.setRowSelection(new Set([b]));
    expect(
      runtime.rowOperations
        .selectedDataTargets()
        .map(({ row }) => rowKeyOfRowId(row.id)),
    ).toEqual(["b"]);
  });

  it("preflights cloned, cross-runtime, and stale-generation targets before mutation and deduplicates valid input", async () => {
    const firstSource = mutableSource(flatNodes());
    const secondSource = mutableSource(flatNodes());
    const first = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(firstSource),
    });
    const second = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(secondSource),
    });
    const path = rootPath("rows");
    const a = first.root.dataRowTarget(makeRowId(path, "a"))!;
    const b = first.root.dataRowTarget(makeRowId(path, "b"))!;

    await expect(first.rowOperations.remove([a, { ...b }])).rejects.toThrow(
      "target was not issued by this runtime",
    );
    expect(firstSource.removeNode).not.toHaveBeenCalled();
    expect(
      first.root.displayedRows().rows.map(({ id }) => rowKeyOfRowId(id)),
    ).toEqual(["a", "b", "c"]);

    await expect(second.rowOperations.remove([a])).rejects.toThrow(
      "target was not issued by this runtime",
    );
    expect(secondSource.removeNode).not.toHaveBeenCalled();

    firstSource.publish([]);
    firstSource.publish(flatNodes());
    await expect(first.rowOperations.remove([a])).rejects.toThrow(
      `stale row target "${a.row.id}"`,
    );
    expect(firstSource.removeNode).not.toHaveBeenCalled();

    const fresh = first.root.dataRowTarget(makeRowId(path, "a"))!;
    const result = await first.rowOperations.remove([fresh, fresh]);
    expect(result.kind).toBe("complete");
    expect(result.removed).toEqual([fresh]);
    expect(firstSource.removeNode).toHaveBeenCalledOnce();
    expect(firstSource.removeNode).toHaveBeenCalledWith("a");
  });

  it("reports a partial removal: every remove is made at once, deepest rows first, and a refused row comes back", async () => {
    const calls: string[] = [];
    const childAnswer = deferred<void>();
    const failed = new Error("banana delete failed");
    const rootSource = mutableSource(groupNodes(), {
      removeNode(rowKey) {
        calls.push(`root:${rowKey}`);
        throw new Error("fruit still has items");
      },
    });
    const childSource = mutableSource(itemNodes(), {
      removeNode(rowKey, api) {
        calls.push(`child:${rowKey}`);
        return childAnswer.promise.then(() => {
          if (rowKey === "banana") throw failed;
          api.setNodes(api.nodes().filter((node) => node.rowKey !== rowKey));
        });
      },
    });
    const runtime = createGridRuntime({
      schema: hierarchySchema,
      dataSource: hierarchyDataSource(rootSource, childSource),
      interaction: ROW_MULTISELECT_LIST,
    });
    const selected = selectedHierarchyTargets(runtime);
    const veg = makeRowId(rootPath("groups"), "veg");
    runtimeInternalsFor(runtime).cursorManager.moveRowCursorTo({
      path: selected.childPath,
      rowId: selected.banana,
    }, "take");
    const targets = runtime.rowOperations.selectedDataTargets();

    const removal = runtime.rowOperations.remove(targets);

    // The child level's removes go out first, as one commit; the master
    // row's waits for it. Every row leaves the view at once.
    expect(calls).toEqual(["child:apple", "child:banana"]);
    expect(childSource.commit).toHaveBeenCalledOnce();
    expect(rootSource.commit).not.toHaveBeenCalled();
    expect(
      runtime.root.displayedRows().rows.map(({ id }) => rowKeyOfRowId(id)),
    ).toEqual(["veg"]);
    expect(
      runtimeInternalsFor(runtime).cursorManager.currentRowCursor(),
    ).toEqual({ path: rootPath("groups"), rowId: veg });
    let settled = false;
    void removal.then(() => {
      settled = true;
    });
    await flushMicrotasks();
    expect(settled).toBe(false);

    childAnswer.resolve();
    const result = await removal;

    // Apple's remove was answered. Banana's refusal is replaced by the
    // remove of the row above it, which the server refused: both rows are
    // reported refused with its reason, and the master row comes back,
    // marked.
    expect(result).toMatchObject({
      kind: "partial",
      removed: [{ row: { id: selected.apple } }],
      refused: [
        { target: { row: { id: selected.banana } }, reason: "fruit still has items" },
        { target: { row: { id: selected.fruit } }, reason: "fruit still has items" },
      ],
      failed: { row: { id: selected.banana } },
    });
    expect(String((result as { error: unknown }).error)).toContain(
      "fruit still has items",
    );
    expect(calls).toEqual(["child:apple", "child:banana", "root:fruit"]);
    expect(
      runtime.root.displayedRows().rows.map(({ id }) => rowKeyOfRowId(id)),
    ).toEqual(["fruit", "veg"]);
    expect(runtime.root.data.state().snapshot.rowWrites?.get("fruit")).toEqual({
      kind: "rejected",
      reason: "fruit still has items",
    });
    expect(
      runtimeInternalsFor(runtime).cursorManager.currentRowCursor(),
    ).toEqual({ path: rootPath("groups"), rowId: veg });
    // A row that a remove didn't delete comes back as it was: the detail
    // level open under it opens again, with what the server holds (design
    // `closed-on-return`).
    expect(runtime.root.childLevels!.isExpanded(selected.fruit)).toBe(true);
    expect(
      runtime
        .level(selected.childPath)
        .displayedRows()
        .rows.map(({ id }) => rowKeyOfRowId(id)),
    ).toEqual(["banana"]);
  });

  it("completes removal child-first and prunes descendants before registry and source observers", async () => {
    const calls: string[] = [];
    const rootSource = mutableSource(groupNodes(), {
      removeNode(rowKey, api) {
        calls.push(`root:${rowKey}`);
        api.setNodes(api.nodes().filter((node) => node.rowKey !== rowKey));
      },
    });
    const childSource = mutableSource(itemNodes(), {
      removeNode(rowKey, api) {
        calls.push(`child:${rowKey}`);
        api.setNodes(api.nodes().filter((node) => node.rowKey !== rowKey));
      },
    });
    const runtime = createGridRuntime({
      schema: hierarchySchema,
      dataSource: hierarchyDataSource(rootSource, childSource),
      interaction: ROW_MULTISELECT_LIST,
    });
    const selected = selectedHierarchyTargets(runtime);
    const retainedLevel = runtime.level(selected.childPath);
    const retainedController = controllerFor(runtime, selected.childPath);
    const observations: Array<{
      readonly channel: "registry" | "source";
      readonly paths: readonly GridPath[];
      readonly expanded: boolean;
      readonly levelInactive: boolean;
      readonly controllerInactive: boolean;
    }> = [];

    function observe(channel: "registry" | "source"): void {
      let levelInactive = false;
      let controllerInactive = false;
      try {
        retainedLevel.displayedRows();
      } catch {
        levelInactive = true;
      }
      try {
        retainedController.getState();
      } catch {
        controllerInactive = true;
      }
      observations.push({
        channel,
        paths: runtime.registeredLevels().map(({ path }) => path),
        expanded: runtime.root.childLevels!.isExpanded(selected.fruit),
        levelInactive,
        controllerInactive,
      });
    }

    runtime.subscribeLevels(() => observe("registry"));
    runtime.root.data.subscribe(() => observe("source"));

    const rootFetches = rootSource.fetch.mock.calls.length;
    const result = await runtime.rowOperations.remove(
      runtime.rowOperations.selectedDataTargets(),
    );

    expect(result).toMatchObject({
      kind: "complete",
      removed: [
        { row: { id: selected.apple } },
        { row: { id: selected.banana } },
        { row: { id: selected.fruit } },
      ],
    });
    expect(calls).toEqual(["child:apple", "child:banana", "root:fruit"]);
    // Its child level is released at once. Listeners hear of the remove once
    // its step is done, when the row is out of view already, so it reads as
    // not expanded (the grid keeps its expansion while its own remove holds
    // it out of view, and drops it once the remove is answered).
    expect(observations).toEqual([
      {
        channel: "registry",
        paths: [rootPath("groups")],
        expanded: false,
        levelInactive: true,
        controllerInactive: true,
      },
      {
        channel: "source",
        paths: [rootPath("groups")],
        expanded: false,
        levelInactive: true,
        controllerInactive: true,
      },
    ]);
    // The runtime asks for no refetch: the data source fetches the root
    // level again once its writes are answered.
    expect(rootSource.fetch.mock.calls.length).toBeGreaterThan(rootFetches);
    expect(childSource.dispose).toHaveBeenCalledOnce();
    expect(() => runtime.level(selected.childPath)).toThrow(
      "Grid level is no longer registered.",
    );
  });

  it("keeps retained level, data, and controller facades inactive after the same path is registered again", async () => {
    const rootSource = mutableSource(groupNodes());
    const childSource = mutableSource(itemNodes());
    let childResolution = 0;
    const runtime = createGridRuntime({
      schema: hierarchySchema,
      dataSource: harnessDataSource(
        groupsPath,
        (path) => (path === groupsPath ? rootSource : childSource),
        {
          extendLevel: (path, source) => {
            if (path !== groupsPath) childResolution += 1;
            return source;
          },
        },
      ),
      interaction: ROW_MULTISELECT_LIST,
    });
    const fruit = makeRowId(groupsPath, "fruit");
    const itemsPath = childPath(groupsPath, "fruit", "items");
    runtime.root.childLevels!.expand(fruit);
    const oldLevel = runtime.level(itemsPath);
    const oldData = oldLevel.data;
    const oldController = controllerFor(runtime, itemsPath);
    const target = runtime.root.dataRowTarget(fruit)!;

    await runtime.rowOperations.remove([target]);
    // Another client makes the group again, with other items.
    childSource.setNodes([
      { rowKey: "cherry", levelName: "items", columns: { name: "Cherry" } },
    ]);
    rootSource.publish(groupNodes());
    runtime.root.childLevels!.expand(fruit);

    const currentLevel = runtime.level(itemsPath);
    const currentController = controllerFor(runtime, itemsPath);
    expect(childResolution).toBe(2);
    expect(currentLevel === oldLevel).toBe(false);
    expect(currentLevel.data === oldData).toBe(false);
    expect(currentController === oldController).toBe(false);
    expect(
      currentLevel
        .displayedRows()
        .rows.map((row) => (row.kind === "data" ? row.source.rowKey : row.id)),
    ).toEqual(["cherry"]);
    expect(() => oldLevel.displayedRows()).toThrow(
      "Grid level is no longer registered.",
    );
    expect(() => oldData.state()).toThrow(
      "Grid level is no longer registered.",
    );
    expect(() => oldController.getState()).toThrow(
      "Grid level is no longer registered.",
    );
  });

  // A controller's listeners belong to its level registration. After the
  // level unregisters, a held controller can still flush the effects it was
  // handed, which notifies the old effects store; a new registration of the
  // same path notifies its own stores. Neither reaches a listener subscribed
  // through the old registration.
  it("never notifies a controller listener from an old registration of the path", async () => {
    const editableHierarchy: GridSchema = {
      ...hierarchySchema,
      levels: {
        ...hierarchySchema.levels,
        items: {
          ...hierarchySchema.levels.items,
          columns: [
            {
              ...textColumn,
              edit: { editor: () => null, startsOn: ["enter" as const] },
            },
          ],
        },
      },
    };
    const rootSource = mutableSource(groupNodes());
    const runtime = createGridRuntime({
      schema: editableHierarchy,
      dataSource: harnessDataSource(groupsPath, (path) =>
        path === groupsPath ? rootSource : mutableSource(itemNodes()),
      ),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const internals = runtimeInternalsFor(runtime);
    const fruit = makeRowId(groupsPath, "fruit");
    const itemsPath = childPath(groupsPath, "fruit", "items");
    const apple = { rowId: makeRowId(itemsPath, "apple"), colId: "name" };
    const banana = { rowId: makeRowId(itemsPath, "banana"), colId: "name" };
    runtime.root.childLevels!.expand(fruit);
    const unregistered = () => {
      try {
        runtime.level(itemsPath);
        return false;
      } catch {
        return true;
      }
    };

    // Old listeners count what they see while the old level is live, and
    // anything at all after it unregisters.
    const oldController = controllerFor(runtime, itemsPath);
    const live = { state: 0, effects: 0 };
    const stale = { state: 0, effects: 0 };
    oldController.subscribe(() => {
      if (unregistered()) stale.state++;
      else live.state++;
    });
    oldController.effects.subscribe(() => {
      if (unregistered()) stale.effects++;
      else live.effects++;
    });
    // The path's old effects store, subscribed past the controller facade.
    let effectsAfterUnregister = 0;
    internals.controllerFor(itemsPath).effects.subscribe(() => {
      if (unregistered()) effectsAfterUnregister++;
    });

    internals.cursorManager.moveCellCursorTo(
      { path: itemsPath, ...apple },
      "take",
    );
    oldController.revealCell(banana);
    oldController.startEdit(apple, "enter");
    expect(oldController.getState().editing).not.toBeNull();
    expect(oldController.effects.getState().length).toBeGreaterThan(0);
    expect(live.state).toBeGreaterThan(0);
    expect(live.effects).toBeGreaterThan(0);

    await runtime.rowOperations.remove([runtime.root.dataRowTarget(fruit)!]);
    expect(unregistered()).toBe(true);
    // The renderer tearing down the old level runs the DOM work it was handed.
    oldController.flushEffects();
    expect(effectsAfterUnregister).toBe(1);

    rootSource.publish(groupNodes());
    runtime.root.childLevels!.expand(fruit);
    const currentController = controllerFor(runtime, itemsPath);
    const current = { state: 0, effects: 0 };
    currentController.subscribe(() => current.state++);
    currentController.effects.subscribe(() => current.effects++);
    internals.cursorManager.moveCellCursorTo(
      { path: itemsPath, ...banana },
      "take",
    );
    currentController.revealCell(apple);
    currentController.startEdit(banana, "enter");
    currentController.cancelEdit();
    currentController.flushEffects();

    expect(current.state).toBeGreaterThan(0);
    expect(current.effects).toBeGreaterThan(0);
    expect(stale).toEqual({ state: 0, effects: 0 });
  });

  // A store notifies its listeners in turn. When one listener unregisters
  // the level synchronously, the old registration's listeners after it in the
  // same turn must not hear the rest of it.
  it("silences old controller listeners when a listener unregisters the level mid-notification", () => {
    const rootSource = mutableSource(groupNodes());
    const runtime = createGridRuntime({
      schema: hierarchySchema,
      dataSource: harnessDataSource(groupsPath, (path) =>
        path === groupsPath ? rootSource : mutableSource(itemNodes()),
      ),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const internals = runtimeInternalsFor(runtime);
    const fruit = makeRowId(groupsPath, "fruit");
    const itemsPath = childPath(groupsPath, "fruit", "items");
    const apple = { rowId: makeRowId(itemsPath, "apple"), colId: "name" };
    runtime.root.childLevels!.expand(fruit);
    const unregistered = () => {
      try {
        runtime.level(itemsPath);
        return false;
      } catch {
        return true;
      }
    };

    const controller = controllerFor(runtime, itemsPath);
    let removedInside = false;
    controller.subscribe(() => {
      if (removedInside) return;
      removedInside = true;
      rootSource.publish(
        groupNodes().filter((node) => node.rowKey !== "fruit"),
      );
    });
    let stale = 0;
    for (let i = 0; i < 5; i++) {
      controller.subscribe(() => {
        if (unregistered()) stale++;
      });
    }

    internals.cursorManager.moveCellCursorTo(
      { path: itemsPath, ...apple },
      "take",
    );

    expect(removedInside).toBe(true);
    expect(unregistered()).toBe(true);
    expect(stale).toBe(0);
  });

  it("preserves a newer user cursor move while removal is in flight", async () => {
    const pending = deferred<void>();
    const source = mutableSource(flatNodes(), {
      removeNode: () => pending.promise,
    });
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: ROW_MULTISELECT_LIST,
    });
    const path = rootPath("rows");
    const a = makeRowId(path, "a");
    const b = makeRowId(path, "b");
    const c = makeRowId(path, "c");
    runtime.root.setRowSelection(new Set([b]));
    const cursors = runtimeInternalsFor(runtime).cursorManager;
    cursors.moveRowCursorTo({ path, rowId: b }, "take");

    const removal = runtime.rowOperations.remove(
      runtime.rowOperations.selectedDataTargets(),
    );
    expect(cursors.currentRowCursor()).toEqual({ path, rowId: c });

    cursors.moveRowCursorTo({ path, rowId: a }, "take");
    source.publish(source.nodes().filter((node) => node.rowKey !== "b"));
    pending.resolve();

    await expect(removal).resolves.toMatchObject({ kind: "complete" });
    expect(cursors.currentRowCursor()).toEqual({ path, rowId: a });
  });

  // The cells drawn as selected, with the cursor cell, form a rectangle: the
  // removal's continuation is a plain cursor move, so the range goes with it
  // at once, as it does on a source that removes synchronously (bug 45).
  it("drops a cell range with the cursor when a pending removal moves the cursor off its row", async () => {
    const pending = deferred<void>();
    const source = mutableSource(flatNodes(), {
      removeNode: () => pending.promise,
    });
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const path = rootPath("rows");
    const a = makeRowId(path, "a");
    const b = makeRowId(path, "b");
    const c = makeRowId(path, "c");
    const cursors = runtimeInternalsFor(runtime).cursorManager;
    cursors.moveCellCursorTo({ path, rowId: a, colId: "name" }, "take");
    cursors.extendCellSelectionTo({ path, rowId: b, colId: "name" }, "take");

    const removal = runtime.root.removeRow("b");
    expect(cursors.currentCellCursor()).toEqual({ path, rowId: c, colId: "name" });
    expect(controllerFor(runtime, path).getState().cellSelection).toBeNull();

    source.publish(source.nodes().filter((node) => node.rowKey !== "b"));
    pending.resolve();
    await removal;
    expect(cursors.currentCellCursor()).toEqual({ path, rowId: c, colId: "name" });
    expect(controllerFor(runtime, path).getState().cellSelection).toBeNull();
  });

  it("keeps a cell range when a pending removal leaves the cursor's row", async () => {
    const pending = deferred<void>();
    const source = mutableSource(flatNodes(), {
      removeNode: () => pending.promise,
    });
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const path = rootPath("rows");
    const a = makeRowId(path, "a");
    const b = makeRowId(path, "b");
    const cursors = runtimeInternalsFor(runtime).cursorManager;
    cursors.moveCellCursorTo({ path, rowId: a, colId: "name" }, "take");
    cursors.extendCellSelectionTo({ path, rowId: b, colId: "name" }, "take");

    const removal = runtime.root.removeRow("c");
    expect(cursors.currentCellCursor()).toEqual({ path, rowId: b, colId: "name" });
    expect(controllerFor(runtime, path).getState().cellSelection).toEqual({
      anchor: { rowId: a, colId: "name" },
      head: { rowId: b, colId: "name" },
    });

    source.publish(source.nodes().filter((node) => node.rowKey !== "c"));
    pending.resolve();
    await removal;
    expect(controllerFor(runtime, path).getState().cellSelection).toEqual({
      anchor: { rowId: a, colId: "name" },
      head: { rowId: b, colId: "name" },
    });
  });

  // A range with an end on a row being removed goes when the removal starts,
  // as it does on a source that removes synchronously, even though the
  // cursor stays where it is.
  it("drops a cell range anchored on a row a pending removal takes while the cursor stays", async () => {
    const pending = deferred<void>();
    const source = mutableSource(flatNodes(), {
      removeNode: () => pending.promise,
    });
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const path = rootPath("rows");
    const a = makeRowId(path, "a");
    const b = makeRowId(path, "b");
    const cursors = runtimeInternalsFor(runtime).cursorManager;
    cursors.moveCellCursorTo({ path, rowId: a, colId: "name" }, "take");
    cursors.extendCellSelectionTo({ path, rowId: b, colId: "name" }, "take");

    const removal = runtime.root.removeRow("a");
    expect(cursors.currentCellCursor()).toEqual({ path, rowId: b, colId: "name" });
    expect(controllerFor(runtime, path).getState().cellSelection).toBeNull();

    source.publish(source.nodes().filter((node) => node.rowKey !== "a"));
    pending.resolve();
    await removal;
    expect(controllerFor(runtime, path).getState().cellSelection).toBeNull();
  });

  // Clearing the cell cursor is a cursor move: the level it leaves keeps no
  // range, so no range is left without its cursor cell.
  it("drops the cell range of the level the cursor leaves when the cursor is cleared", () => {
    const source = mutableSource(flatNodes());
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    });
    const path = rootPath("rows");
    const cursors = runtimeInternalsFor(runtime).cursorManager;
    cursors.moveCellCursorTo({ path, rowId: makeRowId(path, "a"), colId: "name" }, "take");
    cursors.extendCellSelectionTo({ path, rowId: makeRowId(path, "b"), colId: "name" }, "take");

    cursors.clearCellCursor();
    expect(cursors.currentCellCursor()).toBeNull();
    expect(controllerFor(runtime, path).getState().cellSelection).toBeNull();
  });

  it("rejects a mismatched create levelName before source or event effects", async () => {
    const source = mutableSource(flatNodes());
    const saved = vi.fn();
    const failed = vi.fn();
    const sourceObserver = vi.fn();
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      on: { saved, failed },
    });
    runtime.root.data.subscribe(sourceObserver);

    await expect(
      runtime.root.createRow({
        rowKey: "wrong",
        levelName: "other-level",
        columns: { name: "Wrong" },
      }),
    ).rejects.toThrow(
      'node levelName "other-level" does not match level "rows"',
    );

    expect(source.commit).not.toHaveBeenCalled();
    expect(sourceObserver).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(
      runtime.root.displayedRows().rows.map(({ id }) => rowKeyOfRowId(id)),
    ).toEqual(["a", "b", "c"]);
  });

  it("deduplicates a pending loaded-row boundary and lets only the latest origin land", async () => {
    const source = mutableSource(flatNodes());
    const firstLoad = deferred<SourceLoadResult>();
    const secondLoad = deferred<SourceLoadResult>();
    const loads = [firstLoad, secondLoad] as const;
    let loadIndex = 0;
    const onLoadedRowsBoundary = vi.fn(() => loads[loadIndex++].promise);
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: ROW_MULTISELECT_LIST,
      onLoadedRowsBoundary,
    });
    const path = rootPath("rows");
    const a = makeRowId(path, "a");
    const b = makeRowId(path, "b");
    const cursors = runtimeInternalsFor(runtime).cursorManager;
    const request = runtimeInternalsFor(runtime).requestLoadedRowsBoundary;
    const firstEvent: LoadedRowsBoundaryEvent = {
      kind: "row",
      loadPath: path,
      direction: "after",
      origin: { path, rowId: b },
      extend: false,
    };
    cursors.moveRowCursorTo(firstEvent.origin, "take");

    expect(request(firstEvent)).toBe(true);
    expect(request(firstEvent)).toBe(true);
    expect(onLoadedRowsBoundary).toHaveBeenCalledOnce();

    const secondEvent: LoadedRowsBoundaryEvent = {
      ...firstEvent,
      origin: { path, rowId: a },
    };
    cursors.moveRowCursorTo(secondEvent.origin, "take");
    expect(request(secondEvent)).toBe(true);
    expect(onLoadedRowsBoundary).toHaveBeenCalledTimes(2);

    firstLoad.resolve(readyLoadResult(source));
    await flushMicrotasks();
    expect(cursors.currentRowCursor()).toEqual(secondEvent.origin);

    source.publish([
      { rowKey: "next", levelName: "rows", columns: { name: "Next" } },
    ]);
    expect(cursors.currentRowCursor()).toEqual({
      path,
      rowId: makeRowId(path, "next"),
    });

    secondLoad.resolve(readyLoadResult(source));
    await flushMicrotasks();
    expect(cursors.currentRowCursor()).toEqual({
      path,
      rowId: makeRowId(path, "next"),
    });
  });

  // Runtime README, "Loaded boundaries": the load's own ready result lands
  // the cursor. A ready snapshot published while the load waits (a host
  // write, a filter) is not that result (bug 41, race R11).
  it("lands a pending loaded-row boundary only on its own result, not on another ready snapshot", async () => {
    const source = mutableSource(flatNodes());
    const load = deferred<SourceLoadResult>();
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      onLoadedRowsBoundary: () => load.promise,
    });
    const path = rootPath("rows");
    const origin = { path, rowId: makeRowId(path, "c"), colId: "name" };
    const cursors = runtimeInternalsFor(runtime).cursorManager;
    cursors.moveCellCursorTo(origin, "take");

    expect(
      runtimeInternalsFor(runtime).requestLoadedRowsBoundary({
        kind: "cell",
        loadPath: path,
        direction: "after",
        origin,
        colPolicy: "preserve",
        extend: false,
      }),
    ).toBe(true);

    source.publish(
      source
        .nodes()
        .map((node) =>
          node.rowKey === "a"
            ? { ...node, columns: { name: "Alpha 2" } }
            : node,
        ),
    );
    await flushMicrotasks();
    expect(cursors.currentCellCursor()).toEqual(origin);

    source.publish([
      { rowKey: "d", levelName: "rows", columns: { name: "Delta" } },
      { rowKey: "e", levelName: "rows", columns: { name: "Epsilon" } },
    ]);
    load.resolve(readyLoadResult(source));
    await flushMicrotasks();
    expect(cursors.currentCellCursor()).toEqual({
      path,
      rowId: makeRowId(path, "d"),
      colId: "name",
    });
  });

  it("clears and reports a rejected loaded-row boundary without a later unrelated landing", async () => {
    const source = mutableSource(flatNodes());
    const load = deferred<SourceLoadResult>();
    const report = vi.fn();
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: ROW_MULTISELECT_LIST,
      onLoadedRowsBoundary: () => load.promise,
      onObserverError: report,
    });
    const path = rootPath("rows");
    const b = makeRowId(path, "b");
    const origin = { path, rowId: b };
    const cursors = runtimeInternalsFor(runtime).cursorManager;
    cursors.moveRowCursorTo(origin, "take");

    expect(
      runtimeInternalsFor(runtime).requestLoadedRowsBoundary({
        kind: "row",
        loadPath: path,
        direction: "after",
        origin,
        extend: false,
      }),
    ).toBe(true);

    const rejection = new Error("page load rejected");
    load.reject(rejection);
    await flushMicrotasks();
    expect(report).toHaveBeenCalledWith(rejection);
    expect(cursors.currentRowCursor()).toEqual(origin);

    source.publish([
      ...flatNodes(),
      { rowKey: "later", levelName: "rows", columns: { name: "Later" } },
    ]);
    expect(cursors.currentRowCursor()).toEqual(origin);
  });

  it("isolates throwing event, source, displayed-row, draft, registry, and controller observers", () => {
    const report = vi.fn();
    const source = mutableSource(flatNodes());
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      phantomRows: {},
      onObserverError: report,
    });
    const path = rootPath("rows");
    const a = makeRowId(path, "a");
    const errors = {
      event: new Error("event observer"),
      source: new Error("source observer"),
      displayed: new Error("displayed-row observer"),
      draft: new Error("draft observer"),
      registry: new Error("registry observer"),
      controller: new Error("controller observer"),
    };
    const later = {
      event: vi.fn(),
      source: vi.fn(),
      displayed: vi.fn(),
      draft: vi.fn(),
      registry: vi.fn(),
      controller: vi.fn(),
    };

    // The write below is answered in its own task: `saved` fires for it.
    runtime.on("saved", () => {
      throw errors.event;
    });
    runtime.on("saved", later.event);
    runtime.root.data.subscribe(() => {
      throw errors.source;
    });
    runtime.root.data.subscribe(later.source);
    runtime.root.subscribeDisplayedRow(a, () => {
      throw errors.displayed;
    });
    runtime.root.subscribeDisplayedRow(a, later.displayed);
    runtime.root.drafts.subscribe(() => {
      throw errors.draft;
    });
    runtime.root.drafts.subscribe(later.draft);
    controllerFor(runtime, path).subscribe(() => {
      throw errors.controller;
    });
    controllerFor(runtime, path).subscribe(later.controller);

    expect(() => runtime.root.selectRow(a)).not.toThrow();
    expect(() =>
      runtime.root.writeCell({ rowId: a, colId: "name" }, "Alpha updated"),
    ).not.toThrow();
    expect(() =>
      runtime.root.drafts.add("draft", { name: "Draft" }),
    ).not.toThrow();

    const rootSource = mutableSource(groupNodes());
    const childSource = mutableSource(itemNodes());
    const hierarchical = createGridRuntime({
      schema: hierarchySchema,
      dataSource: hierarchyDataSource(rootSource, childSource),
      onObserverError: report,
    });
    hierarchical.subscribeLevels(() => {
      throw errors.registry;
    });
    hierarchical.subscribeLevels(later.registry);
    expect(() =>
      hierarchical.root.childLevels!.expand(
        makeRowId(rootPath("groups"), "fruit"),
      ),
    ).not.toThrow();

    expect(later.event).toHaveBeenCalledOnce();
    // The level's data publishes for the write, and again for the draft,
    // which is a write in the data source's log.
    expect(later.source).toHaveBeenCalledTimes(2);
    expect(later.displayed).toHaveBeenCalledOnce();
    expect(later.draft).toHaveBeenCalledOnce();
    expect(later.registry).toHaveBeenCalledOnce();
    expect(later.controller).toHaveBeenCalledOnce();
    expect(report.mock.calls.map(([error]) => error)).toEqual(
      expect.arrayContaining(Object.values(errors)),
    );
    // One report per call of a throwing observer, each paired with a later
    // observer that was still called.
    const laterCalls = Object.values(later).reduce(
      (sum, fn) => sum + fn.mock.calls.length,
      0,
    );
    expect(report).toHaveBeenCalledTimes(laterCalls);
  });

  it("keeps duplicate runtime observer registrations independent with idempotent unsubscribe", () => {
    const source = mutableSource(flatNodes());
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(source),
    });
    const path = rootPath("rows");
    const callback = vi.fn();
    const unsubscribeFirst = runtime.root.data.subscribe(callback);
    const unsubscribeSecond = runtime.root.data.subscribe(callback);

    runtime.root.writeCell(
      { rowId: makeRowId(path, "a"), colId: "name" },
      "First",
    );
    expect(callback).toHaveBeenCalledTimes(2);

    unsubscribeFirst();
    unsubscribeFirst();
    runtime.root.writeCell(
      { rowId: makeRowId(path, "a"), colId: "name" },
      "Second",
    );
    expect(callback).toHaveBeenCalledTimes(3);

    unsubscribeSecond();
    unsubscribeSecond();
    runtime.root.writeCell(
      { rowId: makeRowId(path, "a"), colId: "name" },
      "Third",
    );
    expect(callback).toHaveBeenCalledTimes(3);
  });

  // Closing drops what isn't sent, rejects every write promise left at
  // once, and releases the data source without waiting for the answer.
  it("rejects an in-flight draft save at disposal, suppresses events, and releases dependencies once without waiting", async () => {
    const created = deferred<TreeNode>();
    const source = mutableSource(flatNodes(), {
      createNode: () => created.promise,
    });
    const sourceDisposeFailure = new Error("source dispose failed");
    const dataSourceDispose = vi.fn();
    const saved = vi.fn();
    const failed = vi.fn();
    const report = vi.fn();
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: harnessDataSource(flatPath, () => source, {
        dispose: dataSourceDispose,
        extendLevel: (_path, level) => ({
          ...level,
          dispose() {
            level.dispose();
            throw sourceDisposeFailure;
          },
        }),
      }),
      phantomRows: {},
      on: { saved, failed },
      onObserverError: report,
    });
    runtime.root.drafts.add("draft", { name: "Draft" });
    const draftObserver = vi.fn();
    runtime.root.drafts.subscribe(draftObserver);

    const commit = runtime.root.drafts.commit("draft");
    commit.catch(() => {});
    expect(source.createNode).toHaveBeenCalledOnce();
    expect(draftObserver).toHaveBeenCalledOnce();
    draftObserver.mockClear();
    runtime.dispose();
    runtime.dispose();

    await expect(commit).rejects.toBeInstanceOf(DataSourceClosedError);
    expect(source.dispose).toHaveBeenCalledOnce();
    expect(dataSourceDispose).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(sourceDisposeFailure);

    created.resolve({
      rowKey: "created",
      levelName: "rows",
      columns: { name: "Created" },
    });
    await flushMicrotasks();

    expect(saved).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(draftObserver).not.toHaveBeenCalled();
    runtime.dispose();
    expect(source.dispose).toHaveBeenCalledOnce();
    expect(dataSourceDispose).toHaveBeenCalledOnce();
  });

  it("rejects an in-flight removal of an expanded parent at disposal without reporting an observer error", async () => {
    const removed = deferred<void>();
    const rootSource = mutableSource(groupNodes(), {
      removeNode: (rowKey, api) =>
        removed.promise.then(() =>
          api.setNodes(api.nodes().filter((node) => node.rowKey !== rowKey)),
        ),
    });
    const childSource = mutableSource(itemNodes());
    const report = vi.fn();
    const runtime = createGridRuntime({
      schema: hierarchySchema,
      dataSource: hierarchyDataSource(rootSource, childSource),
      onObserverError: report,
    });
    runtime.root.childLevels!.expand(makeRowId(rootPath("groups"), "fruit"));
    expect(runtime.registeredLevels()).toHaveLength(2);

    const removal = runtime.root.removeRow("fruit");
    runtime.dispose();
    await expect(removal).rejects.toBeInstanceOf(DataSourceClosedError);
    removed.resolve();
    await flushMicrotasks();

    expect(report).not.toHaveBeenCalled();
    expect(childSource.dispose).toHaveBeenCalledOnce();
    expect(rootSource.dispose).toHaveBeenCalledOnce();
  });

  it("delivers nothing to a level's data listeners after disposal while a fetch and a write settle", async () => {
    const refetched = deferred<void>();
    const answered = deferred<void>();
    let fetching = false;
    const root = mutableSource(flatNodes(), {
      fetch: async (api) => {
        if (fetching) await refetched.promise;
        return { nodes: api.nodes() };
      },
      removeNode: () => answered.promise,
    });
    const report = vi.fn();
    const saved = vi.fn();
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(root),
      onObserverError: report,
      on: { saved },
    });
    await flushMicrotasks();
    const listener = vi.fn();
    runtime.root.data.subscribe(listener);

    fetching = true;
    const refetch = runtime.root.data.query!.refetch!();
    const removal = runtime.root.removeRow("a").catch(() => {});
    listener.mockClear();
    runtime.dispose();
    answered.resolve();
    refetched.resolve();
    await refetch;
    await removal;
    await flushMicrotasks();

    expect(listener).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    expect(root.dispose).toHaveBeenCalledOnce();
  });

  it("unwinds every acquired dependency when root registration fails", () => {
    const root = mutableSource(flatNodes());
    const failure = new Error("root subscription failed");
    const dataSourceDispose = vi.fn();

    expect(() =>
      createGridRuntime({
        schema: flatSchema,
        dataSource: harnessDataSource(flatPath, () => root, {
          dispose: dataSourceDispose,
          extendLevel: (_path, source) => ({
            ...source,
            subscribe: () => {
              throw failure;
            },
          }),
        }),
      }),
    ).toThrow(failure);

    expect(root.dispose).toHaveBeenCalledOnce();
    expect(dataSourceDispose).toHaveBeenCalledOnce();
  });

  it("rolls back sibling child registrations when one child factory fails", () => {
    const schema: GridSchema = {
      rootLevel: "groups",
      levels: {
        groups: {
          ...hierarchySchema.levels.groups,
          childLevels: ["items", "notes"],
        },
        items: hierarchySchema.levels.items,
        notes: {
          ...hierarchySchema.levels.items,
          name: "notes",
        },
      },
    };
    const root = mutableSource(groupNodes());
    const items = mutableSource(itemNodes());
    const notes = mutableSource([]);
    const failure = new Error("notes source failed");
    const cleanupFailure = new Error("items dispose failed");
    const report = vi.fn();
    const resolved: string[] = [];
    const runtime = createGridRuntime({
      schema,
      dataSource: harnessDataSource(
        groupsPath,
        (path) =>
          path === groupsPath
            ? root
            : trailingEdge(path)!.childLevelName === "items"
              ? items
              : notes,
        {
          extendLevel: (path, source) => {
            if (path === groupsPath) return source;
            const { childLevelName } = trailingEdge(path)!;
            resolved.push(childLevelName);
            if (childLevelName !== "items") {
              // The factory fails, releasing what it built.
              source.dispose();
              throw failure;
            }
            return {
              ...source,
              dispose() {
                source.dispose();
                throw cleanupFailure;
              },
            };
          },
        },
      ),
      onObserverError: report,
    });
    const fruit = makeRowId(rootPath("groups"), "fruit");

    expect(() => runtime.root.childLevels!.expand(fruit)).toThrow(failure);
    expect(resolved).toEqual(["items", "notes"]);
    expect(runtime.root.childLevels!.isExpanded(fruit)).toBe(false);
    expect(runtime.registeredLevels().map(({ path }) => path)).toEqual([
      rootPath("groups"),
    ]);
    expect(items.dispose).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(cleanupFailure);
  });

  it("installs a source entry before a synchronous subscription notification", () => {
    const root = mutableSource(flatNodes());
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: harnessDataSource(flatPath, () => root, {
        extendLevel: (_path, source) => ({
          ...source,
          subscribe(listener) {
            const unsubscribe = source.subscribe(listener);
            listener();
            return unsubscribe;
          },
        }),
      }),
    });

    expect(runtime.root.displayedRows().rows).toHaveLength(3);
    runtime.dispose();
  });

  it("releases dependencies at disposal without waiting for concurrent commands, rejecting each", async () => {
    const first = deferred<TreeNode>();
    const second = deferred<TreeNode>();
    const pending = [first, second];
    const root = mutableSource(flatNodes(), {
      createNode: () => {
        const operation = pending.shift();
        if (!operation) throw new Error("Unexpected create command.");
        return operation.promise;
      },
    });
    const dataSourceDispose = vi.fn();
    const runtime = createGridRuntime({
      schema: flatSchema,
      dataSource: dataSourceWithRoot(root, dataSourceDispose),
    });
    runtime.root.drafts.add("draft-1", { name: "One" });
    runtime.root.drafts.add("draft-2", { name: "Two" });
    const firstCommit = runtime.root.drafts.commit("draft-1");
    const secondCommit = runtime.root.drafts.commit("draft-2");
    firstCommit.catch(() => {});
    secondCommit.catch(() => {});
    // One commit at a time: the second insert waits behind the first.
    expect(root.createNode).toHaveBeenCalledOnce();

    runtime.dispose();
    expect(root.dispose).toHaveBeenCalledOnce();
    expect(dataSourceDispose).toHaveBeenCalledOnce();
    await expect(firstCommit).rejects.toBeInstanceOf(DataSourceClosedError);
    await expect(secondCommit).rejects.toBeInstanceOf(DataSourceClosedError);

    // The answer to the request that was out changes nothing; the unsent
    // insert was dropped.
    first.resolve({ rowKey: "saved-1", levelName: "rows", columns: {} });
    await flushMicrotasks();
    expect(root.createNode).toHaveBeenCalledOnce();
    expect(root.dispose).toHaveBeenCalledOnce();
    expect(dataSourceDispose).toHaveBeenCalledOnce();
  });
});
