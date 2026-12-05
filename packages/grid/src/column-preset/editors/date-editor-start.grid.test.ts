// @vitest-environment happy-dom

// A typed character does not seed the date editor (bug row 22 of
// the property-testing plan (git history)). Typing on a date cell opens the
// editor with the cell's value, as Enter does, and the character is written
// nowhere. A stored value that is not a date (old data) stays as it is when
// the editor commits unchanged. The editor used to start with the typed
// character, which its date input cannot show, and Tab stored it.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { columnPreset } from "../columns";
import { setDisplayTimeZone } from "../display-zone";
import { parseTimeZone } from "../temporal";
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

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

setDisplayTimeZone(parseTimeZone("UTC"));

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
        columnPreset.date({ id: "due", name: "Due" }),
        columnPreset.text({ id: "note", name: "Note" }),
      ],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const path = rootPath("orders");

async function mountWithDue(due: unknown) {
  const mutations = vi.fn();
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    on: { saved: mutations, failed: mutations },
    dataSource: inMemoryGridDataSource({
      schema,
      tree: [{ rowKey: "1", levelName: "orders", columns: { due, note: "n" } }],
      levels: {
        orders: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    }),
  });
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
  return { runtime, mutations };
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
}

// Opens the `due` editor as typing `typed` would, or as Enter does.
async function openDueEditor(runtime: GridRuntime, typed: string | null) {
  const coord = { rowId: makeRowId(path, "1"), colId: "due" };
  const internals = runtimeInternalsFor(runtime);
  await act(async () => {
    internals.cursorManager.moveCellCursorTo({ path, ...coord }, "take");
  });
  await act(async () => {
    const controller = internals.controllerFor(path);
    if (typed === null) controller.startEdit(coord, "enter");
    else controller.startEdit(coord, "type", typed);
  });
  await settle();
  const input = document.activeElement as HTMLInputElement;
  expect(input?.getAttribute("data-grid-part")).toBe("editor-input");
  return input;
}

async function pressTab(input: HTMLInputElement) {
  const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  await act(async () => {
    input.dispatchEvent(event);
  });
  await settle();
}

function due(runtime: GridRuntime) {
  return runtime.level(path).displayedRow(makeRowId(path, "1"))?.columns.due;
}

describe("the date editor's starting value", () => {
  it("is the cell's date when the edit starts with a typed character", async () => {
    const { runtime, mutations } = await mountWithDue("2026-05-01");
    const input = await openDueEditor(runtime, "f");
    expect(input.value).toBe("2026-05-01");

    await pressTab(input);

    expect(due(runtime)).toBe("2026-05-01");
    expect(mutations).not.toHaveBeenCalled();
  });

  it("is empty on an empty cell, and Tab leaves it empty", async () => {
    const { runtime, mutations } = await mountWithDue(null);
    const input = await openDueEditor(runtime, "7");
    expect(input.value).toBe("");

    await pressTab(input);

    expect(due(runtime)).toBeNull();
    expect(mutations).not.toHaveBeenCalled();
  });

  it("leaves a stored value that is not a date as it is when committed unchanged", async () => {
    const { runtime, mutations } = await mountWithDue("p");
    for (const typed of ["f", null]) {
      const input = await openDueEditor(runtime, typed);
      await pressTab(input);
      expect(due(runtime)).toBe("p");
    }
    expect(mutations).not.toHaveBeenCalled();
  });
});
