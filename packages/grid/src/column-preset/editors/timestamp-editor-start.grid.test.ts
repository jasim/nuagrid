// @vitest-environment happy-dom

// The timestamp editor opens on the text its cell shows, `2026-11-30 16:38`
// on the display time zone, not the stored UTC instant. The column's parser
// reads text with no offset on that wall clock, so an editor that opened on
// `2026-11-30T11:08:00Z` stored a time shifted by the zone's offset once the
// `Z` was deleted. Committing the opened text unchanged keeps the stored
// instant, seconds included, though the text stops at the minute; that holds
// for every text editor, so the last cases use a text column.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { columnPreset } from "../columns";
import { setDisplayTimeZone } from "../display-zone";
import { presetRuntime } from "../preset";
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

// UTC+05:30 all year, so every instant below is shown 5h30m later.
setDisplayTimeZone(parseTimeZone("Asia/Kolkata"));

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
        columnPreset.timestamp({ id: "at", name: "At" }),
        columnPreset.text({ id: "note", name: "Note" }),
      ],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const path = rootPath("orders");

async function mountWithAt(at: unknown, note: unknown = "n") {
  const mutations = vi.fn();
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    on: { saved: mutations, failed: mutations },
    dataSource: inMemoryGridDataSource({
      schema,
      tree: [{ rowKey: "1", levelName: "orders", columns: { at, note } }],
      levels: {
        orders: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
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

// Opens the `colId` editor as Enter does, or as typing `typed` would.
async function openEditor(
  runtime: GridRuntime,
  colId: string,
  typed: string | null = null,
) {
  const coord = { rowId: makeRowId(path, "1"), colId };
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

async function replaceText(input: HTMLInputElement, text: string) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressEnter(input: HTMLInputElement) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    input.dispatchEvent(event);
  });
  await settle();
}

function cell(runtime: GridRuntime, colId: string) {
  return runtime.level(path).displayedRow(makeRowId(path, "1"))?.columns[colId];
}

const at = (runtime: GridRuntime) => cell(runtime, "at");

describe("the timestamp editor", () => {
  it("opens on the text the cell shows, not the stored UTC instant", async () => {
    const { runtime } = await mountWithAt("2026-11-30T11:08:00Z");
    const cellText = presetRuntime(
      schema.levels.orders.columns[0],
    )!.valueCodec.format("2026-11-30T11:08:00Z");
    expect(cellText).toBe("2026-11-30 16:38");

    const input = await openEditor(runtime, "at");

    expect(input.value).toBe("2026-11-30 16:38");
  });

  it("keeps the stored instant, seconds included, when committed unchanged", async () => {
    const { runtime, mutations } = await mountWithAt("2026-11-30T11:08:45Z");
    const input = await openEditor(runtime, "at");

    await pressEnter(input);

    expect(at(runtime)).toBe("2026-11-30T11:08:45Z");
    expect(mutations).not.toHaveBeenCalled();
  });

  it("keeps a host's write made while the editor is open, when committed unchanged", async () => {
    const { runtime } = await mountWithAt("2026-11-30T11:08:30Z");
    const input = await openEditor(runtime, "at");

    await act(async () => {
      runtime
        .level(path)
        .writeCell(
          { rowId: makeRowId(path, "1"), colId: "at" },
          "2026-11-30T11:20:00Z",
        );
    });
    await settle();
    await pressEnter(input);

    expect(at(runtime)).toBe("2026-11-30T11:20:00Z");
  });

  it("reads edited text with no offset on the display time zone", async () => {
    const { runtime } = await mountWithAt("2026-11-30T11:08:00Z");
    const input = await openEditor(runtime, "at");

    await replaceText(input, "2026-11-30 17:00");
    await pressEnter(input);

    expect(at(runtime)).toBe("2026-11-30T11:30:00Z");
  });

  it("reads text with `Z` as that instant", async () => {
    const { runtime } = await mountWithAt("2026-11-30T11:08:00Z");
    const input = await openEditor(runtime, "at");

    await replaceText(input, "2026-11-30T12:00:00Z");
    await pressEnter(input);

    expect(at(runtime)).toBe("2026-11-30T12:00:00Z");
  });

  it("starts with a typed character, as the text editor does", async () => {
    const { runtime } = await mountWithAt("2026-11-30T11:08:00Z");
    const input = await openEditor(runtime, "at", "2");

    expect(input.value).toBe("2");
  });

  it("opens empty on an empty cell, and Enter leaves it empty", async () => {
    const { runtime, mutations } = await mountWithAt(null);
    const input = await openEditor(runtime, "at");
    expect(input.value).toBe("");

    await pressEnter(input);

    expect(at(runtime)).toBeNull();
    expect(mutations).not.toHaveBeenCalled();
  });
});

describe("an untouched text editor", () => {
  it("writes nothing, though its text reads as another value", async () => {
    const { runtime, mutations } = await mountWithAt(null, 5);
    const input = await openEditor(runtime, "note");
    expect(input.value).toBe("5");

    await pressEnter(input);

    expect(cell(runtime, "note")).toBe(5);
    expect(mutations).not.toHaveBeenCalled();
  });
});
