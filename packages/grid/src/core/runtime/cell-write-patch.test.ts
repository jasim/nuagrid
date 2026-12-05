// A cell write on an in-memory level patches each layer it passes through
// (source shaping, the source registry, displayed-row derivation) instead of
// rebuilding the level; see `data-sources/nodes-change.ts`. These tests hold
// the patched result to the full one: after every write, the displayed rows
// equal those of a fresh runtime built over the same data, and rows the write
// did not touch keep their objects.

import { describe, expect, it } from "vitest";
import { createGridRuntime, type GridRuntime } from "./runtime";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import type { InMemoryLevelOpts } from "../data-sources/memory/in-memory-grid-source";
import type {
  InMemoryAggregator,
  InMemoryLevelSource,
} from "../data-sources/memory/in-memory-level-source";
import type {
  CellEdit,
  GridDataSource,
  LevelDataSource,
  LevelSourceState,
  LevelWrites,
} from "../data-sources/types";
import {
  childPath,
  makeLevelRowId,
  makeRowId,
  rootPath,
} from "../types/identity";
import type {
  DisplayedRowSequence,
  DisplayedRows,
  TreeNode,
} from "../types/level-row";
import type { ColumnSchema, GridSchema } from "../types/schema";
import type { RowPredicate } from "../pipeline/types";
import { displayedRowById } from "../types/level-row";

const compareNumbers = (a: unknown, b: unknown) =>
  (Number(a) || 0) - (Number(b) || 0);

const columns: ColumnSchema[] = ["qty", "price", "note"].map((id) => ({
  id,
  name: id,
  renderCell: ({ value }) => String(value ?? ""),
  compare: compareNumbers,
}));

const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      columns,
      rowHeaderColumn: "none",
      options: { allowPhantoms: true },
      childLevels: ["parts"],
    },
    parts: {
      name: "parts",
      columns,
      rowHeaderColumn: "none",
      options: { allowPhantoms: true },
      childLevels: [],
    },
  },
};

const root = rootPath("items");

// A seeded generator, so a failure replays.
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Rows with few distinct values, so sorts have ties; every seventh row has a
// rollup, every eleventh is a subtotal, and the first rows have child parts.
function seedTree(count: number): TreeNode[] {
  return Array.from({ length: count }, (_, i): TreeNode => ({
    rowKey: `r${i}`,
    levelName: "items",
    columns: { qty: i % 5, price: (i * 3) % 7, note: i },
    ...(i % 7 === 3 ? { rollup: { qty: i } } : {}),
    ...(i % 11 === 5 ? { kind: "subtotal" as const } : {}),
    ...(i < 3
      ? {
          children: {
            parts: [0, 1, 2].map((j) => ({
              rowKey: `p${j}`,
              levelName: "parts",
              columns: { qty: j, price: j, note: j },
            })),
          },
        }
      : {}),
  }));
}

type Config = {
  readonly name: string;
  // False when every write gives every row a new node, as an aggregator's
  // rollups do, so no row keeps its object.
  readonly keepsRowObjects?: false;
  readonly items: Omit<InMemoryLevelOpts, "sortMode" | "filterMode" | "paginationMode"> &
    Partial<Pick<InMemoryLevelOpts, "sortMode" | "filterMode" | "paginationMode">>;
};

const qtyBelow3: RowPredicate = (row) => Number(row.qty) < 3;

// A rollup per row from its own cells, and a footer that sums every row.
const summing: InMemoryAggregator = (nodes) => ({
  perRowRollup: new Map(
    nodes.map((node) => [node.rowKey, { price: Number(node.columns.qty) * 2 }]),
  ),
  footerRows: [
    {
      rowKey: "sum",
      columns: {
        qty: nodes.reduce((sum, node) => sum + Number(node.columns.qty), 0),
      },
    },
  ],
});

