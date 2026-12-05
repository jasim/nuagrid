// @vitest-environment happy-dom
//
// These grids render with `virtualization: false`: happy-dom has no layout,
// so a virtualized grid (the default) would mount no data columns.

// A press on a cell (or, in a row list, a row) always puts DOM focus on the
// grid, including a press on the cell that already holds the cursor, which
// moves nothing. An editor open on the pressed cell keeps its focus. The
// click that follows the press, and the activation it may run, do not take
// focus. Bug row 06 of the property-testing plan (git history).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { columnPreset } from "../../../column-preset";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "../../runtime/runtime";
import {
  controllerFor,
  cursorManagerFor,
} from "../../runtime/runtime-controls";
import type { GridRuntime } from "../../runtime/runtime";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  CELL_GRID_WITH_ROW_CLICK_ACTIVATION,
  ROW_PRIMARY_MASTER_DETAIL,
  ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION,
  type GridInteractionConfig,
} from "../../types/interaction";
import { makeRowId, rootPath } from "../../types/identity";
import type { GridSchema, RowHeaderColumn } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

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

function ordersSchema(rowHeaderColumn: RowHeaderColumn): GridSchema {
  return {
    rootLevel: "orders",
    levels: {
      orders: {
        name: "orders",
        rowHeaderColumn,
        columns: [
          columnPreset.text({ id: "customer", name: "Customer" }),
          columnPreset.text({ id: "city", name: "City" }),
        ],
        options: {},
        childLevels: [],
      },
    },
  };
}

const orders = rootPath("orders");

function ordersRuntime(
  interaction: GridInteractionConfig,
  rowHeaderColumn: RowHeaderColumn = "none",
) {
  const schema = ordersSchema(rowHeaderColumn);
  return createGridRuntime({
    schema,
    interaction,
    dataSource: inMemoryGridDataSource<string>({
      schema,
      tree: ["1", "2", "3"].map((k) => ({
        rowKey: k,
        levelName: "orders",
        columns: { customer: `Customer ${k}`, city: `City ${k}` },
      })),
      levels: {
        orders: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    }),
  });
}

async function mount(runtime: GridRuntime) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(GridRuntimeProvider, {
        runtime,
        children: createElement(GridLevel, {
          virtualization: false,
          path: orders,
          presentation: "tabular",
        }),
      }),
    );
  });
  mounted = { container, root };
  outside = document.createElement("input");
  outside.id = "outside";
  document.body.appendChild(outside);
}

function gridRoot(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-grid-part="root"]');
  if (!el) throw new Error("no grid root");
  return el;
}

function rowElement(rowKey: string): HTMLElement {
  const el = gridRoot().querySelector<HTMLElement>(
    `[data-grid-part="row"][data-row-id="${makeRowId(orders, rowKey)}"]`,
  );
  if (!el) throw new Error(`no row ${rowKey}`);
  return el;
}

function cellElement(rowKey: string, colId: string): HTMLElement {
  const el = rowElement(rowKey).querySelector<HTMLElement>(
    `[data-grid-part="cell"][data-col-id="${colId}"]`,
  );
  if (!el) throw new Error(`no cell ${rowKey}/${colId}`);
  return el;
}

// Each event in its own act, as in a browser, where React flushes the
// updates and effects of one discrete event before the next one arrives.
async function dispatch(el: HTMLElement, type: string, init: MouseEventInit) {
  await act(async () => {
    el.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        ...init,
      }),
    );
  });
}

async function press(el: HTMLElement, init: MouseEventInit = {}) {
  await dispatch(el, "mousedown", init);
  await dispatch(el, "click", init);
}

async function doublePress(el: HTMLElement) {
  await press(el);
  await press(el);
  await dispatch(el, "dblclick", {});
}

function focusOutside() {
  outside!.focus();
  expect(document.activeElement).toBe(outside);
}

function cellCursor(runtime: GridRuntime) {
  return runtimeInternalsFor(runtime).coordinator.getState().cellCursor;
}

describe("a press on the cell that holds the cursor", () => {
  it("takes focus back from outside the grid", async () => {
    const runtime = ordersRuntime(CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION);
    await mount(runtime);
    await press(cellElement("2", "customer"));
    expect(document.activeElement).toBe(gridRoot());
    focusOutside();

    await press(cellElement("2", "customer"));

    expect(document.activeElement).toBe(gridRoot());
    expect(cellCursor(runtime)).toMatchObject({
      rowId: makeRowId(orders, "2"),
      colId: "customer",
    });
    // The keyboard reaches the grid again.
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(cellCursor(runtime)?.rowId).toBe(makeRowId(orders, "3"));
  });

  it("keeps a range it extends to when Shift is held", async () => {
    const runtime = ordersRuntime(CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION);
    await mount(runtime);
    await press(cellElement("1", "customer"));
    await press(cellElement("2", "city"), { shiftKey: true });
    focusOutside();

    await press(cellElement("2", "city"), { shiftKey: true });

    expect(document.activeElement).toBe(gridRoot());
    expect(
      runtimeInternalsFor(runtime).controllerFor(orders).getState()
        .cellSelection,
    ).toMatchObject({
      anchor: { rowId: makeRowId(orders, "1"), colId: "customer" },
      head: { rowId: makeRowId(orders, "2"), colId: "city" },
    });
  });

  it("leaves focus in an editor open on that cell", async () => {
    const runtime = ordersRuntime(CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION);
    await mount(runtime);
    await press(cellElement("2", "customer"));
    const coord = { rowId: makeRowId(orders, "2"), colId: "customer" };
    await act(async () => {
      runtimeInternalsFor(runtime)
        .controllerFor(orders)
        .startEdit(coord, "type", "Ada");
    });
    const input = document.activeElement;
    expect(input?.getAttribute("data-grid-part")).toBe("editor-input");

    await press(cellElement("2", "customer"));

    expect(document.activeElement).toBe(input);
    expect(
      runtimeInternalsFor(runtime).controllerFor(orders).getState().editing
        ?.coord,
    ).toEqual(coord);
  });
});

