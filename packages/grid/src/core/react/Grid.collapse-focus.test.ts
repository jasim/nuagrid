// @vitest-environment happy-dom
//
// These grids render with `virtualization: false`: happy-dom has no layout,
// so a virtualized grid (the default) would mount no data columns.

// Focus when a child level that holds DOM focus leaves the page: a collapse,
// or a filter that removes its parent row. The leaving level hands focus to
// the root that holds the cursor, else to the nearest ancestor level (for a
// collapse, the collapsed row's level). Focus outside the grid stays put.
// Bug row 13 of the property-testing plan (git history), owner question 17.

import { StrictMode, act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { columnPreset } from "../../column-preset";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "../runtime/runtime";
import type { GridRuntime } from "../runtime/runtime";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  ROW_PRIMARY_MASTER_DETAIL,
  type GridInteractionConfig,
} from "../types/interaction";
import {
  childPath,
  makeRowId,
  rootPath,
  type GridPath,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { withRowExpansionColumn } from "./cells/ExpandableCellFrame";
import { GridLevel } from "./GridLevel";
import { GridRuntimeProvider } from "./GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { container: HTMLDivElement; root: Root } | null = null;
let outside: HTMLInputElement | null = null;

afterEach(async () => {
  outside?.remove();
  outside = null;
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

// ---- orders -> lines -> parts, every row expanded at load -----------------

const levelsSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [
        withRowExpansionColumn(columnPreset.text({ id: "name", name: "Order" })),
      ],
      options: {},
      childLevels: ["lines"],
      defaultExpanded: true,
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [
        withRowExpansionColumn(columnPreset.text({ id: "name", name: "Line" })),
      ],
      options: {},
      childLevels: ["parts"],
      defaultExpanded: true,
    },
    parts: {
      name: "parts",
      rowHeaderColumn: "none",
      columns: [columnPreset.text({ id: "name", name: "Part" })],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const order = (k: string): TreeNode => ({
  rowKey: k,
  levelName: "orders",
  columns: { name: `Order ${k}` },
  children: {
    lines: ["1", "2"].map((j) => ({
      rowKey: `${k}-${j}`,
      levelName: "lines",
      columns: { name: `Line ${k}-${j}` },
      children: {
        parts: [
          {
            rowKey: `${k}-${j}-a`,
            levelName: "parts",
            columns: { name: `Part ${k}-${j}-a` },
          },
        ],
      },
    })),
  },
});

const noQuery = {
  sortMode: "none",
  filterMode: "none",
  paginationMode: "none",
} as const;

function ordersRuntime(
  interaction: GridInteractionConfig = CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
) {
  return createGridRuntime({
    schema: levelsSchema,
    interaction,
    dataSource: inMemoryGridDataSource<string>({
      schema: levelsSchema,
      tree: ["o1", "o2"].map(order),
      levels: {
        orders: {
          sortMode: "none",
          filterMode: "client",
          paginationMode: "none",
          // The filter is an order name to hide.
          compileFilter: (hide) =>
            hide ? (columns) => columns.name !== hide : undefined,
        },
        lines: noQuery,
        parts: noQuery,
      },
    }),
  });
}

const orders = rootPath("orders");
const linesOf = (o: string) => childPath(orders, o, "lines");
const partsOf = (o: string, j: string) =>
  childPath(linesOf(o), `${o}-${j}`, "parts");

function levelElement(
  runtime: GridRuntime,
  path: GridPath,
  strict: boolean,
): ReactElement {
  const tree = createElement(GridRuntimeProvider, {
    runtime,
    children: createElement(GridLevel, { virtualization: false, path, presentation: "tabular" }),
  });
  return strict ? createElement(StrictMode, null, tree) : tree;
}

async function mount(
  runtime: GridRuntime,
  { path = orders, strict = false }: { path?: GridPath; strict?: boolean } = {},
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(levelElement(runtime, path, strict));
  });
  mounted = { container, root };
  return container;
}

function gridRoot(path: GridPath): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    `[data-grid-part="root"][data-grid-path="${path}"]`,
  );
  if (!el) throw new Error(`no grid root for ${path}`);
  return el;
}

function hasRoot(path: GridPath): boolean {
  return !!document.querySelector(
    `[data-grid-part="root"][data-grid-path="${path}"]`,
  );
}

// The grid path of the focused root, `<body>`, or the focused element's id.
function focused(): string | null {
  const a = document.activeElement;
  if (!a || a === document.body) return "<body>";
  return (
    a.closest("[data-grid-path]")?.getAttribute("data-grid-path") ?? a.id
  );
}

