// Unit tests for the debug bridge (`window.__nuagridDebug`) and its
// recorders, against real runtimes built from small in-memory schemas.
import { describe, expect, it } from "vitest";
import {
  CELL_EDITING_GRID,
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  controllerFor,
  createGridRuntime,
  cursorManagerFor,
  inMemoryGridDataSource,
  makeRowId,
  rootPath,
  childPath,
  syncGridDataSource,
  trailingEdge,
  type FetchAnswer,
  type GridDataSource,
  type GridInteractionConfig,
  type GridPath,
  type GridRuntime,
  type GridSchema,
  type LevelSchema,
  type TreeNode,
} from "../src/core/index";
import {
  cellRenderKey,
  countingGridDataSource,
  createDebugBridge,
  createDebugBridgeHost,
  createDebugRecorders,
  installClipboardRecorder,
  parseCellRenderKey,
  runtimeFailureOf,
  type ClipboardLike,
  type DebugBridgeHelpers,
  type DebugRecorders,
  type MountedDebugBridge,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures

const helpers: DebugBridgeHelpers = {
  controllerFor,
  cursorManagerFor,
  trailingEdge,
  makeRowId,
};

const TestEditor = () => null;
const text = ({ value }: { value: unknown }) => String(value ?? "");

const editableColumn = (id: string) => ({
  id,
  name: id,
  renderCell: text,
  compare: (a: unknown, b: unknown) => String(a).localeCompare(String(b)),
  edit: { editor: TestEditor, startsOn: ["enter" as const, "type" as const] },
});

// The flat level of the first fixture: data rows, opening/subtotal/closing
// rows, a footer and (added by the test) a draft row.
function flatLevel(): LevelSchema {
  return {
    name: "entries",
    rowHeaderColumn: "none",
    columns: [editableColumn("name"), editableColumn("amount")],
    options: { allowPhantoms: true },
    childLevels: [],
  };
}

const entry = (
  rowKey: string,
  columns: Record<string, unknown>,
  kind?: "opening" | "closing" | "subtotal",
): TreeNode => ({ rowKey, levelName: "entries", columns, ...(kind ? { kind } : {}) });

const ledgerNodes: TreeNode[] = [
  entry("open", { name: "Opening", amount: 0 }, "opening"),
  entry("a", { name: "Alpha", amount: 3 }),
  entry("b", { name: "Beta", amount: undefined }),
  entry("c", { name: "Gamma#.%", amount: 5 }),
  entry("sub", { name: "Subtotal", amount: 8 }, "subtotal"),
  entry("close", { name: "Closing", amount: 8 }, "closing"),
];

const flatPath = rootPath("entries");

function createFlat(
  recorders: DebugRecorders,
  interaction: GridInteractionConfig = CELL_EDITING_GRID,
  on?: DebugRecorders["eventListeners"],
): GridRuntime {
  const schema: GridSchema = { rootLevel: "entries", levels: { entries: flatLevel() } };
  return createGridRuntime({
    schema,
    interaction,
    onObserverError: recorders.recordObserverError,
    ...(on ? { on } : {}),
    dataSource: countingGridDataSource(
      inMemoryGridDataSource<string>({
        schema,
        tree: ledgerNodes,
        levels: {
          entries: {
            sortMode: "client",
            filterMode: "client",
            compileFilter: (filter) =>
              filter === undefined
                ? undefined
                : (columns) => String(columns.name).toLowerCase().includes(filter),
            paginationMode: "none",
            footerRows: [{ rowKey: "total", columns: { name: "Total", amount: 16 } }],
          },
        },
      }),
      recorders.counters,
    ),
  });
}

// A tree level: Assets(1) > Checking(2), Savings(3); Expenses(4) > Taxes(5) >
// Federal(6); Income(7).
const accountsPath = rootPath("accounts");
const account = (rowKey: string, parent: number | null, name: string): TreeNode => ({
  rowKey,
  levelName: "accounts",
  columns: { id: Number(rowKey), name, parent_id: parent },
});

function createTree(recorders: DebugRecorders): GridRuntime {
  const level: LevelSchema = {
    name: "accounts",
    rowHeaderColumn: "none",
    columns: [editableColumn("name"), { id: "parent_id", name: "Parent", renderCell: text }],
    options: { allowPhantoms: true },
    childLevels: [],
    tree: { parentKeyField: "parent_id" },
  };
  const schema: GridSchema = { rootLevel: "accounts", levels: { accounts: level } };
  return createGridRuntime({
    schema,
    interaction: CELL_EDITING_GRID,
    onObserverError: recorders.recordObserverError,
    dataSource: countingGridDataSource(
      inMemoryGridDataSource<string>({
        schema,
        tree: [
          account("1", null, "Assets"),
          account("2", 1, "Checking"),
          account("3", 1, "Savings"),
          account("4", null, "Expenses"),
          account("5", 4, "Taxes"),
          account("6", 5, "Federal"),
          account("7", null, "Income"),
        ],
        levels: { accounts: { sortMode: "none", filterMode: "none", paginationMode: "none" } },
      }),
      recorders.counters,
    ),
  });
}

// Journals with child levels of lines.
const journalsPath = rootPath("journals");

function createNested(recorders: DebugRecorders): GridRuntime {
  const journals: LevelSchema = {
    name: "journals",
    rowHeaderColumn: "none",
    columns: [editableColumn("name")],
    options: {},
    childLevels: ["lines"],
  };
  const lines: LevelSchema = {
    name: "lines",
    rowHeaderColumn: "none",
    columns: [editableColumn("name"), editableColumn("amount")],
    options: {},
    childLevels: [],
  };
  const schema: GridSchema = { rootLevel: "journals", levels: { journals, lines } };
  const journal = (key: string): TreeNode => ({
    rowKey: key,
    levelName: "journals",
    columns: { name: `Journal ${key}` },
    children: {
      lines: [
        { rowKey: `${key}-1`, levelName: "lines", columns: { name: `${key} line 1`, amount: 1 } },
        { rowKey: `${key}-2`, levelName: "lines", columns: { name: `${key} line 2`, amount: 2 } },
      ],
    },
  });
  return createGridRuntime({
    schema,
    interaction: CELL_EDITING_GRID,
    onObserverError: recorders.recordObserverError,
    dataSource: countingGridDataSource(
      inMemoryGridDataSource<string>({
        schema,
        tree: [journal("j1"), journal("j2")],
        levels: {
          journals: { sortMode: "none", filterMode: "none", paginationMode: "none" },
          lines: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        },
      }),
      recorders.counters,
    ),
  });
}

// A root level with child levels whose `canHaveChildRows` starts throwing.
// The next fetch runs the runtime's snapshot handling, which asks it again
// for the expanded row and throws: the runtime faults. `malform()` instead
// has the next fetch answer without a node array, which the data source
// turns into an error status.
function createFaultable(recorders: DebugRecorders) {
  let broken = false;
  let malformed = false;
  let rowsChanged: ((path: GridPath) => void) | null = null;
  const parent: LevelSchema = { ...flatLevel(), childLevels: ["lines"] };
  const lines: LevelSchema = { ...flatLevel(), name: "lines" };
  const schema: GridSchema = { rootLevel: "entries", levels: { entries: parent, lines } };
  const dataSource: GridDataSource = syncGridDataSource({
    rootPath: flatPath,
    level: (path) => ({
      fetch: () => ({
        request: {},
        answer:
          path !== flatPath
            ? { nodes: [] }
            : malformed
              ? ({ nodes: null } as unknown as FetchAnswer)
              : { nodes: [entry("a", { name: "Alpha", amount: 1 })] },
      }),
    }),
    canHaveChildRows: () => {
      if (broken) throw new Error("source exploded");
      return true;
    },
    onRowsChanged: (notify) => {
      rowsChanged = notify;
      return () => {
        rowsChanged = null;
      };
    },
  });
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_EDITING_GRID,
    onObserverError: recorders.recordObserverError,
    dataSource,
  });
  runtime.root.childLevels!.expand(makeRowId(flatPath, "a"));
  return {
    runtime,
    fault() {
      broken = true;
      rowsChanged?.(flatPath);
    },
    malform() {
      malformed = true;
      rowsChanged?.(flatPath);
    },
  };
}

