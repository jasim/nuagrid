// @vitest-environment happy-dom

// An open editor whose row stops being displayed closes: it commits the
// value it holds when the row is hidden (a collapse, a filter) or leaves
// the rows a fetch brings (a refetch, a sort, a page turn). Only a removal
// the grid made itself cancels it. Bug row 02 of
// the property-testing plan (git history).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { columnPreset } from "../../../column-preset";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import type {
  CommitOp,
  GridDataSource,
  LevelDataSource,
} from "../../data-sources/types";
import type { SortDescriptor } from "../../pipeline/types";
import { syncGridDataSource } from "../../sync/level";
import { createGridRuntime, runtimeInternalsFor } from "../../runtime/runtime";
import type { GridRuntime } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import {
  childPath,
  makeLevelRowId,
  makeRowId,
  rootPath,
  type GridPath,
} from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { CellEditorProps, GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { container: HTMLDivElement; root: Root } | null = null;

afterEach(async () => {
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

async function mount(runtime: GridRuntime, path: GridPath) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(GridRuntimeProvider, {
        runtime,
        children: createElement(GridLevel, { path, presentation: "tabular" }),
      }),
    );
  });
  mounted = { container, root };
  return container;
}

// Opens an editor as typing `typed` on the cell would: the editor starts with
// the typed text and holds focus.
async function typeInto(
  runtime: GridRuntime,
  path: GridPath,
  rowKey: string,
  typed: string,
) {
  const controller = runtimeInternalsFor(runtime).controllerFor(path);
  await act(async () => {
    controller.startEdit(
      { rowId: makeRowId(path, rowKey), colId: "name" },
      "type",
      typed,
    );
  });
  const input = document.activeElement;
  expect(input?.getAttribute("data-grid-part")).toBe("editor-input");
  expect((input as HTMLInputElement).value).toBe(typed);
}

function editing(runtime: GridRuntime, path: GridPath) {
  return runtimeInternalsFor(runtime).controllerFor(path).getState().editing;
}

function editorInputs(): number {
  return document.querySelectorAll('[data-grid-part="editor-input"]').length;
}

// Focus rests on a grid level's container, not on `<body>` or an editor.
function focusedGridPath(): string | null {
  return (
    document.activeElement?.getAttribute("data-grid-path") ??
    (document.activeElement === document.body ? "<body>" : null)
  );
}

function nameOf(runtime: GridRuntime, path: GridPath, rowKey: string) {
  return runtime.level(path).displayedRow(makeRowId(path, rowKey))?.columns
    .name;
}

// ---- Orders that expand into lines ---------------------------------------

const ordersSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [columnPreset.text({ id: "name", name: "Order" })],
      options: {},
      childLevels: ["lines"],
      defaultExpanded: true,
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [columnPreset.text({ id: "name", name: "Line" })],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const order = (k: string): TreeNode => ({
  rowKey: k,
  levelName: "orders",
  columns: { name: `Order ${k}`, code: k, keep: true },
  children: {
    lines: [
      { rowKey: `${k}-1`, levelName: "lines", columns: { name: `Line ${k}-1` } },
      { rowKey: `${k}-2`, levelName: "lines", columns: { name: `Line ${k}-2` } },
    ],
  },
});

function ordersDataSource() {
  return inMemoryGridDataSource<string>({
    schema: ordersSchema,
    tree: ["o1", "o2", "o3"].map(order),
    levels: {
      orders: {
        sortMode: "none",
        filterMode: "client",
        paginationMode: "none",
        // The filter is the code of an order to hide: not a column the
        // tests edit, so a saved edit doesn't bring its row back.
        compileFilter: (hide) =>
          hide ? (columns) => columns.code !== hide : undefined,
      },
      lines: { sortMode: "none", filterMode: "none", paginationMode: "none" },
    },
  });
}

function ordersRuntime(on?: Parameters<typeof createGridRuntime>[0]["on"]) {
  return createGridRuntime({
    schema: ordersSchema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    on,
    dataSource: ordersDataSource(),
  });
}

const orders = rootPath("orders");
const linesOf = (orderKey: string) => childPath(orders, orderKey, "lines");