const configs: Config[] = [
  { name: "unshaped", items: {} },
  {
    name: "sorted by qty",
    items: { sortMode: "client", initialSort: [{ colId: "qty", direction: "asc" }] },
  },
  {
    name: "sorted by qty then price, descending",
    items: {
      sortMode: "client",
      initialSort: [
        { colId: "qty", direction: "desc" },
        { colId: "price", direction: "asc" },
      ],
    },
  },
  {
    name: "filtered to qty < 3",
    items: {
      filterMode: "client",
      initialFilter: "on",
      compileFilter: (filter) => (filter ? qtyBelow3 : undefined),
    },
  },
  {
    name: "sorted, filtered and paged",
    items: {
      sortMode: "client",
      initialSort: [{ colId: "price", direction: "asc" }],
      filterMode: "client",
      initialFilter: "on",
      compileFilter: (filter) => (filter ? qtyBelow3 : undefined),
      paginationMode: "client",
      initialPage: 1,
      initialPageSize: 10,
    },
  },
  {
    name: "with footer rows",
    items: { footerRows: [{ rowKey: "total", columns: { qty: "Σ" } }] },
  },
  {
    name: "with an aggregator, sorted",
    keepsRowObjects: false,
    items: {
      aggregator: summing,
      sortMode: "client",
      initialSort: [{ colId: "qty", direction: "asc" }],
    },
  },
];

function runtimeOver(
  tree: readonly TreeNode[],
  config: Config,
  // Receives the root level source the runtime reads.
  onRootSource?: (source: LevelDataSource) => void,
): GridRuntime {
  const level = (opts: Config["items"]): InMemoryLevelOpts => ({
    sortMode: "none",
    filterMode: "none",
    paginationMode: "none",
    ...opts,
  });
  const dataSource = inMemoryGridDataSource({
    schema,
    tree,
    levels: { items: level(config.items), parts: level({}) },
  });
  return createGridRuntime({
    schema,
    dataSource: {
      ...dataSource,
      rootSource: () => {
        const source = dataSource.rootSource();
        onRootSource?.(source);
        return source;
      },
    },
  });
}

// What a displayed row shows, without its object identity.
function shown(runtime: GridRuntime, path = root) {
  return runtime
    .level(path)
    .displayedRows()
    .rows.map((row) => ({ id: row.id, kind: row.kind, columns: row.columns }));
}

// The writes of a level source written outside this package that takes
// cell edits only.
function editsOnly(edit: (edits: readonly CellEdit[]) => void): LevelWrites {
  return {
    edit,
    remove: () => Promise.reject(new Error("not used")),
    addDraft: () => {
      throw new Error("not used");
    },
    saveDraft: () => Promise.reject(new Error("not used")),
    discardDraft: () => {},
    retry: () => {},
    keepServerValue: () => {},
    editorOpen: () => {},
    canAppendRow: () => false,
  };
}