// Places the cell cursor as a click on the cell would; it focuses its root.
async function cursorOn(runtime: GridRuntime, path: GridPath, rowKey: string) {
  await act(async () => {
    runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo({
      path,
      rowId: makeRowId(path, rowKey),
      colId: "name",
    }, "take");
  });
  expect(focused()).toBe(path);
}

function cellCursorPath(runtime: GridRuntime): GridPath | null {
  return (
    runtimeInternalsFor(runtime).coordinator.getState().cellCursor?.path ??
    null
  );
}

// Focus moves into a level without moving the cursor, as a click on its
// header does.
function focusLevel(path: GridPath) {
  gridRoot(path).focus();
  expect(focused()).toBe(path);
}

async function clickChevron(path: GridPath, rowKey: string) {
  const row = gridRoot(path).querySelector(
    `[data-grid-part="row"][data-row-id="${makeRowId(path, rowKey)}"]`,
  );
  const chevron = row?.querySelector<HTMLElement>(
    '[data-grid-part="expand-chevron"]',
  );
  if (!chevron) throw new Error(`no chevron on ${rowKey}`);
  await act(async () => {
    chevron.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
    );
    chevron.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  });
}

// Presses `key` where focus is, after checking focus is in `path`.
async function pressKey(path: GridPath, key: string) {
  expect(focused()).toBe(path);
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

// What `focus()` is called on while `run` runs: a grid path, or an id.
// React restores focus after each commit to the element that had it before,
// when that element is still on the page, so a focus move made during a
// commit does not show in activeElement afterwards. Recording the calls
// catches it.
async function focusCallsDuring(run: () => Promise<void>): Promise<string[]> {
  const calls: string[] = [];
  const original = HTMLElement.prototype.focus;
  const spy = vi
    .spyOn(HTMLElement.prototype, "focus")
    .mockImplementation(function (this: HTMLElement, options) {
      calls.push(this.getAttribute("data-grid-path") ?? this.id ?? this.tagName);
      original.call(this, options);
    });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return calls;
}

function focusOutside() {
  outside = document.createElement("input");
  outside.id = "outside";
  document.body.appendChild(outside);
  outside.focus();
  expect(focused()).toBe("outside");
}

describe("a chevron collapse that unmounts the level holding focus", () => {
  it("moves focus to the root that holds the cursor", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, orders, "o2");
    focusLevel(linesOf("o1"));

    await clickChevron(orders, "o1");

    expect(hasRoot(linesOf("o1"))).toBe(false);
    expect(focused()).toBe(orders);
    expect(cellCursorPath(runtime)).toBe(orders);
  });

  it("moves focus to a sibling child level that holds the cursor", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o2"), "o2-1");
    focusLevel(linesOf("o1"));

    await clickChevron(orders, "o1");

    expect(focused()).toBe(linesOf("o2"));
    expect(cellCursorPath(runtime)).toBe(linesOf("o2"));
  });

  it("moves focus to the row's level when the cursor was inside", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o1"), "o1-2");

    await clickChevron(orders, "o1");

    expect(runtimeInternalsFor(runtime).coordinator.getState().cellCursor)
      .toEqual({ path: orders, rowId: makeRowId(orders, "o1"), colId: "name" });
    expect(focused()).toBe(orders);
  });

  it("moves focus to the collapsed row's level when no level holds the cursor", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    expect(cellCursorPath(runtime)).toBeNull();
    focusLevel(linesOf("o1"));

    await clickChevron(orders, "o1");

    expect(focused()).toBe(orders);
    expect(cellCursorPath(runtime)).toBeNull();
  });

  it("keeps the arrow keys working after the collapse", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, orders, "o1");
    focusLevel(linesOf("o2"));

    await clickChevron(orders, "o2");
    await pressKey(orders, "ArrowDown");


    expect(
      runtimeInternalsFor(runtime).coordinator.getState().cellCursor?.rowId,
    ).toBe(makeRowId(linesOf("o1"), "o1-1"));
  });
});

describe("nested child levels", () => {
  it("moves focus out of a grandchild level when its grandparent row collapses", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, orders, "o2");
    focusLevel(partsOf("o1", "1"));

    await clickChevron(orders, "o1");

    expect(hasRoot(linesOf("o1"))).toBe(false);
    expect(hasRoot(partsOf("o1", "1"))).toBe(false);
    expect(focused()).toBe(orders);
  });

  it("moves focus from a grandchild level to a cursor in another grandchild level", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, partsOf("o2", "2"), "o2-2-a");
    focusLevel(partsOf("o1", "1"));

    await clickChevron(orders, "o1");

    expect(focused()).toBe(partsOf("o2", "2"));
  });

  it("falls back to the collapsed line's level, not the root", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    focusLevel(partsOf("o1", "2"));

    await clickChevron(linesOf("o1"), "o1-2");

    expect(hasRoot(partsOf("o1", "2"))).toBe(false);
    expect(focused()).toBe(linesOf("o1"));
  });

  it("follows a cursor in the grandchild level to the collapsed row", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, partsOf("o1", "1"), "o1-1-a");

    await clickChevron(orders, "o1");

    expect(cellCursorPath(runtime)).toBe(orders);
    expect(focused()).toBe(orders);
  });
});