describe("an editor whose row is hidden by a collapse", () => {
  it("commits the typed text when its row's parent collapses", async () => {
    const runtime = ordersRuntime();
    await mount(runtime, orders);
    await typeInto(runtime, linesOf("o1"), "o1-1", "X");

    await act(async () => {
      runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
    });

    expect(editing(runtime, linesOf("o1"))).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(nameOf(runtime, linesOf("o1"), "o1-1")).toBe("X");
  });

  it("does not reopen the editor or take focus when the row returns", async () => {
    const runtime = ordersRuntime();
    const container = await mount(runtime, orders);
    await typeInto(runtime, linesOf("o1"), "o1-1", "X");
    await act(async () => {
      runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
    });
    const elsewhere = document.createElement("button");
    container.after(elsewhere);
    elsewhere.focus();

    await act(async () => {
      runtime.root.childLevels!.expand(makeRowId(orders, "o1"));
    });

    expect(editing(runtime, linesOf("o1"))).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("closes an editor that does not commit on blur", async () => {
    // A select editor cancels on blur. The grid cannot read its value, so the
    // edit is cancelled rather than left open on the hidden row.
    function CancelOnBlurEditor(props: CellEditorProps) {
      return createElement("input", {
        "data-grid-part": "editor-input",
        autoFocus: true,
        defaultValue: "pending",
        onBlur: () => {},
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === "Escape") props.cancel();
        },
      });
    }
    const schema = {
      ...ordersSchema,
      levels: {
        ...ordersSchema.levels,
        lines: {
          ...ordersSchema.levels.lines,
          columns: [
            {
              ...columnPreset.text({ id: "name", name: "Line" }),
              edit: { editor: CancelOnBlurEditor, startsOn: ["enter"] },
            },
          ],
        },
      },
    } satisfies GridSchema;
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource<string>({
        schema,
        tree: ["o1"].map(order),
        levels: {
          orders: { sortMode: "none", filterMode: "none", paginationMode: "none" },
          lines: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        },
      }),
    });
    await mount(runtime, orders);
    await act(async () => {
      runtimeInternalsFor(runtime)
        .controllerFor(linesOf("o1"))
        .startEdit({ rowId: makeRowId(linesOf("o1"), "o1-1"), colId: "name" }, "enter");
    });
    expect(editorInputs()).toBe(1);

    await act(async () => {
      runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
    });

    expect(editing(runtime, linesOf("o1"))).toBeNull();
    expect(nameOf(runtime, linesOf("o1"), "o1-1")).toBe("Line o1-1");
  });
});

describe("an editor whose row is hidden by a filter", () => {
  it("commits the typed text and returns focus to the grid", async () => {
    const runtime = ordersRuntime();
    await mount(runtime, orders);
    await typeInto(runtime, orders, "o2", "Y");

    await act(async () => {
      await runtime.root.data.query!.filter!.set("o2");
    });

    expect(editing(runtime, orders)).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(nameOf(runtime, orders, "o2")).toBeUndefined();
    expect(focusedGridPath()).toBe(orders);

    await act(async () => {
      await runtime.root.data.query!.filter!.set(undefined);
    });
    expect(nameOf(runtime, orders, "o2")).toBe("Y");
    expect(editorInputs()).toBe(0);
  });

  it("commits an editor in a child level of the filtered level", async () => {
    // Asserted on the `saved` event, and on the row once its parent row
    // comes back.
    const committed: unknown[] = [];
    const runtime = ordersRuntime({
      saved: (event) => committed.push(event),
    });
    await mount(runtime, orders);
    await typeInto(runtime, linesOf("o2"), "o2-1", "Z");

    await act(async () => {
      await runtime.root.data.query!.filter!.set("o2");
    });

    expect(editing(runtime, linesOf("o2"))).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(committed).toEqual([
      expect.objectContaining({
        path: linesOf("o2"),
        op: expect.objectContaining({
          kind: "set",
          rowKey: "o2-1",
          colId: "name",
          value: "Z",
        }),
      }),
    ]);

    await act(async () => {
      await runtime.root.data.query!.filter!.set(undefined);
    });
    expect(nameOf(runtime, linesOf("o2"), "o2-1")).toBe("Z");
  });
});