// ---------------------------------------------------------------------------
// Assertions

function findUndefined(value: unknown, where = "$"): string | null {
  if (value === undefined) return where;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = findUndefined(value[i], `${where}[${i}]`);
      if (found) return found;
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      const found = findUndefined(item, `${where}.${key}`);
      if (found) return found;
    }
  }
  return null;
}

function expectPlainJson(value: unknown): void {
  expect(findUndefined(value)).toBeNull();
  expect(JSON.parse(JSON.stringify(value) ?? "null")).toEqual(value);
}

const READS = [
  "runtime",
  "runtimeMessage",
  "levels",
  "interaction",
  "counters",
  "renders",
  "events",
  "eventsDropped",
  "lastCopy",
  "observerErrors",
  "bridgeErrors",
  "interactionConfig",
  "columns",
  "windowing",
] as const;

function readAll(bridge: MountedDebugBridge): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of READS) out[name] = bridge[name]();
  return out;
}

function expectAllPlainJson(bridge: MountedDebugBridge): void {
  for (const [name, value] of Object.entries(readAll(bridge))) {
    try {
      expectPlainJson(value);
    } catch (error) {
      throw new Error(`${name}(): ${String(error)}`);
    }
  }
}

function setup<R extends GridRuntime>(create: (recorders: DebugRecorders) => R) {
  const recorders = createDebugRecorders();
  const runtime = create(recorders);
  const bridge = createDebugBridge(runtime, helpers, { recorders });
  return { recorders, runtime, bridge };
}

