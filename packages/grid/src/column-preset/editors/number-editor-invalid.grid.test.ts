// @vitest-environment happy-dom

// Text a number column cannot parse is never written (owner question 14c;
// bug row 10 of the property-testing plan (git history)). Enter keeps the
// editor open, marked invalid; blur, Tab and the grid's own closes cancel
// the edit; paste skips the cell. The number editor used to store the text.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { columnPreset } from "../columns";
import { inMemoryGridDataSource } from "../../core/data-sources/memory/in-memory-grid-source";
import {
  createGridRuntime,
  runtimeInternalsFor,
  type GridRuntime,
} from "../../core/runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../core/types/interaction";
import { makeRowId, rootPath } from "../../core/types/identity";
import type { GridSchema } from "../../core/types/schema";
import { GridLevel } from "../../core/react/GridLevel";
import { GridRuntimeProvider } from "../../core/react/GridRuntimeProvider";
import type {
  CellEdit,
  GridDataSource,
  LevelDataSource,
} from "../../core/data-sources/types";
import type { GridControllerStore } from "../../core/interaction/controller";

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
  document.body.replaceChildren();
});

const schema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [
        columnPreset.text({ id: "customer", name: "Customer" }),
        columnPreset.number({ id: "quantity", name: "Quantity" }),
        columnPreset.currency({ id: "price", name: "Price" }),
      ],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const path = rootPath("orders");

function countingEdits(
  onEdit: (edits: readonly CellEdit[]) => void,
  ds: GridDataSource,
): GridDataSource {
  const wrap = (source: LevelDataSource): LevelDataSource => {
    const write = source.write;
    if (!write) return source;
    return {
      ...source,
      write: {
        ...write,
        edit: (edits) => {
          onEdit(edits);
          write.edit(edits);
        },
      },
    };
  };
  return {
    ...ds,
    rootSource: () => wrap(ds.rootSource()),
    resolveChild: (parentPath, parentRowKey, childLevelName) =>
      wrap(ds.resolveChild(parentPath, parentRowKey, childLevelName)),
  };
}

function ordersRuntime() {
  const mutations = vi.fn();
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    // Counts the writes the grid makes: one per `edit` call.
    dataSource: countingEdits(mutations, inMemoryGridDataSource({
      schema,
      tree: ["1", "2"].map((rowKey) => ({
        rowKey,
        levelName: "orders",
        columns: { customer: `C${rowKey}`, quantity: 10, price: 5 },
      })),
      levels: {
        orders: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    })),
  });
  return { runtime, mutations };
}

async function mount(runtime: GridRuntime) {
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
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
}

// Puts the cursor on the cell and opens its editor as typing `typed` would.
async function typeInto(runtime: GridRuntime, rowKey: string, colId: string, typed: string) {
  const coord = { rowId: makeRowId(path, rowKey), colId };
  const internals = runtimeInternalsFor(runtime);
  await act(async () => {
    internals.cursorManager.moveCellCursorTo({ path, ...coord }, "take");
  });
  await act(async () => {
    internals.controllerFor(path).startEdit(coord, "type", typed);
  });
  await settle();
  const input = document.activeElement as HTMLInputElement;
  expect(input?.getAttribute("data-grid-part")).toBe("editor-input");
  expect(input.value).toBe(typed);
  return input;
}

async function changeInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
}

async function press(input: HTMLInputElement, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => {
    input.dispatchEvent(event);
  });
  await settle();
}

function editing(runtime: GridRuntime) {
  return runtimeInternalsFor(runtime).controllerFor(path).getState().editing;
}

function valueAt(runtime: GridRuntime, rowKey: string, colId: string) {
  return runtime.level(path).displayedRow(makeRowId(path, rowKey))?.columns[colId];
}

function cursor(runtime: GridRuntime) {
  const c = runtimeInternalsFor(runtime).cursorManager.currentCellCursor();
  return c ? `${c.rowId.split("#").pop()}/${c.colId}` : null;
}

describe("a number editor holding the cell's number in another format", () => {
  it("is compared as the number it parses to: only a different number writes", async () => {
    const { runtime, mutations } = ordersRuntime();
    await mount(runtime);

    // The cell holds 10.
    await press(await typeInto(runtime, "1", "quantity", "0,010"), "Enter");
    expect(editing(runtime)).toBeNull();
    expect(mutations).not.toHaveBeenCalled();

    await press(await typeInto(runtime, "1", "quantity", "0,011"), "Enter");
    expect(mutations).toHaveBeenCalledTimes(1);
    expect(valueAt(runtime, "1", "quantity")).toBe(11);
  });
});