// ---- A tree level ---------------------------------------------------------

const accountsSchema = {
  rootLevel: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      rowHeaderColumn: "none",
      columns: [columnPreset.text({ id: "name", name: "Name" })],
      options: {},
      childLevels: [],
      tree: { parentKeyField: "parent_id" },
    },
  },
} satisfies GridSchema;

const account = (rowKey: string, parent: string | null): TreeNode => ({
  rowKey,
  levelName: "accounts",
  columns: { name: `Account ${rowKey}`, parent_id: parent },
});

describe("an editor on a tree row whose ancestor collapses", () => {
  it("commits the typed text without throwing", async () => {
    const schema = accountsSchema;
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource<string>({
        schema,
        // a > b > c > d
        tree: [
          account("a", null),
          account("b", "a"),
          account("c", "b"),
          account("d", "c"),
        ],
        levels: {
          accounts: { sortMode: "none", filterMode: "none", paginationMode: "none" },
        },
      }),
    });
    const accounts = rootPath("accounts");
    await mount(runtime, accounts);
    await typeInto(runtime, accounts, "d", "W");

    await act(async () => {
      runtime.root.tree!.collapse(makeRowId(accounts, "b"));
    });

    expect(editing(runtime, accounts)).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(focusedGridPath()).toBe(accounts);
    await act(async () => {
      runtime.root.tree!.expand(makeRowId(accounts, "b"));
    });
    expect(nameOf(runtime, accounts, "d")).toBe("W");
    expect(editorInputs()).toBe(0);

    // A write reaches any row the level holds, hidden or not; a row the
    // level does not hold is rejected.
    await act(async () => {
      runtime.root.tree!.collapse(makeRowId(accounts, "b"));
    });
    runtime.root.writeCell(
      { rowId: makeRowId(accounts, "d"), colId: "name" },
      "V",
    );
    await act(async () => {
      runtime.root.tree!.expand(makeRowId(accounts, "b"));
    });
    expect(nameOf(runtime, accounts, "d")).toBe("V");
    expect(() =>
      runtime.root.writeCell(
        { rowId: makeRowId(accounts, "zz"), colId: "name" },
        "V",
      ),
    ).toThrow(/no row/);
  });
});

// ---- A refetch ------------------------------------------------------------

// A journals level on a server the test drives: the server saves each set
// it is sent, and `publish` changes the keys it holds (another client's
// change), which the adapter reports. `nextPageIs` sets the keys a sort or a
// page turn brings.
function journalsServer() {
  const journals = rootPath("journals");
  const saved = new Map<string, unknown>();
  const node = (rowKey: string): TreeNode => ({
    rowKey,
    levelName: "journals",
    columns: { name: saved.get(rowKey) ?? rowKey },
  });
  let keys = ["J1", "J2"];
  let nextPage = ["J3", "J4"];
  let sort: readonly SortDescriptor[] | undefined;
  const writes: CommitOp[] = [];
  let rowsChanged: ((path: GridPath) => void) | undefined;
  const dataSource = syncGridDataSource({
    rootPath: journals,
    level: () => ({
      request: () => ({ keys, sort }),
      fetch: () => ({
        request: { keys, sort },
        answer: { nodes: keys.map(node) },
      }),
      commit: (ops) => {
        writes.push(...ops);
        for (const op of ops) {
          if (op.kind === "set") saved.set(op.rowKey, op.value);
        }
        return ops.map(() => ({ status: "fulfilled" as const, value: {} }));
      },
      query: {
        sort: {
          current: () => sort,
          // The sorted page holds other rows.
          set: (next) => {
            sort = next;
            keys = nextPage;
            return "changed";
          },
        },
      },
    }),
    canHaveChildRows: () => false,
    refreshDelay: 0,
    onRowsChanged: (notify) => {
      rowsChanged = notify;
      return () => {
        rowsChanged = undefined;
      };
    },
  });
  const schema = {
    rootLevel: "journals",
    levels: {
      journals: {
        name: "journals",
        rowHeaderColumn: "none",
        columns: [columnPreset.text({ id: "name", name: "Name" })],
        options: {},
        childLevels: [],
      },
    },
  } satisfies GridSchema;
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource,
  });
  return {
    runtime,
    writes,
    publish(next: string[]) {
      keys = next;
      rowsChanged?.(journals);
    },
    nextPageIs(next: string[]) {
      nextPage = next;
    },
    // A page turn: the host sets the page it keeps, and refetches.
    async turnPage() {
      keys = nextPage;
      await runtime.root.data.query!.refetch!();
    },
  };
}