// ---------------------------------------------------------------------------
// Tests

describe("levels() on a flat level", () => {
  it("matches the runtime, including draft, footer and structural rows", () => {
    const { runtime, bridge } = setup((r) => createFlat(r));
    runtime.root.drafts.add("d1", { name: "Draft" });

    const [level, ...others] = bridge.levels();
    expect(others).toEqual([]);
    const displayed = runtime.root.displayedRows().rows;
    expect(level.rows.map((row) => row.id)).toEqual(displayed.map((row) => row.id));
    expect(level.rows.map((row) => row.kind)).toEqual([
      "opening",
      "data",
      "data",
      "data",
      "subtotal",
      "closing",
      "footer",
      "phantom",
    ]);
    expect(level).toMatchObject({
      path: flatPath,
      status: "ready",
      sort: [],
      filter: null,
      error: null,
      parent: null,
      shown: true,
    });
    const beta = level.rows.find((row) => row.id === makeRowId(flatPath, "b"));
    expect(beta).toEqual({
      id: makeRowId(flatPath, "b"),
      kind: "data",
      depth: null,
      parentId: null,
      expanded: null,
      raw: { name: "Beta", amount: null },
      rowSelectable: true,
    });
    const draft = level.rows.find((row) => row.kind === "phantom");
    expect(draft?.raw).toEqual({ name: "Draft", amount: null });
    expectAllPlainJson(bridge);
  });

  it("reports sort and filter from the source's query", async () => {
    const { runtime, bridge } = setup((r) => createFlat(r));
    await runtime.root.data.query?.sort?.set([{ colId: "amount", direction: "desc" }]);
    await runtime.root.data.query?.filter?.set("a");
    const [level] = bridge.levels();
    expect(level.sort).toEqual([{ colId: "amount", direction: "desc" }]);
    expect(level.filter).toBe("a");
    expect(level.rows.map((r) => r.id)).toEqual(
      runtime.root.displayedRows().rows.map((r) => r.id),
    );
  });

  it("narrows raw to options.rawColumns and skips unknown ids", () => {
    const recorders = createDebugRecorders();
    const runtime = createFlat(recorders);
    const bridge = createDebugBridge(runtime, helpers, {
      recorders,
      rawColumns: ["amount", "nope"],
    });
    const row = bridge.levels()[0].rows.find((r) => r.kind === "data");
    expect(row?.raw).toEqual({ amount: 3 });
  });

  it("omits parent and shown without the lineage helpers", () => {
    const recorders = createDebugRecorders();
    const runtime = createFlat(recorders);
    const bridge = createDebugBridge(
      runtime,
      { controllerFor, cursorManagerFor },
      { recorders },
    );
    const [level] = bridge.levels();
    expect("parent" in level).toBe(false);
    expect("shown" in level).toBe(false);
    expectAllPlainJson(bridge);
  });

  it("reports the column order, the row-header column and the page's column geometry", () => {
    const recorders = createDebugRecorders();
    const runtime = createFlat(recorders);
    const seen: Array<[string, readonly string[]]> = [];
    const bridge = createDebugBridge(runtime, helpers, {
      recorders,
      columnGeometry: (path, ids) => {
        seen.push([path, ids]);
        return { source: "test", widths: ids.map(() => 10), offsets: ids.map((_, i) => i * 10) };
      },
    });
    const [level] = bridge.levels();
    const ids = runtime.registeredLevels()[0]!.schema.columns.map((c) => String(c.id));
    expect(level.columns).toEqual(ids);
    expect(level.rowHeaderColumn).toBe("none");
    expect(level.columnGeometry).toEqual({
      source: "test",
      widths: ids.map(() => 10),
      offsets: ids.map((_, i) => i * 10),
    });
    expect(seen).toEqual([[flatPath, ids]]);
    expectAllPlainJson(bridge);
  });

  it("reports a throwing columnGeometry as null and a bridge error", () => {
    const recorders = createDebugRecorders();
    const runtime = createFlat(recorders);
    const bridge = createDebugBridge(runtime, helpers, {
      recorders,
      columnGeometry: () => {
        throw new Error("no layout");
      },
    });
    expect(bridge.levels()[0].columnGeometry).toBeNull();
    expect(bridge.bridgeErrors()).toEqual(["no layout"]);
  });

  it("reports appliedQuery from the option, JSON-safe", () => {
    const recorders = createDebugRecorders();
    const runtime = createFlat(recorders);
    const bridge = createDebugBridge(runtime, helpers, {
      recorders,
      appliedQuery: (path) => ({ path, sort: undefined, filter: "a" }),
    });
    expect(bridge.levels()[0].appliedQuery).toEqual({
      path: flatPath,
      sort: null,
      filter: "a",
    });
  });
});