describe("a collapse made through the API", () => {
  it("moves focus that was inside the unmounted level to the cursor's root", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, orders, "o2");
    focusLevel(linesOf("o1"));

    await act(async () => {
      runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
    });

    expect(focused()).toBe(orders);
  });

  it("does the same for collapseAll", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o2"), "o2-1");
    focusLevel(partsOf("o1", "1"));

    await act(async () => {
      runtime.root.childLevels!.collapseAll();
    });

    expect(hasRoot(linesOf("o1"))).toBe(false);
    expect(hasRoot(linesOf("o2"))).toBe(false);
    expect(cellCursorPath(runtime)).toBe(orders);
    expect(focused()).toBe(orders);
  });

  it("leaves focus outside the grid where it is", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, orders, "o2");
    focusOutside();

    const calls = await focusCallsDuring(() =>
      act(async () => {
        runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
      }),
    );

    expect(calls).toEqual([]);

    expect(focused()).toBe("outside");
  });

  it("leaves focus outside the grid when the cursor was in the collapsed level", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o1"), "o1-1");
    focusOutside();

    const calls = await focusCallsDuring(() =>
      act(async () => {
        runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
      }),
    );

    expect(calls).toEqual([]);

    expect(cellCursorPath(runtime)).toBe(orders);
    expect(focused()).toBe("outside");
  });

  it("leaves focus in the root that holds it when another row collapses", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o2"), "o2-1");

    const calls = await focusCallsDuring(() =>
      act(async () => {
        runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
      }),
    );

    expect(calls).toEqual([]);
    expect(focused()).toBe(linesOf("o2"));
  });

  it("leaves focus in a sibling child level when the cursor's level collapses", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o1"), "o1-1");
    focusLevel(linesOf("o2"));

    const calls = await focusCallsDuring(() =>
      act(async () => {
        runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
      }),
    );

    expect(calls).toEqual([]);
    expect(cellCursorPath(runtime)).toBe(orders);
    expect(focused()).toBe(linesOf("o2"));
  });
});

describe("a filter that removes the parent row of the focused level", () => {
  it("moves focus to the filtered level when the cursor was inside", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o1"), "o1-1");

    await act(async () => {
      await runtime.root.data.query!.filter!.set("Order o1");
    });

    expect(hasRoot(linesOf("o1"))).toBe(false);
    expect(focused()).toBe(orders);
  });

  it("leaves focus outside the grid where it is", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o1"), "o1-1");
    focusOutside();

    const calls = await focusCallsDuring(() =>
      act(async () => {
        await runtime.root.data.query!.filter!.set("Order o1");
      }),
    );

    expect(calls).toEqual([]);

    expect(focused()).toBe("outside");
  });
});

describe("a keyboard collapse", () => {
  it("keeps focus on the root where Left collapsed the row", async () => {
    const runtime = ordersRuntime(ROW_PRIMARY_MASTER_DETAIL);
    await mount(runtime);
    await act(async () => {
      runtimeInternalsFor(runtime).cursorManager.moveRowCursorTo({
        path: orders,
        rowId: makeRowId(orders, "o1"),
      }, "take");
    });
    expect(focused()).toBe(orders);

    const calls = await focusCallsDuring(() => pressKey(orders, "ArrowLeft"));

    expect(hasRoot(linesOf("o1"))).toBe(false);
    expect(calls).toEqual([]);
    expect(focused()).toBe(orders);
  });

  it("keeps focus on a child level where Left collapsed a line", async () => {
    const runtime = ordersRuntime(ROW_PRIMARY_MASTER_DETAIL);
    await mount(runtime);
    await act(async () => {
      runtimeInternalsFor(runtime).cursorManager.moveRowCursorTo({
        path: linesOf("o1"),
        rowId: makeRowId(linesOf("o1"), "o1-1"),
      }, "take");
    });
    expect(focused()).toBe(linesOf("o1"));
    const calls = await focusCallsDuring(() => pressKey(linesOf("o1"), "ArrowLeft"));
    expect(hasRoot(partsOf("o1", "1"))).toBe(false);
    expect(calls).toEqual([]);
    expect(focused()).toBe(linesOf("o1"));
  });
});