describe("an editor whose row a refetch removes", () => {
  const journals = rootPath("journals");

  // An edit on a row another client's change drops is saved (it was
  // cancelled before the snapshot causal design).
  it("saves the typed text and returns focus to the grid", async () => {
    const { runtime, writes, publish } = journalsServer();
    await mount(runtime, journals);
    await typeInto(runtime, journals, "J2", "V");

    await act(async () => publish(["J1"]));

    expect(editing(runtime, journals)).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(writes).toEqual([
      expect.objectContaining({ kind: "set", rowKey: "J2", colId: "name", value: "V" }),
    ]);
    expect(focusedGridPath()).toBe(journals);

    await act(async () => publish(["J1", "J2"]));
    expect(editorInputs()).toBe(0);
    expect(nameOf(runtime, journals, "J2")).toBe("V");
  });

  it("leaves the editor open when the row stays", async () => {
    const { runtime, publish } = journalsServer();
    await mount(runtime, journals);
    await typeInto(runtime, journals, "J2", "V");

    await act(async () => publish(["J2", "J1"]));

    expect(editing(runtime, journals)?.coord.rowId).toBe(
      makeRowId(journals, "J2"),
    );
    expect(editorInputs()).toBe(1);
  });
});

// ---- A sort or refetch the host asks for -----------------------------------

// A paged source: a sort, or a refetch after the host turned the page,
// fetches the page the source now shows, which can leave out the edited
// row.
describe("an editor whose row a sort or refetch takes off the page", () => {
  const journals = rootPath("journals");

  it("saves the typed text before a sort takes the row off the page", async () => {
    const { runtime, writes } = journalsServer();
    await mount(runtime, journals);
    await typeInto(runtime, journals, "J2", "V");

    await act(async () => {
      await runtime.root.data.query!.sort!.set([
        { colId: "name", direction: "desc" },
      ]);
    });

    expect(editing(runtime, journals)).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(writes).toEqual([
      expect.objectContaining({ kind: "set", rowKey: "J2", colId: "name", value: "V" }),
    ]);
    expect(focusedGridPath()).toBe(journals);
  });

  it("saves the typed text before a refetch (a page turn) takes the row off the page", async () => {
    const { runtime, writes, turnPage } = journalsServer();
    await mount(runtime, journals);
    await typeInto(runtime, journals, "J2", "V");

    await act(async () => {
      await turnPage();
    });

    expect(editing(runtime, journals)).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(writes).toEqual([
      expect.objectContaining({ kind: "set", rowKey: "J2", colId: "name", value: "V" }),
    ]);
    expect(focusedGridPath()).toBe(journals);
  });

  // A query no longer saves an open editor before it runs: an editor whose
  // row the refetch keeps stays open, and nothing is written yet.
  it("leaves the edit open on a refetch that keeps the row", async () => {
    const { runtime, writes, nextPageIs, turnPage } = journalsServer();
    nextPageIs(["J1", "J2"]);
    await mount(runtime, journals);
    await typeInto(runtime, journals, "J2", "V");

    await act(async () => {
      await turnPage();
    });

    expect(editing(runtime, journals)?.coord.rowId).toBe(
      makeRowId(journals, "J2"),
    );
    expect(editorInputs()).toBe(1);
    expect(writes).toEqual([]);
  });
});

// ---- Which levels a refetch saves -----------------------------------------