describe("columns() and windowing()", () => {
  it("reports each level's schema column ids in order", () => {
    const { runtime, bridge } = setup((r) => createFlat(r));
    expect(bridge.columns()).toEqual({
      [flatPath]: runtime.root.schema.columns.map((column) => String(column.id)),
    });
  });

  it("reports no window by default and the page's declaration otherwise", () => {
    const { runtime, recorders, bridge } = setup((r) => createFlat(r));
    expect(bridge.windowing()).toEqual({ rows: false, columns: false });
    const declared = createDebugBridge(runtime, helpers, {
      recorders,
      events: "installed",
      windowing: () => ({ rows: true, columns: false, pinnedColumns: { [flatPath]: ["name"] } }),
    });
    expect(declared.windowing()).toEqual({ rows: true, columns: false, pinnedColumns: { [flatPath]: ["name"] } });
  });

  it("reports nothing once disposed", () => {
    const { bridge } = setup((r) => createFlat(r));
    bridge.dispose();
    expect(bridge.columns()).toEqual({});
  });
});

describe("levels() on a tree level", () => {
  it("reports depth, parent id and expansion as the runtime does", () => {
    const { runtime, bridge } = setup(createTree);
    const tree = runtime.root.tree!;
    tree.expandAll();
    tree.collapse(makeRowId(accountsPath, "5"));

    const [level] = bridge.levels();
    const acct = (key: string) => makeRowId(accountsPath, key);
    // Federal (6) sits under the collapsed Taxes (5) and is not displayed.
    // A leaf reports expanded: false.
    expect(
      level.rows.map((r) => [r.id, r.depth, r.parentId, r.expanded]),
    ).toEqual([
      [acct("1"), 0, null, true],
      [acct("2"), 1, acct("1"), false],
      [acct("3"), 1, acct("1"), false],
      [acct("4"), 0, null, true],
      [acct("5"), 1, acct("4"), false],
      [acct("7"), 0, null, false],
    ]);
    // Federal (6) sits under the collapsed Taxes (5) and is not displayed.
    expect(level.rows.some((r) => r.id === makeRowId(accountsPath, "6"))).toBe(false);
    const taxes = level.rows.find((r) => r.id === makeRowId(accountsPath, "5"))!;
    expect(taxes).toMatchObject({
      depth: 1,
      parentId: makeRowId(accountsPath, "4"),
      expanded: false,
    });
    const income = level.rows.find((r) => r.id === makeRowId(accountsPath, "7"))!;
    expect(income.expanded).toBe(false); // a leaf
    expectAllPlainJson(bridge);
  });
});

describe("levels() on a grouped level", () => {
  // Journals grouped by status, each with a child level of lines: a group
  // row reports its group expansion, a data row (whose tree facts have no
  // children) its child-level expansion.
  function createGrouped(recorders: DebugRecorders): GridRuntime {
    const journals: LevelSchema = {
      name: "journals",
      rowHeaderColumn: "none",
      columns: [editableColumn("name"), editableColumn("status")],
      options: {},
      childLevels: ["lines"],
    };
    const lines: LevelSchema = {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [editableColumn("name")],
      options: {},
      childLevels: [],
    };
    const schema: GridSchema = { rootLevel: "journals", levels: { journals, lines } };
    const journal = (key: string, status: string): TreeNode => ({
      rowKey: key,
      levelName: "journals",
      columns: { name: `Journal ${key}`, status },
      children: {
        lines: [{ rowKey: `${key}-1`, levelName: "lines", columns: { name: `${key} line` } }],
      },
    });
    return createGridRuntime({
      schema,
      interaction: CELL_EDITING_GRID,
      onObserverError: recorders.recordObserverError,
      dataSource: countingGridDataSource(
        inMemoryGridDataSource<string>({
          schema,
          tree: [journal("j1", "open"), journal("j2", "done")],
          levels: {
            journals: {
              sortMode: "client",
              filterMode: "none",
              paginationMode: "none",
              groupMode: "client",
              initialGroupBy: ["status"],
            },
            lines: { sortMode: "none", filterMode: "none", paginationMode: "none" },
          },
        }),
        recorders.counters,
      ),
    });
  }

  it("reports group rows' expansion and data rows' child-level expansion", () => {
    const { runtime, bridge } = setup(createGrouped);
    const j1 = makeRowId(journalsPath, "j1");
    const rowsOf = () =>
      bridge.levels()[0].rows.map((r) => [r.kind, r.group?.label ?? r.id, r.depth, r.expanded]);

    expect(rowsOf()).toEqual([
      ["group", "done", 0, true],
      ["data", makeRowId(journalsPath, "j2"), 1, false],
      ["group", "open", 0, true],
      ["data", j1, 1, false],
    ]);

    runtime.root.childLevels!.expand(j1);
    const openGroup = bridge.levels()[0].rows.find((r) => r.group?.label === "open")!;
    runtime.root.groups!.collapse(openGroup.id as typeof j1);
    expect(rowsOf()).toEqual([
      ["group", "done", 0, true],
      ["data", makeRowId(journalsPath, "j2"), 1, false],
      ["group", "open", 0, false],
    ]);
    runtime.root.groups!.expand(openGroup.id as typeof j1);
    expect(rowsOf().at(-1)).toEqual(["data", j1, 1, true]);
    expectAllPlainJson(bridge);
  });
});

