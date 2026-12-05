// @vitest-environment happy-dom
//
// These grids render with `virtualization: false`: happy-dom has no layout,
// so a virtualized grid (the default) would mount no data columns.

// Focus when a row that holds DOM focus on one of its own controls leaves the
// page because its level hid it (a tree collapse in the same level): focus
// moves to the level's root, so the keyboard keeps reaching the grid.
// Focus elsewhere stays put, a re-render that keeps the row moves no focus,
// and when the row leaves with its whole level the level's own rule decides.
// Bug 54 (repro r9), the bug 13 ruling applied to a row
// (internal/level-roots.ts).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import {
  createGridRuntime,
  runtimeInternalsFor,
  type GridRuntime,
} from "../../runtime/runtime";
import {
  childPath,
  makeRowId,
  rootPath,
  type GridPath,
} from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { ColumnSchema, GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";
import { withRowExpansionColumn } from "./ExpandableCellFrame";
import { withTreeColumn } from "./TreeCellFrame";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const path = rootPath("accounts");
const id = (key: string) => makeRowId(path, key);

// A column whose cell holds a control of the row, as the row-selection
// checkbox does.
const actionColumn: ColumnSchema = {
  id: "action",
  name: "Action",
  renderCell: ({ row }) =>
    createElement("button", { type: "button", "data-testid": row.id }, "Open"),
};

const schema: GridSchema = {
  rootLevel: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      rowHeaderColumn: "none",
      columns: [
        withTreeColumn({
          id: "name",
          name: "Account",
          renderCell: ({ value }) => String(value ?? ""),
        }),
        actionColumn,
      ],
      options: {},
      childLevels: [],
      tree: { parentKeyField: "parent_id" },
    },
  },
};

const nodes: TreeNode[] = [
  { rowKey: "1", levelName: "accounts", columns: { name: "Assets" } },
  {
    rowKey: "2",
    levelName: "accounts",
    columns: { name: "Checking", parent_id: 1 },
  },
  { rowKey: "3", levelName: "accounts", columns: { name: "Equity" } },
];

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

function treeRuntime(): GridRuntime {
  return createGridRuntime({
    schema,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: nodes,
      levels: {
        accounts: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    }),
  });
}

function levelElement(runtime: GridRuntime, levelPath: GridPath) {
  return createElement(GridRuntimeProvider, {
    runtime,
    children: createElement(GridLevel, {
      virtualization: false,
      path: levelPath,
      presentation: "tabular",
    }),
  });
}

async function mount(runtime: GridRuntime, levelPath: GridPath = path) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(levelElement(runtime, levelPath)));
  mounted = { container, root };
}

async function renderTree(): Promise<GridRuntime> {
  const runtime = treeRuntime();
  await mount(runtime);
  return runtime;
}

// The grid paths `focus()` is called on while `run` runs. React restores
// focus after a commit to the element that had it, when that element is still
// on the page, so a focus move made during a commit does not show in
// activeElement afterwards; recording the calls catches it.
async function focusCallsDuring(run: () => Promise<void>): Promise<string[]> {
  const calls: string[] = [];
  const original = HTMLElement.prototype.focus;
  const spy = vi
    .spyOn(HTMLElement.prototype, "focus")
    .mockImplementation(function (this: HTMLElement, options) {
      calls.push(this.getAttribute("data-grid-path") ?? this.tagName);
      original.call(this, options);
    });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return calls;
}