describe("a root level the app unmounts", () => {
  it("focuses nothing, even with focus in a child level", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o1"), "o1-1");
    const { root, container } = mounted!;

    const calls = await focusCallsDuring(() => act(async () => root.unmount()));

    expect(calls).toEqual([]);
    container.remove();
    mounted = null;

    expect(focused()).toBe("<body>");
  });
});

describe("under StrictMode", () => {
  // StrictMode mounts, cleans up and mounts each effect again; the cleanup
  // that hands focus on must not move focus then, and must still act on a
  // real unmount.
  it("does not move focus when effects re-run on mount", async () => {
    // A cursor in a child level gives the cleanup somewhere to send focus
    // while the other child levels' effects re-run. Placed before mount,
    // without a focus request, so nothing else focuses on mount.
    const runtime = ordersRuntime();
    runtimeInternalsFor(runtime).cursorManager.relocateCellCursor(
      { path: linesOf("o2"), rowId: makeRowId(linesOf("o2"), "o2-1"), colId: "name" },
    );
    focusOutside();

    const calls = await focusCallsDuring(async () => {
      await mount(runtime, { strict: true });
    });

    expect(calls).toEqual([]);
    expect(focused()).toBe("outside");
  });

  it("moves focus out of a collapsed child level", async () => {
    const runtime = ordersRuntime();
    await mount(runtime, { strict: true });
    await cursorOn(runtime, orders, "o2");
    focusLevel(partsOf("o1", "1"));

    await clickChevron(orders, "o1");

    expect(hasRoot(linesOf("o1"))).toBe(false);
    expect(focused()).toBe(orders);
  });
});

describe("an editor open in a child level that collapses", () => {
  it("commits and moves focus to the row's level after an API collapse", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, linesOf("o1"), "o1-1");
    const lines = linesOf("o1");
    await act(async () => {
      runtimeInternalsFor(runtime).controllerFor(lines).startEdit(
        { rowId: makeRowId(lines, "o1-1"), colId: "name" },
        "type",
        "X",
      );
    });
    expect(document.activeElement?.getAttribute("data-grid-part")).toBe(
      "editor-input",
    );

    await act(async () => {
      runtime.root.childLevels!.collapse(makeRowId(orders, "o1"));
    });

    expect(document.querySelector('[data-grid-part="editor-input"]')).toBeNull();
    expect(cellCursorPath(runtime)).toBe(orders);
    expect(focused()).toBe(orders);
    expect(
      runtime.level(lines).displayedRow(makeRowId(lines, "o1-1"))?.columns.name,
    ).toBe("X");
  });

  it("moves focus from an editor two levels down to the collapsed row's level", async () => {
    const runtime = ordersRuntime();
    await mount(runtime);
    await cursorOn(runtime, partsOf("o1", "2"), "o1-2-a");
    const parts = partsOf("o1", "2");
    await act(async () => {
      runtimeInternalsFor(runtime).controllerFor(parts).startEdit(
        { rowId: makeRowId(parts, "o1-2-a"), colId: "name" },
        "type",
        "Y",
      );
    });

    await clickChevron(orders, "o1");

    expect(hasRoot(parts)).toBe(false);
    expect(focused()).toBe(orders);
  });
});

describe("a mounted level whose path changes", () => {
  // Two standalone levels: o2's lines hold the cursor, and a parts level
  // holds focus. Changing the parts level's path keeps its root on the page,
  // so the grid must not hand focus to the cursor's root.
  function twoLevels(runtime: GridRuntime, partsPath: GridPath) {
    return createElement(GridRuntimeProvider, {
      runtime,
      children: [
        createElement(GridLevel, {
          virtualization: false,
          key: "cursor",
          path: linesOf("o2"),
          presentation: "tabular",
        }),
        createElement(GridLevel, {
          virtualization: false,
          key: "focus",
          path: partsPath,
          presentation: "tabular",
        }),
      ],
    });
  }

  it("keeps focus on the root, which stays on the page", async () => {
    const runtime = ordersRuntime();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted = { container, root };
    await act(async () => {
      root.render(twoLevels(runtime, partsOf("o1", "1")));
    });
    await cursorOn(runtime, linesOf("o2"), "o2-1");
    focusLevel(partsOf("o1", "1"));
    const before = document.activeElement;

    const calls = await focusCallsDuring(() =>
      act(async () => {
        root.render(twoLevels(runtime, partsOf("o1", "2")));
      }),
    );

    expect(calls).toEqual([]);
    expect(document.activeElement).toBe(before);
    expect(focused()).toBe(partsOf("o1", "2"));
  });
});