// The orders grid, each level's `refetch` counting its calls.
function refetchingOrdersRuntime(
  on?: Parameters<typeof createGridRuntime>[0]["on"],
) {
  const refetched: string[] = [];
  const inner = ordersDataSource();
  const withRefetch = (
    source: LevelDataSource,
    label: string,
  ): LevelDataSource => ({
    ...source,
    query: {
      ...source.query,
      refetch: (opts) => {
        refetched.push(label);
        return source.query!.refetch!(opts);
      },
    },
  });
  const dataSource: GridDataSource = {
    rootSource: () => withRefetch(inner.rootSource(), "orders"),
    resolveChild: (parentPath, parentRowKey, childLevelName) =>
      withRefetch(
        inner.resolveChild(parentPath, parentRowKey, childLevelName),
        parentRowKey,
      ),
    canHaveChildRows: (parentPath, node, childLevelName) =>
      inner.canHaveChildRows(parentPath, node, childLevelName),
    dispose: () => inner.dispose(),
  };
  const runtime = createGridRuntime({
    schema: ordersSchema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    on,
    dataSource,
  });
  return { runtime, refetched };
}

describe("a refetch through level.data.query", () => {
  // A refetch no longer saves the editors at and below its level before it
  // runs: one whose row stays stays open, and nothing is written.
  it("leaves an editor in a child level of the refetched level open", async () => {
    const committed: unknown[] = [];
    const { runtime } = refetchingOrdersRuntime({
      saved: (event) => committed.push(event),
    });
    await mount(runtime, orders);
    await typeInto(runtime, linesOf("o2"), "o2-1", "Z");

    await act(async () => {
      await runtime.root.data.query!.refetch!();
    });

    expect(editing(runtime, linesOf("o2"))?.coord.rowId).toBe(
      makeRowId(linesOf("o2"), "o2-1"),
    );
    expect(editorInputs()).toBe(1);
    expect(committed).toEqual([]);
  });

  it("leaves an editor in the level above the refetched one open", async () => {
    const { runtime, refetched } = refetchingOrdersRuntime();
    await mount(runtime, orders);
    await typeInto(runtime, orders, "o2", "Y");

    await act(async () => {
      await runtime.level(linesOf("o1")).data.query!.refetch!();
    });

    expect(refetched).toEqual(["o1"]);
    expect(editing(runtime, orders)?.coord.rowId).toBe(
      makeRowId(orders, "o2"),
    );
    expect(editorInputs()).toBe(1);
  });

  it("is not made by the settle after a removal, so an edit on another row stays open", async () => {
    const { runtime, refetched } = refetchingOrdersRuntime();
    await mount(runtime, orders);
    // The cursor rests on the edit, so the removal's own cursor plan does
    // not move it (a cursor move saves the edit it leaves).
    await act(async () => {
      runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo(
        { path: orders, rowId: makeRowId(orders, "o2"), colId: "name" },
        "take",
      );
    });
    await typeInto(runtime, orders, "o2", "Y");

    await act(async () => {
      await runtime.root.removeRow("o3");
    });

    // The removal's refresh is the data source's own fetch, not
    // `level.data.query.refetch`.
    expect(refetched).toEqual([]);
    expect(nameOf(runtime, orders, "o3")).toBeUndefined();
    expect(editing(runtime, orders)?.coord.rowId).toBe(
      makeRowId(orders, "o2"),
    );
    expect(editorInputs()).toBe(1);
  });
});

// ---- Focus when an edit closes -----------------------------------------------