describe("a cell write patches the level it changes", () => {
  for (const config of configs) {
    it(`matches a full derivation: ${config.name}`, () => {
      const next = random(config.name.length);
      const model = seedTree(60);
      const runtime = runtimeOver(model, config);
      // Each write is answered in the task it is made in.
      const saved: unknown[] = [];
      runtime.on("saved", (event) => saved.push(event));

      for (let step = 0; step < 80; step++) {
        const before = runtime.root.displayedRows();
        const dataRows = before.rows.filter((row) => row.kind === "data");
        const row = dataRows[Math.floor(next() * dataRows.length)];
        const colId = columns[Math.floor(next() * columns.length)].id;
        const value = Math.floor(next() * 6);
        runtime.root.writeCell({ rowId: row.id, colId }, value);

        const key = row.source.rowKey;
        const index = model.findIndex((node) => node.rowKey === key);
        model[index] = {
          ...model[index],
          columns: { ...model[index].columns, [colId]: value },
        };
        const fresh = runtimeOver(model, config);
        expect(shown(runtime)).toEqual(shown(fresh));
        fresh.dispose();

        // Rows the write did not reach keep their objects when they stay put.
        if (config.keepsRowObjects === false) continue;
        const after = runtime.root.displayedRows();
        for (const prior of before.rows) {
          // Footers may sum the written row.
          if (
            prior.kind === "phantom" ||
            prior.kind === "footer" ||
            prior.kind === "group"
          ) {
            continue;
          }
          if (prior.source.rowKey === key) continue;
          if (after.rowIndexById.get(prior.id) !== before.rowIndexById.get(prior.id)) {
            continue;
          }
          expect(displayedRowById(after, prior.id)).toBe(prior);
        }
      }
      expect(saved).toHaveLength(80);
      runtime.dispose();
    });
  }

  it("keeps child levels and their writes", () => {
    const model = seedTree(10);
    const runtime = runtimeOver(model, configs[0]);
    const first = makeRowId(root, "r0");
    runtime.root.childLevels!.expand(first);
    runtime.root.writeCell({ rowId: first, colId: "qty" }, 4);
    const parts = childPath(root, "r0", "parts");
    const level = runtime.level(parts);
    level.writeCell({ rowId: makeRowId(parts, "p1"), colId: "price" }, 9);
    expect(displayedRowById(level.displayedRows(), makeRowId(parts, "p1"))?.columns.price).toBe(9);
    expect(displayedRowById(runtime.root.displayedRows(), first)?.columns.qty).toBe(4);
    runtime.dispose();
  });

  it("matches a full derivation after one write to several rows", () => {
    const model = seedTree(30);
    for (const config of configs) {
      let source: LevelDataSource | undefined;
      const runtime = runtimeOver(model, config, (s) => (source = s));
      // Three rows the level shows; the first written twice in one cell.
      const [a, b, c] = runtime.root
        .displayedRows()
        .rows.filter((row) => row.kind === "data")
        .map((row) => row.source.rowKey);
      const changes = [
        { rowKey: a, colId: "qty", value: 4 },
        { rowKey: b, colId: "price", value: 0 },
        { rowKey: a, colId: "price", value: 6 },
        { rowKey: a, colId: "qty", value: 1 },
        { rowKey: c, colId: "qty", value: 0 },
      ];
      source!.write!.edit(changes);
      const written = model.map((node) => {
        let columns = node.columns;
        for (const c of changes) {
          if (c.rowKey === node.rowKey) columns = { ...columns, [c.colId]: c.value };
        }
        return columns === node.columns ? node : { ...node, columns };
      });
      const fresh = runtimeOver(written, config);
      expect(shown(runtime), config.name).toEqual(shown(fresh));
      fresh.dispose();
      runtime.dispose();
    }
  });

  it("matches a full derivation on a tree level", () => {
    const treeSchema: GridSchema = {
      rootLevel: "items",
      levels: {
        items: {
          name: "items",
          columns: [...columns, { ...columns[0], id: "parent", name: "parent" }],
          rowHeaderColumn: "none",
          options: {},
          childLevels: [],
          tree: { parentKeyField: "parent" },
        },
      },
    };
    const model: TreeNode[] = Array.from({ length: 12 }, (_, i) => ({
      rowKey: `t${i}`,
      levelName: "items",
      columns: { qty: i % 4, price: i, note: i, parent: i < 3 ? null : `t${i % 3}` },
    }));
    const over = (tree: readonly TreeNode[]) =>
      createGridRuntime({
        schema: treeSchema,
        dataSource: inMemoryGridDataSource({
          schema: treeSchema,
          tree,
          levels: {
            items: { sortMode: "none", filterMode: "none", paginationMode: "none" },
          },
        }),
      });
    const runtime = over(model);
    const writes: [index: number, colId: string, value: unknown][] = [
      [4, "qty", 9],
      [5, "parent", "t4"],
      [7, "parent", null],
      [1, "note", "x"],
    ];
    for (const [index, colId, value] of writes) {
      runtime.root.writeCell(
        { rowId: makeRowId(root, model[index].rowKey), colId },
        value,
      );
      model[index] = {
        ...model[index],
        columns: { ...model[index].columns, [colId]: value },
      };
      const fresh = over(model);
      expect(shown(runtime)).toEqual(shown(fresh));
      fresh.dispose();
    }
    runtime.dispose();
  });

  it("retries a child level that failed to register when another row is written", () => {
    const expandedSchema: GridSchema = {
      ...schema,
      levels: {
        ...schema.levels,
        items: { ...schema.levels.items, defaultExpanded: true },
      },
    };
    const inner = inMemoryGridDataSource({
      schema: expandedSchema,
      tree: seedTree(3),
      levels: {
        items: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        parts: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    });
    let failing = true;
    const dataSource: GridDataSource = {
      ...inner,
      resolveChild: (parentPath, parentRowKey, childLevelName) => {
        if (parentRowKey === "r1" && failing) throw new Error("unavailable");
        return inner.resolveChild(parentPath, parentRowKey, childLevelName);
      },
    };
    const errors: unknown[] = [];
    const runtime = createGridRuntime({
      schema: expandedSchema,
      dataSource,
      onObserverError: (error) => errors.push(error),
    });
    const r1Parts = childPath(root, "r1", "parts");
    const registered = () =>
      runtime.registeredLevels().some((level) => level.path === r1Parts);
    expect(errors).not.toHaveLength(0);
    expect(registered()).toBe(false);

    failing = false;
    runtime.root.writeCell({ rowId: makeRowId(root, "r0"), colId: "qty" }, 4);
    expect(registered()).toBe(true);
    runtime.dispose();
  });

  it("writes one row of a 100,000-row level in time that does not grow with the level", () => {
    const tree: TreeNode[] = Array.from({ length: 100_000 }, (_, i) => ({
      rowKey: String(i),
      levelName: "items",
      columns: { qty: i % 900, price: i % 13, note: i },
    }));
    const runtime = runtimeOver(tree, {
      name: "sortable",
      items: { sortMode: "client" },
    });
    runtime.root.displayedRows();
    const samples: number[] = [];
    for (let n = 0; n < 15; n++) {
      const start = performance.now();
      runtime.root.writeCell({ rowId: makeRowId(root, "3"), colId: "qty" }, n);
      runtime.root.displayedRows();
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    // About 1 ms on a laptop; a full rebuild of the level takes ~150 ms.
    expect(samples[Math.floor(samples.length / 2)]).toBeLessThan(25);
    runtime.dispose();
  });
});

// Which path a write takes, seen from outside: a patched level keeps its row
// sequence and its row-id index (a full derivation builds a new index), wakes
// only the written row's subscribers, and, for a source whose rows are
// frozen, shows the source's own nodes (the registry does not copy them). A
// source whose states do not say how their nodes changed is rebuilt in full.
describe("the path a cell write takes", () => {
  const plain = {
    sortMode: "none",
    filterMode: "none",
    paginationMode: "none",
  } as const;

  function watched(runtime: GridRuntime, keys: readonly string[]) {
    const woken: string[] = [];
    for (const key of keys) {
      runtime.root.subscribeDisplayedRow(makeRowId(root, key), () =>
        woken.push(key),
      );
    }
    return woken;
  }

  it("patches a level of this package's source and wakes only the written row", () => {
    let source: LevelDataSource | undefined;
    const runtime = runtimeOver(seedTree(40), configs[0], (s) => (source = s));
    const woken = watched(runtime, ["r1", "r2", "r4", "r6"]);
    const sequence = runtime.root.displayedRowSequence();
    const before = runtime.root.displayedRows();

    runtime.root.writeCell({ rowId: makeRowId(root, "r4"), colId: "qty" }, 9);

    const after = runtime.root.displayedRows();
    expect(runtime.root.displayedRowSequence()).toBe(sequence);
    expect(after.rowIndexById).toBe(before.rowIndexById);
    expect(woken).toEqual(["r4"]);
    expect(displayedRowById(after, makeRowId(root, "r4"))?.columns.qty).toBe(9);
    expect(runtime.root.data.state().snapshot.nodes).toBe(
      source!.state().snapshot.nodes,
    );
    runtime.dispose();
  });

  it("patches a tree level unless the write can move a row", () => {
    const treeSchema: GridSchema = {
      rootLevel: "items",
      levels: {
        items: {
          name: "items",
          columns: [...columns, { ...columns[0], id: "parent", name: "parent" }],
          rowHeaderColumn: "none",
          options: {},
          childLevels: [],
          tree: { parentKeyField: "parent" },
        },
      },
    };
    const model: TreeNode[] = Array.from({ length: 12 }, (_, i) => ({
      rowKey: `r${i}`,
      levelName: "items",
      columns: { qty: i, price: i, note: i, parent: i < 3 ? null : `r${i % 3}` },
    }));
    const runtime = createGridRuntime({
      schema: treeSchema,
      dataSource: inMemoryGridDataSource({
        schema: treeSchema,
        tree: model,
        levels: { items: plain },
      }),
    });
    const woken = watched(runtime, ["r0", "r3", "r5"]);
    const sequence = runtime.root.displayedRowSequence();
    const before = runtime.root.displayedRows();

    runtime.root.writeCell({ rowId: makeRowId(root, "r5"), colId: "note" }, "x");
    expect(runtime.root.displayedRowSequence()).toBe(sequence);
    expect(runtime.root.displayedRows().rowIndexById).toBe(before.rowIndexById);
    expect(woken).toEqual(["r5"]);

    // A row hidden under a collapsed parent has no displayed row to patch.
    runtime.root.tree!.collapse(makeRowId(root, "r0"));
    const collapsed = runtime.root.displayedRows();
    woken.length = 0;
    runtime.root.writeCell({ rowId: makeRowId(root, "r3"), colId: "qty" }, 7);
    expect(runtime.root.displayedRows()).toBe(collapsed);
    expect(woken).toEqual([]);
    runtime.root.tree!.expand(makeRowId(root, "r0"));
    expect(
      displayedRowById(runtime.root.displayedRows(), makeRowId(root, "r3"))
        ?.columns.qty,
    ).toBe(7);

    // Writing the parent key can move the row, so the level derives in full.
    const expanded = runtime.root.displayedRows();
    runtime.root.writeCell(
      { rowId: makeRowId(root, "r5"), colId: "parent" },
      "r1",
    );
    expect(runtime.root.displayedRows().rowIndexById).not.toBe(
      expanded.rowIndexById,
    );
    expect(runtime.root.tree!.parentOf(makeRowId(root, "r5"))).toBe(
      makeRowId(root, "r1"),
    );
    runtime.dispose();
  });

  it("rebuilds a level whose source does not say how its nodes changed, with the same result", () => {
    const model = seedTree(30);
    // An application's own source: a plain LevelDataSource over an array.
    let rows: readonly TreeNode[] = model;
    let state: LevelSourceState = {
      status: "ready",
      snapshot: { nodes: rows, epoch: 1 },
    };
    const listeners = new Set<() => void>();
    const foreign: LevelDataSource = {
      state: () => state,
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      dispose() {},
      write: editsOnly((changes) => {
        rows = rows.map((node) => {
          let cells = node.columns;
          for (const c of changes) {
            if (c.rowKey === node.rowKey) cells = { ...cells, [c.colId]: c.value };
          }
          return cells === node.columns ? node : { ...node, columns: cells };
        });
        state = { status: "ready", snapshot: { nodes: rows, epoch: 1 } };
        for (const fn of listeners) fn();
      }),
    };
    const inner = inMemoryGridDataSource({
      schema,
      tree: model,
      levels: { items: plain, parts: plain },
    });
    const runtime = createGridRuntime({
      schema,
      dataSource: { ...inner, rootSource: () => foreign },
    });
    const woken = watched(runtime, ["r1", "r4"]);
    const before = runtime.root.displayedRows();

    runtime.root.writeCell({ rowId: makeRowId(root, "r4"), colId: "qty" }, 9);

    // The rows keep their places, so the full derivation keeps the index too.
    expect(runtime.root.displayedRows().rowIndexById).toBe(
      before.rowIndexById,
    );
    expect(woken).toEqual(["r4"]);
    // The registry copies a foreign source's nodes.
    expect(runtime.root.data.state().snapshot.nodes).not.toBe(rows);
    const written = model.map((node) =>
      node.rowKey === "r4"
        ? { ...node, columns: { ...node.columns, qty: 9 } }
        : node,
    );
    const fresh = runtimeOver(written, configs[0]);
    expect(shown(runtime)).toEqual(shown(fresh));
    fresh.dispose();
    runtime.dispose();
  });

  it("patches a level whose source wraps one of this package's and hands on its states", () => {
    let inner: LevelDataSource | undefined;
    const base = inMemoryGridDataSource({
      schema,
      tree: seedTree(30),
      levels: { items: plain, parts: plain },
    });
    const runtime = createGridRuntime({
      schema,
      dataSource: {
        ...base,
        // Another source object, whose states are the inner source's own.
        rootSource: () => ({ ...(inner = base.rootSource()) }),
      },
    });
    const woken = watched(runtime, ["r1", "r4"]);
    const sequence = runtime.root.displayedRowSequence();
    const before = runtime.root.displayedRows();

    runtime.root.writeCell({ rowId: makeRowId(root, "r4"), colId: "qty" }, 9);

    expect(runtime.root.displayedRowSequence()).toBe(sequence);
    expect(runtime.root.displayedRows().rowIndexById).toBe(
      before.rowIndexById,
    );
    expect(woken).toEqual(["r4"]);
    expect(runtime.root.data.state().snapshot.nodes).toBe(
      inner!.state().snapshot.nodes,
    );
    expect(
      displayedRowById(runtime.root.displayedRows(), makeRowId(root, "r4"))
        ?.columns.qty,
    ).toBe(9);
    runtime.dispose();
  });
});

// A source written outside this package that says how each state's nodes
// came from the previous state's (`LevelSourceState.nodesChange`). It freezes
// each list of nodes it publishes, as the contract asks, but not the nodes
// themselves unless `frozenNodes`. `lie` makes a write break the contract:
// - "key": a listed row changes its key;
// - "column": a listed row changes a column the change does not name;
// - "unlisted": a row the change does not list is replaced;
// - "range": the change lists a position past the end;
// - "length": the new list has one more node;
// - "unfrozen": no list is frozen;
// - "mutated": the first list is not frozen, and the write changes a row of
//   it in place before freezing it and naming it as `from`.
// `stale` names a list the grid never read, which is not a lie.
type Lie =
  | "key"
  | "column"
  | "unlisted"
  | "range"
  | "length"
  | "unfrozen"
  | "mutated";

function deepFreeze(node: TreeNode): TreeNode {
  return Object.freeze({
    ...node,
    columns: Object.freeze({ ...node.columns }),
    ...(node.rollup ? { rollup: Object.freeze({ ...node.rollup }) } : {}),
    ...(node.children
      ? {
          children: Object.freeze(
            Object.fromEntries(
              Object.entries(node.children).map(([level, rows]) => [
                level,
                Object.freeze((rows as readonly TreeNode[]).map(deepFreeze)),
              ]),
            ),
          ),
        }
      : {}),
  });
}

function handWrittenSource(
  model: readonly TreeNode[],
  options: {
    readonly lie?: Lie;
    readonly stale?: boolean;
    readonly frozenNodes?: boolean;
    // Each write also turns the written row into a subtotal row.
    readonly toSubtotal?: boolean;
  } = {},
): LevelDataSource {
  const { lie, frozenNodes } = options;
  const freezeList = (nodes: TreeNode[]): readonly TreeNode[] =>
    lie === "unfrozen" ? nodes : Object.freeze(nodes);
  const node = (value: TreeNode) => (frozenNodes ? deepFreeze(value) : value);
  let state: LevelSourceState = {
    status: "ready",
    snapshot: {
      nodes:
        lie === "mutated" ? [...model] : freezeList(model.map(node)),
      epoch: 1,
    },
  };
  const listeners = new Set<() => void>();
  return {
    state: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {},
    write: editsOnly((changes) => {
      const from = state.snapshot.nodes;
      const nodes = [...from];
      const at: number[] = [];
      for (const c of changes) {
        const index = nodes.findIndex((n) => n.rowKey === c.rowKey);
        nodes[index] = node({
          ...nodes[index],
          columns: { ...nodes[index].columns, [c.colId]: c.value },
          ...(options.toSubtotal ? { kind: "subtotal" as const } : {}),
        });
        at.push(index);
      }
      const other = at[0] === 0 ? 1 : 0;
      if (lie === "key") nodes[at[0]] = { ...nodes[at[0]], rowKey: "liar" };
      if (lie === "column") {
        nodes[at[0]] = {
          ...nodes[at[0]],
          columns: { ...nodes[at[0]].columns, price: "unnamed" },
        };
      }
      if (lie === "unlisted" || lie === "mutated") {
        const replaced = {
          ...nodes[other],
          columns: { ...nodes[other].columns, note: "unlisted" },
        };
        nodes[other] = replaced;
        if (lie === "mutated") {
          (from as TreeNode[])[other] = replaced;
          Object.freeze(from);
        }
      }
      if (lie === "range") at.push(nodes.length);
      if (lie === "length") {
        nodes.push({ rowKey: "extra", levelName: "items", columns: {} });
      }
      state = {
        status: "ready",
        snapshot: { nodes: freezeList(nodes), epoch: 1 },
        nodesChange: {
          kind: "cells",
          from: options.stale ? Object.freeze([...from]) : from,
          at,
          colIds: changes.map((c) => c.colId),
        },
      };
      for (const fn of listeners) fn();
    }),
  };
}

describe("a source from outside the package that publishes its changes", () => {
  const plain = {
    sortMode: "none",
    filterMode: "none",
    paginationMode: "none",
  } as const;

  function runtimeOverSource(source: LevelDataSource, errors?: unknown[]) {
    const inner = inMemoryGridDataSource({
      schema,
      tree: [],
      levels: { items: plain, parts: plain },
    });
    return createGridRuntime({
      schema,
      dataSource: { ...inner, rootSource: () => source },
      ...(errors ? { onObserverError: (error) => errors.push(error) } : {}),
    });
  }

  function watched(runtime: GridRuntime, keys: readonly string[]) {
    const woken: string[] = [];
    for (const key of keys) {
      runtime.root.subscribeDisplayedRow(makeRowId(root, key), () =>
        woken.push(key),
      );
    }
    return woken;
  }

  // The grid shows what a fresh grid over the source's current nodes shows.
  function expectShownAsFresh(runtime: GridRuntime, source: LevelDataSource) {
    const fresh = runtimeOverSource(
      handWrittenSource(source.state().snapshot.nodes),
    );
    expect(shown(runtime)).toEqual(shown(fresh));
    fresh.dispose();
  }

  // A rebuild keeps the row index exactly when it keeps the row order
  // (`compute-displayed-rows.ts`): a lie that adds a row or changes a key
  // moves rows, the others do not.
  function expectIndexKeptWithOrder(
    runtime: GridRuntime,
    sequence: DisplayedRowSequence,
    before: DisplayedRows,
  ) {
    const keptIndex =
      runtime.root.displayedRows().rowIndexById === before.rowIndexById;
    const keptOrder = runtime.root.displayedRowSequence() === sequence;
    expect(keptIndex).toBe(keptOrder);
  }

  const writeR4 = (runtime: GridRuntime) =>
    runtime.root.writeCell({ rowId: makeRowId(root, "r4"), colId: "qty" }, 9);

  it("patches the level, copying only the replaced node", () => {
    const source = handWrittenSource(seedTree(30));
    const errors: unknown[] = [];
    const runtime = runtimeOverSource(source, errors);
    const woken = watched(runtime, ["r1", "r4", "r6"]);
    const sequence = runtime.root.displayedRowSequence();
    const before = runtime.root.displayedRows();
    const cachedBefore = runtime.root.data.state().snapshot.nodes;

    writeR4(runtime);

    expect(runtime.root.displayedRowSequence()).toBe(sequence);
    expect(runtime.root.displayedRows().rowIndexById).toBe(
      before.rowIndexById,
    );
    expect(woken).toEqual(["r4"]);
    const cached = runtime.root.data.state().snapshot.nodes;
    // The registry's own copies: the unwritten rows keep theirs.
    expect(cached).not.toBe(source.state().snapshot.nodes);
    expect(Object.isFrozen(cached[4])).toBe(true);
    expect(cached[4].columns.qty).toBe(9);
    expect(cached[3]).toBe(cachedBefore[3]);
    expect(errors).toEqual([]);
    expectShownAsFresh(runtime, source);
    runtime.dispose();
  });

  it("patches the level and takes the source's own list when its rows are frozen", () => {
    const source = handWrittenSource(seedTree(30), { frozenNodes: true });
    const errors: unknown[] = [];
    const runtime = runtimeOverSource(source, errors);
    const woken = watched(runtime, ["r1", "r4"]);
    const sequence = runtime.root.displayedRowSequence();

    writeR4(runtime);

    expect(runtime.root.displayedRowSequence()).toBe(sequence);
    expect(woken).toEqual(["r4"]);
    expect(runtime.root.data.state().snapshot.nodes).toBe(
      source.state().snapshot.nodes,
    );
    expect(errors).toEqual([]);
    expectShownAsFresh(runtime, source);
    runtime.dispose();
  });

  it("follows a change that turns the written row into another kind", () => {
    const source = handWrittenSource(seedTree(30), { toSubtotal: true });
    const errors: unknown[] = [];
    const runtime = runtimeOverSource(source, errors);

    writeR4(runtime);

    expect(errors).toEqual([]);
    expect(
      displayedRowById(
        runtime.root.displayedRows(),
        makeLevelRowId(root, "subtotal", "r4"),
      )?.columns.qty,
    ).toBe(9);
    expectShownAsFresh(runtime, source);
    runtime.dispose();
  });

  const lies: readonly [Lie, RegExp][] = [
    ["key", /changed row key "r4" to "liar"/],
    ["column", /row "r4" changed column "price", which the change does not name/],
    ["unlisted", /position 0 \(row "r0"\) was replaced, but the change does not list it/],
    ["range", /position 30 is not one of the nodes/],
    ["length", /the change keeps 30 nodes, but there are 31/],
    ["unfrozen", /`from` list was not frozen when the grid read it/],
    ["mutated", /`from` list was not frozen when the grid read it/],
  ];
  for (const [lie, message] of lies) {
    it(`rebuilds the level and reports a change that lies: ${lie}`, () => {
      const source = handWrittenSource(seedTree(30), { lie });
      const errors: unknown[] = [];
      const runtime = runtimeOverSource(source, errors);
      const sequence = runtime.root.displayedRowSequence();
      const before = runtime.root.displayedRows();

      writeR4(runtime);

      expectIndexKeptWithOrder(runtime, sequence, before);
      expect(errors).toHaveLength(1);
      expect(String(errors[0])).toMatch(
        /source at path "items" published a "cells" nodes change that breaks its contract/,
      );
      expect(String(errors[0])).toMatch(message);
      expectShownAsFresh(runtime, source);
      runtime.dispose();
    });
  }

  it("rebuilds the level, quietly, for a change from a list it did not read", () => {
    const source = handWrittenSource(seedTree(30), { stale: true });
    const errors: unknown[] = [];
    const runtime = runtimeOverSource(source, errors);
    const sequence = runtime.root.displayedRowSequence();
    const before = runtime.root.displayedRows();

    writeR4(runtime);

    expectIndexKeptWithOrder(runtime, sequence, before);
    expect(errors).toEqual([]);
    expectShownAsFresh(runtime, source);
    runtime.dispose();
  });
});

describe("row keys of an in-memory level", () => {
  it("makes a child level whose rows gain a duplicate key a source error of that level", () => {
    let source: InMemoryLevelSource | undefined;
    const model = seedTree(5);
    const runtime = runtimeOver(
      model,
      configs[0],
      (s) => (source = s as InMemoryLevelSource),
    );
    runtime.root.childLevels!.expand(makeRowId(root, "r0"));
    const parts = childPath(root, "r0", "parts");
    const before = shown(runtime, parts);
    const rootBefore = shown(runtime);

    const [first, ...rest] = model;
    const duplicated: TreeNode[] = ["p0", "p0"].map((rowKey) => ({
      rowKey,
      levelName: "parts",
      columns: { qty: 1, price: 1, note: 1 },
    }));
    source!.replaceNodes([
      { ...first, children: { parts: duplicated } },
      ...rest,
    ]);

    const state = runtime.level(parts).data.state();
    expect(state.status).toBe("refreshError");
    // The level refuses the fetch that brought the rows.
    expect("error" in state && state.error?.message).toBe(
      `fetched rows: duplicate TreeNode.rowKey "p0"`,
    );
    expect(shown(runtime, parts)).toEqual(before);
    // The rest of the grid reads on.
    expect(shown(runtime)).toEqual(rootBefore);
    runtime.dispose();
  });
});