describe("levels() with child levels", () => {
  it("reports child levels with parent, shown and per-row expansion", () => {
    const { runtime, bridge } = setup(createNested);
    const j1 = makeRowId(journalsPath, "j1");
    const linesPath = childPath(journalsPath, "j1", "lines");

    expect(bridge.levels().map((l) => l.path)).toEqual([journalsPath]);
    expect(bridge.levels()[0].rows.map((r) => r.expanded)).toEqual([false, false]);

    runtime.root.childLevels!.expand(j1);
    let levels = bridge.levels();
    expect(levels.map((l) => l.path)).toEqual([journalsPath, linesPath]);
    expect(levels[0].rows.map((r) => r.expanded)).toEqual([true, false]);
    expect(levels[1]).toMatchObject({
      status: "ready",
      parent: { path: journalsPath, rowId: j1 },
      shown: true,
    });
    expect(levels[1].rows.map((r) => r.id)).toEqual(
      runtime.level(linesPath).displayedRows().rows.map((r) => r.id),
    );
    expect(levels[1].rows[0].expanded).toBeNull();
    expectAllPlainJson(bridge);

    // Collapsing keeps the child level registered but hides it.
    runtime.root.childLevels!.collapse(j1);
    levels = bridge.levels();
    expect(levels.map((l) => l.path)).toEqual([journalsPath, linesPath]);
    expect(levels[0].rows[0].expanded).toBe(false);
    expect(levels[1].shown).toBe(false);
  });

  it("reports editing per level as the edit moves from the parent to a child level", () => {
    const { runtime, bridge } = setup(createNested);
    const j1 = makeRowId(journalsPath, "j1");
    const linesPath = childPath(journalsPath, "j1", "lines");
    runtime.root.childLevels!.expand(j1);
    const line = makeRowId(linesPath, "j1-1");

    cursorManagerFor(runtime).moveCellCursorTo({ path: journalsPath, rowId: j1, colId: "name" });
    controllerFor(runtime, journalsPath).startEdit({ rowId: j1, colId: "name" }, "enter");
    expect(bridge.interaction().perLevel[journalsPath].editing).toEqual({
      rowId: j1,
      colId: "name",
    });

    cursorManagerFor(runtime).moveCellCursorTo({ path: linesPath, rowId: line, colId: "amount" });
    controllerFor(runtime, linesPath).startEdit({ rowId: line, colId: "amount" }, "enter");

    // Moving the cursor into the child level ends the parent's edit.
    const perLevel = bridge.interaction().perLevel;
    expect(perLevel[journalsPath].editing).toBeNull();
    expect(perLevel[linesPath].editing).toEqual({ rowId: line, colId: "amount" });
    expect(bridge.interaction().cellCursor).toEqual({
      path: linesPath,
      rowId: line,
      colId: "amount",
    });
    expectAllPlainJson(bridge);
  });
});

describe("interaction()", () => {
  it("reports the cursor, ranges and the effective row selection", () => {
    const { runtime, bridge } = setup((r) =>
      createFlat(r, CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION),
    );
    const a = makeRowId(flatPath, "a");
    const c = makeRowId(flatPath, "c");
    const cursors = cursorManagerFor(runtime);
    cursors.moveCellCursorTo({ path: flatPath, rowId: a, colId: "name" });
    cursors.setCellRange(flatPath, { rowId: a, colId: "name" }, { rowId: c, colId: "amount" });
    runtime.root.setRowSelection(new Set([c, a]));

    const snapshot = bridge.interaction();
    // Setting a range moves the cursor to its head.
    expect(snapshot.cellCursor).toEqual({ ...cursors.currentCellCursor() });
    expect(snapshot.cellCursor).toEqual({ path: flatPath, rowId: c, colId: "amount" });
    expect(snapshot.rowCursor).toBeNull();
    expect(snapshot.perLevel[flatPath]).toEqual({
      cellSelection: {
        anchor: { rowId: a, colId: "name" },
        head: { rowId: c, colId: "amount" },
      },
      editing: null,
      selectedRowIds: [a, c],
      activeRow: c,
    });
    expectAllPlainJson(bridge);
  });
});