describe("focus when an edit closes", () => {
  it("returns to the grid when focus was in the editor", async () => {
    const runtime = ordersRuntime();
    await mount(runtime, orders);
    await typeInto(runtime, orders, "o2", "Y");

    await act(async () => {
      runtimeInternalsFor(runtime).controllerFor(orders).cancelEdit();
    });

    expect(editorInputs()).toBe(0);
    expect(focusedGridPath()).toBe(orders);
  });

  it("stays where the user moved it when the editor commits on blur", async () => {
    const runtime = ordersRuntime();
    const container = await mount(runtime, orders);
    await typeInto(runtime, orders, "o2", "Y");
    const elsewhere = document.createElement("button");
    container.after(elsewhere);

    // React restores focus after a commit to the element that had it
    // before, so a wrong move to the grid while the editor closes would not
    // show in activeElement. Record the focus() calls the close makes.
    const original = HTMLElement.prototype.focus;
    const focusedByGrid: Element[] = [];
    const spy = vi
      .spyOn(HTMLElement.prototype, "focus")
      .mockImplementation(function (this: HTMLElement, options) {
        if (this !== elsewhere) focusedByGrid.push(this);
        original.call(this, options);
      });
    try {
      await act(async () => {
        elsewhere.focus();
      });
    } finally {
      spy.mockRestore();
    }

    expect(focusedByGrid).toEqual([]);
    expect(editing(runtime, orders)).toBeNull();
    expect(nameOf(runtime, orders, "o2")).toBe("Y");
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});

// ---- A commit whose write throws ---------------------------------------------

// The grid closes the edit as part of a collapse or a filter. A write that
// throws is reported, and the collapse or filter still completes.
describe("an edit the grid closes whose write throws", () => {
  // A source whose write verb throws on every edit.
  function refusingRuntime(errors: unknown[]) {
    const inner = inMemoryGridDataSource<string>({
      schema: ordersSchema,
      tree: ["o1", "o2", "o3"].map(order),
      levels: {
        orders: {
          sortMode: "none",
          filterMode: "client",
          paginationMode: "none",
          compileFilter: (hide) =>
            hide ? (columns) => columns.name !== hide : undefined,
        },
        lines: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    });
    const refusing = (source: LevelDataSource): LevelDataSource => ({
      ...source,
      write: source.write && {
        ...source.write,
        edit: () => {
          throw new Error("write refused");
        },
      },
    });
    return createGridRuntime({
      schema: ordersSchema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: {
        ...inner,
        rootSource: () => refusing(inner.rootSource()),
        resolveChild: (path, rowKey, name) =>
          refusing(inner.resolveChild(path, rowKey, name)),
      },
      onObserverError: (error) => errors.push(error),
    });
  }

  const levelsInDom = (path: GridPath) =>
    document.querySelectorAll(`[data-grid-path="${path}"]`).length;

  it("still collapses the parent of the edited row", async () => {
    const errors: unknown[] = [];
    const runtime = refusingRuntime(errors);
    await mount(runtime, orders);
    await typeInto(runtime, linesOf("o1"), "o1-1", "x");

    await act(async () => {
      runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
    });

    expect(runtime.root.childLevels!.isExpanded(makeRowId(orders, "o1"))).toBe(
      false,
    );
    expect(levelsInDom(linesOf("o1"))).toBe(0);
    expect(editing(runtime, linesOf("o1"))).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(errors.map(String)).toEqual(["Error: write refused"]);
  });

  it("still applies a filter over the edited row", async () => {
    const errors: unknown[] = [];
    const runtime = refusingRuntime(errors);
    await mount(runtime, orders);
    await typeInto(runtime, orders, "o3", "x");

    await act(async () => {
      await runtime.root.data.query!.filter!.set("Order o3");
    });

    expect(nameOf(runtime, orders, "o3")).toBeUndefined();
    expect(editing(runtime, orders)).toBeNull();
    expect(editorInputs()).toBe(0);
    expect(errors.map(String)).toEqual(["Error: write refused"]);
  });

  it("still collapses a tree ancestor when the source refuses the write", async () => {
    const errors: unknown[] = [];
    const schema = accountsSchema;
    const inner = inMemoryGridDataSource<string>({
      schema,
      tree: [account("a", null), account("b", "a")],
      levels: {
        accounts: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    });
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: {
        ...inner,
        rootSource: () => {
          const source = inner.rootSource();
          return {
            ...source,
            write: source.write && {
              ...source.write,
              edit: () => {
                throw new Error("write refused");
              },
            },
          };
        },
      },
      onObserverError: (error) => errors.push(error),
    });
    const accounts = rootPath("accounts");
    await mount(runtime, accounts);
    await typeInto(runtime, accounts, "b", "W");

    await act(async () => {
      runtime.root.tree!.collapse(makeRowId(accounts, "a"));
    });

    expect(
      document.querySelectorAll(`[data-row-id="${makeRowId(accounts, "b")}"]`)
        .length,
    ).toBe(0);
    expect(editorInputs()).toBe(0);
    expect(editing(runtime, accounts)).toBeNull();
    expect(errors.map(String)).toEqual(["Error: write refused"]);
    expect(focusedGridPath()).toBe(accounts);
  });
});