describe("a number editor holding text it cannot parse", () => {
  it("stays open on Enter, marked invalid, and writes nothing", async () => {
    const { runtime, mutations } = ordersRuntime();
    await mount(runtime);
    const input = await typeInto(runtime, "1", "quantity", "abc");
    expect(input.getAttribute("aria-invalid")).toBeNull();

    await press(input, "Enter");

    expect(editing(runtime)?.coord.colId).toBe("quantity");
    expect(cursor(runtime)).toBe("1/quantity");
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(valueAt(runtime, "1", "quantity")).toBe(10);
    expect(mutations).not.toHaveBeenCalled();
  });

  it("commits once the text is fixed", async () => {
    const { runtime } = ordersRuntime();
    await mount(runtime);
    const input = await typeInto(runtime, "1", "quantity", "abc");
    await press(input, "Enter");

    await changeInput(input, "1,250");
    expect(input.getAttribute("aria-invalid")).toBeNull();
    await press(input, "Enter");

    expect(editing(runtime)).toBeNull();
    expect(valueAt(runtime, "1", "quantity")).toBe(1250);
    expect(cursor(runtime)).toBe("2/quantity");
  });

  it("is cancelled by Tab, which still moves on", async () => {
    const { runtime, mutations } = ordersRuntime();
    await mount(runtime);
    const input = await typeInto(runtime, "1", "quantity", "abc");

    await press(input, "Tab");

    expect(editing(runtime)).toBeNull();
    expect(cursor(runtime)).toBe("1/price");
    expect(valueAt(runtime, "1", "quantity")).toBe(10);
    expect(mutations).not.toHaveBeenCalled();
  });

  it("is cancelled by blur", async () => {
    const { runtime, mutations } = ordersRuntime();
    await mount(runtime);
    const input = await typeInto(runtime, "1", "price", "12x");

    await act(async () => {
      input.blur();
    });
    await settle();

    expect(editing(runtime)).toBeNull();
    expect(valueAt(runtime, "1", "price")).toBe(5);
    expect(mutations).not.toHaveBeenCalled();
  });

  it("is cancelled when the grid closes the edit itself", async () => {
    const { runtime, mutations } = ordersRuntime();
    await mount(runtime);
    await typeInto(runtime, "1", "quantity", "abc");

    await act(async () => {
      // What the grid runs when it closes an edit itself (a collapse, a
      // filter, leaving a draft).
      (
        runtimeInternalsFor(runtime).controllerFor(path) as GridControllerStore
      ).commitPendingEdit();
    });

    expect(editing(runtime)).toBeNull();
    expect(valueAt(runtime, "1", "quantity")).toBe(10);
    expect(mutations).not.toHaveBeenCalled();
  });

  it("clears the cell on Enter when the text is empty", async () => {
    const { runtime } = ordersRuntime();
    await mount(runtime);
    const input = await typeInto(runtime, "1", "quantity", "5");
    await changeInput(input, "");

    await press(input, "Enter");

    expect(editing(runtime)).toBeNull();
    expect(valueAt(runtime, "1", "quantity")).toBeNull();
  });
});

describe("paste into number columns", () => {
  it("skips a cell whose text the column cannot parse, and writes the rest", async () => {
    const { runtime, mutations } = ordersRuntime();
    const internals = runtimeInternalsFor(runtime);
    internals.cursorManager.moveCellCursorTo({
      path,
      rowId: makeRowId(path, "1"),
      colId: "customer",
    }, "take");

    runtime.level(path).pasteCells([
      ["Ann", "abc", "7"],
      ["Bob", "3", "n/a"],
    ], "tabular");

    expect(valueAt(runtime, "1", "customer")).toBe("Ann");
    expect(valueAt(runtime, "1", "quantity")).toBe(10);
    expect(valueAt(runtime, "1", "price")).toBe(7);
    expect(valueAt(runtime, "2", "customer")).toBe("Bob");
    expect(valueAt(runtime, "2", "quantity")).toBe(3);
    expect(valueAt(runtime, "2", "price")).toBe(5);
    expect(mutations).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mutations.mock.calls)).not.toMatch(/abc|n\/a/);
  });
});