describe("reading is side-effect free", () => {
  it("leaves counters and runtime state unchanged", () => {
    const { recorders, runtime, bridge } = setup(createNested);
    runtime.root.childLevels!.expand(makeRowId(journalsPath, "j1"));
    cursorManagerFor(runtime).moveCellCursorTo({
      path: journalsPath,
      rowId: makeRowId(journalsPath, "j2"),
      colId: "name",
    });
    const stateOf = () =>
      runtime.registeredLevels().map((level) => ({
        path: level.path,
        rows: level.displayedRows(),
        controller: controllerFor(runtime, level.path).getState(),
        source: level.data.state(),
      }));
    // Warm up memoised reads, then compare identities.
    bridge.levels();
    bridge.interaction();
    const counters = { ...recorders.counters };
    const before = stateOf();
    const eventsBefore = bridge.events().length;
    for (let i = 0; i < 3; i++) readAll(bridge);
    const after = stateOf();
    expect(after.length).toBe(before.length);
    after.forEach((level, i) => {
      expect(level.path).toBe(before[i].path);
      expect(level.rows).toBe(before[i].rows);
      expect(level.controller).toBe(before[i].controller);
      expect(level.source).toBe(before[i].source);
    });
    expect(recorders.counters).toEqual(counters);
    expect(bridge.events().length).toBe(eventsBefore);
  });
});

describe("runtime lifecycle", () => {
  for (const [name, create] of [
    ["flat", (r: DebugRecorders) => createFlat(r)],
    ["tree", createTree],
    ["nested", createNested],
  ] as const) {
    it(`never throws after runtime.dispose() (${name})`, () => {
      const { runtime, bridge } = setup(create);
      expect(bridge.runtime()).toBe("live");
      expect(bridge.runtimeMessage()).toBeNull();
      runtime.dispose();
      expect(bridge.runtime()).toBe("disposed");
      expect(bridge.runtimeMessage()).toMatch(/disposed/);
      expect(bridge.levels()).toEqual([]);
      expect(bridge.interaction()).toEqual({ cellCursor: null, rowCursor: null, perLevel: {} });
      expect(bridge.counters().dataSourceDisposeCalls).toBe(1);
      expect(bridge.bridgeErrors()).toEqual([]);
      expectAllPlainJson(bridge);
      bridge.dispose();
      expect(bridge.runtime()).toBe("unmounted");
    });

    it(`never throws after the bridge's dispose() (${name})`, () => {
      const { runtime, bridge, recorders } = setup(create);
      recorders.recordRowRender("x");
      bridge.dispose();
      expect(bridge.runtime()).toBe("unmounted");
      expect(bridge.runtimeMessage()).toBeNull();
      expect(bridge.levels()).toEqual([]);
      expect(bridge.renders().rows).toEqual({ x: 1 });
      expectAllPlainJson(bridge);
      runtime.dispose();
    });
  }

  it("reports a faulted runtime with its message and the recorded observer error", () => {
    const recorders = createDebugRecorders();
    const { runtime, fault } = createFaultable(recorders);
    const bridge = createDebugBridge(runtime, helpers, { recorders });
    expect(bridge.levels()).toHaveLength(2);
    fault();
    expect(bridge.runtime()).toBe("faulted");
    expect(bridge.runtimeMessage()).toMatch(/^GridRuntime has faulted: /);
    expect(bridge.levels()).toEqual([]);
    expect(bridge.counters().observerErrors).toBe(1);
    expect(bridge.observerErrors()).toEqual([{ seq: 1, message: "source exploded" }]);
    expect(bridge.runtimeMessage()).toBe("GridRuntime has faulted: source exploded");
    expect(bridge.bridgeErrors()).toEqual([]);
    expectAllPlainJson(bridge);
    bridge.dispose();
    expect(bridge.runtime()).toBe("unmounted");
    runtime.dispose();
  });

  it("reports an error status with its message for a malformed snapshot", () => {
    const recorders = createDebugRecorders();
    const { runtime, malform } = createFaultable(recorders);
    const bridge = createDebugBridge(runtime, helpers, { recorders });
    malform();
    expect(bridge.runtime()).toBe("live");
    const [root] = bridge.levels();
    expect(root.status).toBe("refreshError");
    expect(typeof root.error).toBe("string");
    expect(root.error).not.toBe("");
    expect(bridge.events().at(-1)).toMatchObject({
      type: "levelStatusChanged",
      payload: { path: flatPath, status: "refreshError", error: root.error },
    });
    expectAllPlainJson(bridge);
    runtime.dispose();
  });

  it("removes its runtime.on listeners on dispose()", () => {
    const { runtime, bridge } = setup(createTree);
    const tree = runtime.root.tree!;
    tree.toggle(makeRowId(accountsPath, "1"));
    const count = bridge.events().length;
    expect(count).toBeGreaterThan(0);
    bridge.dispose();
    tree.toggle(makeRowId(accountsPath, "1"));
    expect(bridge.events().length).toBe(count);
    runtime.dispose();
  });
});