describe("a press on another cell", () => {
  it("still focuses the grid", async () => {
    const runtime = ordersRuntime(CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION);
    await mount(runtime);
    await press(cellElement("2", "customer"));
    focusOutside();

    await press(cellElement("3", "city"));

    expect(document.activeElement).toBe(gridRoot());
  });
});

describe("a press on the row that holds the row cursor in a row list", () => {
  it("takes focus back from outside the grid", async () => {
    const runtime = ordersRuntime(ROW_PRIMARY_MASTER_DETAIL);
    await mount(runtime);
    await press(rowElement("2"));
    expect(document.activeElement).toBe(gridRoot());
    focusOutside();

    await press(rowElement("2"));

    expect(document.activeElement).toBe(gridRoot());
    expect(
      runtimeInternalsFor(runtime).coordinator.getState().rowCursor?.rowId,
    ).toBe(makeRowId(orders, "2"));
  });
});

describe("an activation that a click runs", () => {
  it("keeps the focus it moves out of a cell grid", async () => {
    const runtime = ordersRuntime(CELL_GRID_WITH_ROW_CLICK_ACTIVATION);
    await mount(runtime);
    runtime.on("rowActivated", () => outside!.focus());

    await press(cellElement("2", "customer"));

    expect(document.activeElement).toBe(outside);
    expect(cellCursor(runtime)?.rowId).toBe(makeRowId(orders, "2"));
  });

  it("keeps the focus it moves out of a row list", async () => {
    const runtime = ordersRuntime(ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION);
    await mount(runtime);
    runtime.on("rowActivated", () => outside!.focus());

    await doublePress(rowElement("2"));

    expect(document.activeElement).toBe(outside);
    expect(
      runtimeInternalsFor(runtime).coordinator.getState().rowCursor?.rowId,
    ).toBe(makeRowId(orders, "2"));
  });
});

describe("a click on a row's select control", () => {
  it("leaves focus on the control", async () => {
    const runtime = ordersRuntime(
      CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      "empty-selectable-cell",
    );
    await mount(runtime);
    await press(cellElement("1", "customer"));
    const control = rowElement("2").querySelector<HTMLButtonElement>(
      '[data-grid-part="row-header-control"]',
    );
    if (!control) throw new Error("no row-header control");
    // A press focuses the button in a browser; happy-dom does not.
    control.focus();

    await press(control);

    expect(document.activeElement).toBe(control);
  });
});

describe("a host move onto the cell that holds the cursor", () => {
  it("takes focus back from outside the grid", async () => {
    const runtime = ordersRuntime(CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION);
    await mount(runtime);
    await press(cellElement("2", "customer"));
    focusOutside();

    await act(async () => {
      cursorManagerFor(runtime).moveCellCursorTo({
        path: orders,
        rowId: makeRowId(orders, "2"),
        colId: "customer",
      });
    });

    expect(document.activeElement).toBe(gridRoot());
  });
});

// A host can activate a row from its own chrome through the public
// controller, with no press on a cell to take focus. The activation's cursor
// move saves an open editor (`runtime/cursor-move-saves-edit.test.ts`); these
// tests check that the activation keeps focus where it is.
describe("a row activation a host runs", () => {
  const click = {
    gesture: "click",
    button: 0,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  } as const;

  it("leaves focus where a rowActivated handler put it", async () => {
    const runtime = ordersRuntime(CELL_GRID_WITH_ROW_CLICK_ACTIVATION);
    await mount(runtime);
    await press(cellElement("3", "customer"));
    await act(async () => {
      runtimeInternalsFor(runtime)
        .controllerFor(orders)
        .startEdit(
          { rowId: makeRowId(orders, "3"), colId: "customer" },
          "type",
          "Ada",
        );
    });
    runtime.on("rowActivated", () => outside!.focus());

    await act(async () => {
      controllerFor(runtime, orders).handleRowPointer(
        makeRowId(orders, "1"),
        click,
      );
    });

    expect(document.activeElement).toBe(outside);
  });

  it("leaves focus outside the grid when no editor is open", async () => {
    const runtime = ordersRuntime(CELL_GRID_WITH_ROW_CLICK_ACTIVATION);
    await mount(runtime);
    await press(cellElement("3", "customer"));
    focusOutside();

    await act(async () => {
      controllerFor(runtime, orders).handleRowPointer(
        makeRowId(orders, "1"),
        click,
      );
    });

    expect(document.activeElement).toBe(outside);
    expect(cellCursor(runtime)?.rowId).toBe(makeRowId(orders, "1"));
  });
});