function rowElement(rowKey: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-row-id="${id(rowKey)}"]`);
}

function focusRowControl(rowKey: string): HTMLElement {
  const control = rowElement(rowKey)?.querySelector<HTMLElement>(
    `[data-testid="${id(rowKey)}"]`,
  );
  if (!control) throw new Error(`no control in row ${rowKey}`);
  control.focus();
  expect(document.activeElement).toBe(control);
  return control;
}

function levelRoot(): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    `[data-grid-part="root"][data-grid-path="${path}"]`,
  );
  if (!el) throw new Error("no level root");
  return el;
}

async function collapse(runtime: GridRuntime, rowKey: string) {
  await act(async () => runtime.level(path).tree!.collapse(id(rowKey)));
}

describe("a tree collapse that hides the row holding focus", () => {
  it("moves focus to the level's root (runtime collapse)", async () => {
    const runtime = await renderTree();
    focusRowControl("2");

    await collapse(runtime, "1");

    expect(rowElement("2")).toBeNull();
    expect(document.activeElement).toBe(levelRoot());
  });

  it("moves focus to the level's root (chevron click)", async () => {
    await renderTree();
    focusRowControl("2");
    const chevron = rowElement("1")?.querySelector<HTMLElement>(
      '[data-grid-part="tree-chevron"]',
    );
    if (!chevron) throw new Error("no chevron on row 1");

    await act(async () => {
      chevron.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      chevron.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });

    expect(rowElement("2")).toBeNull();
    expect(document.activeElement).toBe(levelRoot());
  });
});

describe("focus the collapse does not take", () => {
  it("leaves focus on a row that stays", async () => {
    const runtime = await renderTree();
    const control = focusRowControl("3");

    const calls = await focusCallsDuring(() => collapse(runtime, "1"));

    expect(rowElement("2")).toBeNull();
    expect(calls).toEqual([]);
    expect(document.activeElement).toBe(control);
  });

  it("leaves focus outside the grid where it is", async () => {
    const runtime = await renderTree();
    outside = document.createElement("input");
    document.body.append(outside);
    outside.focus();

    const calls = await focusCallsDuring(() => collapse(runtime, "1"));

    expect(rowElement("2")).toBeNull();
    expect(calls).toEqual([]);
    expect(document.activeElement).toBe(outside);
  });
});

describe("a re-render that keeps the focused row", () => {
  it("under a new runtime moves no focus and blurs nothing", async () => {
    await renderTree();
    const control = focusRowControl("3");
    const blurs: string[] = [];
    control.addEventListener("blur", () => blurs.push("blur"));
    const next = treeRuntime();

    const calls = await focusCallsDuring(async () => {
      await act(async () => mounted!.root.render(levelElement(next, path)));
    });

    expect(rowElement("3")?.contains(control)).toBe(true);
    expect(calls).toEqual([]);
    expect(blurs).toEqual([]);
    expect(document.activeElement).toBe(control);
  });
});

// ---- orders -> lines, every order expanded at load ------------------------

const orders = rootPath("orders");
const linesOf = (o: string) => childPath(orders, o, "lines");

const ordersSchema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [
        withRowExpansionColumn({
          id: "name",
          name: "Order",
          renderCell: ({ value }) => String(value ?? ""),
        }),
      ],
      options: {},
      childLevels: ["lines"],
      defaultExpanded: true,
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [
        {
          id: "name",
          name: "Line",
          renderCell: ({ value }) => String(value ?? ""),
        },
        actionColumn,
      ],
      options: {},
      childLevels: [],
    },
  },
};

function ordersRuntime(): GridRuntime {
  const noQuery = {
    sortMode: "none",
    filterMode: "none",
    paginationMode: "none",
  } as const;
  return createGridRuntime({
    schema: ordersSchema,
    dataSource: inMemoryGridDataSource({
      schema: ordersSchema,
      tree: ["o1", "o2"].map(
        (o): TreeNode => ({
          rowKey: o,
          levelName: "orders",
          columns: { name: `Order ${o}` },
          children: {
            lines: ["1", "2"].map((j) => ({
              rowKey: `${o}-${j}`,
              levelName: "lines",
              columns: { name: `Line ${o}-${j}` },
            })),
          },
        }),
      ),
      levels: { orders: noQuery, lines: noQuery },
    }),
  });
}

describe("a collapse that unmounts the level of the row holding focus", () => {
  // The leaving level's root moves focus before its rows detach, so the
  // level's rule (the cursor's level first) decides, not the row's.
  it("moves focus to the level that holds the cursor", async () => {
    const runtime = ordersRuntime();
    await mount(runtime, orders);
    await act(async () => {
      runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo(
        {
          path: linesOf("o2"),
          rowId: makeRowId(linesOf("o2"), "o2-1"),
          colId: "name",
        },
        "take",
      );
    });
    const control = document.querySelector<HTMLElement>(
      `[data-testid="${makeRowId(linesOf("o1"), "o1-2")}"]`,
    );
    if (!control) throw new Error("no control in line o1-2");
    control.focus();
    expect(document.activeElement).toBe(control);

    const calls = await focusCallsDuring(async () => {
      await act(async () =>
        runtime.root.childLevels!.collapse(makeRowId(orders, "o1")),
      );
    });

    expect(calls).toEqual([linesOf("o2")]);
    expect(
      document.activeElement?.getAttribute("data-grid-path"),
    ).toBe(linesOf("o2"));
  });
});