describe("counting data source", () => {
  it("balances subscribes and unsubscribes and counts the grid dispose", () => {
    const { recorders, runtime } = setup(createNested);
    runtime.root.childLevels!.expand(makeRowId(journalsPath, "j1"));
    runtime.root.childLevels!.expand(makeRowId(journalsPath, "j2"));
    const live = recorders.counters;
    expect(live.rootSourceCalls).toBe(1);
    expect(live.resolveChildCalls).toBe(2);
    expect(live.sourceSubscribeCalls).toBeGreaterThan(0);
    expect(live.sourceSubscribeCalls).toBeGreaterThan(live.sourceUnsubscribeCalls);

    runtime.dispose();
    expect(live.sourceUnsubscribeCalls).toBe(live.sourceSubscribeCalls);
    expect(live.reconcileUnsubscribeCalls).toBe(live.reconcileSubscribeCalls);
    expect(live.sourceDisposeCalls).toBe(live.rootSourceCalls + live.resolveChildCalls);
    expect(live.dataSourceDisposeCalls).toBe(1);
  });

  it("is cumulative across runtimes when the recorders are shared", () => {
    const recorders = createDebugRecorders();
    createFlat(recorders).dispose();
    createFlat(recorders).dispose();
    expect(recorders.counters.rootSourceCalls).toBe(2);
    expect(recorders.counters.dataSourceDisposeCalls).toBe(2);
  });
});

describe("events()", () => {
  it("keeps a bounded ring with seq and a dropped count", () => {
    const recorders = createDebugRecorders({ eventLogSize: 3 });
    const runtime = createTree(recorders);
    const bridge = createDebugBridge(runtime, helpers, { recorders });
    for (let i = 0; i < 5; i++) runtime.root.tree!.toggle(makeRowId(accountsPath, "1"));
    const events = bridge.events();
    expect(events).toHaveLength(3);
    expect(events.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(bridge.eventsDropped()).toBe(2);
    expect(events[2]).toEqual({
      seq: 5,
      type: "treeExpansionChanged",
      payload: {
        path: accountsPath,
        rowId: makeRowId(accountsPath, "1"),
        expanded: runtime.root.tree!.isExpanded(makeRowId(accountsPath, "1")),
      },
    });
    expectAllPlainJson(bridge);
  });

  it("sanitises payloads to JSON (sets, nodes, values)", async () => {
    const { runtime, bridge } = setup((r) =>
      createFlat(r, CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION),
    );
    const a = makeRowId(flatPath, "a");
    runtime.root.setRowSelection(new Set([a]));
    runtime.root.writeCell({ rowId: a, colId: "amount" }, undefined);
    await runtime.root.createRow({
      rowKey: "n1",
      levelName: "entries",
      columns: { name: "New", amount: 1 },
    });
    const byType = new Map(bridge.events().map((e) => [e.type, e.payload]));
    expect(byType.get("rowSelectionChanged")).toEqual({ path: flatPath, selection: [a] });
    const saved = (kind: string) =>
      bridge
        .events()
        .find((e) => e.type === "saved" && (e.payload as { op: { kind: string } }).op.kind === kind)
        ?.payload;
    expect(saved("insert")).toEqual({
      path: flatPath,
      op: {
        kind: "insert",
        node: { rowKey: "n1", levelName: "entries" },
        ...((saved("insert") as { op: { atIndex?: number } }).op.atIndex !== undefined
          ? { atIndex: expect.any(Number) }
          : {}),
      },
      node: { rowKey: "n1", levelName: "entries" },
      draftKey: "n1",
    });
    // The undefined written to the cell is null in the log.
    expect(saved("set")).toEqual({
      path: flatPath,
      op: { kind: "set", rowKey: "a", colId: "amount", value: null },
      value: null,
    });
    expectAllPlainJson(bridge);
  });

  it("with listeners passed as RuntimeArgs.on, sees construction events once", () => {
    const recorders = createDebugRecorders();
    const runtime = createFlat(recorders, CELL_EDITING_GRID, recorders.eventListeners);
    const bridge = createDebugBridge(runtime, helpers, { recorders, events: "installed" });
    const before = bridge.events().length;
    runtime.root.writeCell({ rowId: makeRowId(flatPath, "a"), colId: "amount" }, 9);
    const added = bridge.events().slice(before);
    expect(added.filter((e) => e.type === "saved")).toHaveLength(1);
    bridge.dispose();
    runtime.dispose();
  });

  it("tags the events of listenersFor with their runtime and whether it was disposed", () => {
    const recorders = createDebugRecorders();
    let disposed = false;
    const runtime = createFlat(recorders, CELL_EDITING_GRID, recorders.listenersFor(7, () => disposed));
    const bridge = createDebugBridge(runtime, helpers, { recorders, events: "installed" });
    runtime.root.writeCell({ rowId: makeRowId(flatPath, "a"), colId: "amount" }, 9);
    expect(bridge.events().at(-1)).toMatchObject({ type: "saved", runtime: 7, afterDispose: false });
    disposed = true;
    runtime.root.writeCell({ rowId: makeRowId(flatPath, "b"), colId: "amount" }, 8);
    expect(bridge.events().at(-1)).toMatchObject({ runtime: 7, afterDispose: true });
    expectAllPlainJson(bridge);
    bridge.dispose();
    runtime.dispose();
  });
});

describe("runtimeFailureOf()", () => {
  it("names a disposed or faulted runtime's refusal, and nothing else", () => {
    const recorders = createDebugRecorders();
    const { runtime, fault } = createFaultable(recorders);
    const readError = () => {
      try {
        runtime.registeredLevels();
        return null;
      } catch (error) {
        return error;
      }
    };
    expect(readError()).toBeNull();
    fault();
    expect(runtimeFailureOf(readError())).toBe("faulted");
    runtime.dispose();
    expect(runtimeFailureOf(readError())).toBe("disposed");
    expect(runtimeFailureOf(new Error("Grid level is no longer registered."))).toBeNull();
    expect(runtimeFailureOf("not an error")).toBeNull();
  });
});

describe("renders()", () => {
  it("counts rows and cells under the documented keys and resets", () => {
    const { recorders, bridge } = setup((r) => createFlat(r));
    const rowId = makeRowId(flatPath, "c");
    recorders.recordRowRender(rowId);
    recorders.recordRowRender(rowId);
    recorders.recordCellRender(rowId, "amount");
    recorders.recordCellRender(rowId, "odd#col");
    expect(bridge.renders()).toEqual({
      rows: { [rowId]: 2 },
      cells: { [`${rowId}#amount`]: 1, [`${rowId}#odd#col`]: 1 },
    });
    expect(parseCellRenderKey(cellRenderKey(rowId, "odd#col"))).toEqual({
      rowId,
      colId: "odd#col",
    });
    expect(parseCellRenderKey("no-hashes")).toBeNull();
    bridge.resetRenders();
    expect(bridge.renders()).toEqual({ rows: {}, cells: {} });
  });

  it("row ids hold exactly two '#' even when keys and paths contain '#'", () => {
    const id = makeRowId(childPath(rootPath("a#b"), "k#.%", "c#d"), "r#1.%");
    expect(id.split("#")).toHaveLength(3);
  });
});

describe("lastCopy() and the clipboard recorder", () => {
  it("records write and writeText without calling the real clipboard, and restores", async () => {
    const recorders = createDebugRecorders();
    const calls: string[] = [];
    const clipboard: Required<ClipboardLike> = {
      write: async () => {
        calls.push("write");
      },
      writeText: async () => {
        calls.push("writeText");
      },
    };
    const originalWrite = clipboard.write;
    const restore = installClipboardRecorder(clipboard, recorders.setLastCopy);
    const bridge = createDebugBridge(null as unknown as GridRuntime, helpers, { recorders });
    expect(bridge.lastCopy()).toBeNull();

    await clipboard.write([
      {
        types: ["text/plain"],
        getType: async () => ({ text: async () => "a\t1\nb\t2" }),
      },
    ]);
    expect(bridge.lastCopy()).toBe("a\t1\nb\t2");
    await clipboard.writeText("x");
    expect(bridge.lastCopy()).toBe("x");
    expect(calls).toEqual([]);

    restore();
    expect(clipboard.write).toBe(originalWrite);
    expect(bridge.runtime()).toBe("unmounted");
  });
});

describe("createDebugBridgeHost", () => {
  it("is one stable object that reports unmounted between mounts", () => {
    const recorders = createDebugRecorders();
    const host = createDebugBridgeHost(recorders);
    const bridge = host.bridge;
    expect(bridge.runtime()).toBe("unmounted");
    expect(bridge.levels()).toEqual([]);

    const first = createFlat(recorders, CELL_EDITING_GRID, recorders.eventListeners);
    const unmount = host.mount(first, helpers, { events: "installed" });
    expect(bridge.runtime()).toBe("live");
    expect(bridge.levels()).toHaveLength(1);
    unmount();
    first.dispose();
    expect(bridge.runtime()).toBe("unmounted");
    expect(bridge.counters().rootSourceCalls).toBe(1);

    const second = createFlat(recorders);
    const unmountSecond = host.mount(second, helpers);
    expect(bridge.runtime()).toBe("live");
    second.dispose();
    expect(bridge.runtime()).toBe("disposed");
    expect(bridge.counters()).toMatchObject({ rootSourceCalls: 2, dataSourceDisposeCalls: 2 });
    unmountSecond();
    expect(bridge.runtime()).toBe("unmounted");
    for (const value of Object.values(bridge).map((fn) => (fn as () => unknown)())) {
      expectPlainJson(value ?? null);
    }
  });
});
