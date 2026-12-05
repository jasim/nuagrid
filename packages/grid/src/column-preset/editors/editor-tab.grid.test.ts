// @vitest-environment happy-dom

// Tab never leaves a cell grid (owner question 4; bug row 15 of
// the property-testing plan (git history)). Tab and Shift+Tab in an open
// editor commit and move the cursor to the next or previous cell, and DOM
// focus stays in the grid. The select editor used to leave Tab to the
// browser, which moved focus out of the grid and cancelled the edit.

import {
  act,
  createElement,
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { columnPreset } from "../columns";
import { inMemoryGridDataSource } from "../../core/data-sources/memory/in-memory-grid-source";
import {
  createGridRuntime,
  runtimeInternalsFor,
  type GridRuntime,
} from "../../core/runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../core/types/interaction";
import { makeRowId, rootPath } from "../../core/types/identity";
import type {
  CellEditor,
  CellEditorProps,
  GridSchema,
} from "../../core/types/schema";
import { GridLevel } from "../../core/react/GridLevel";
import { GridRuntimeProvider } from "../../core/react/GridRuntimeProvider";
import { StaticSearchLookup, StaticValueLookup } from "../../lookup";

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

const MEALS = [
  { value: "b", label: "Breakfast" },
  { value: "l", label: "Lunch" },
  { value: "d", label: "Dinner", disabled: true },
];

const schema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [
        columnPreset.text({ id: "customer", name: "Customer" }),
        columnPreset.select({
          id: "status",
          name: "Status",
          options: ["Draft", "Paid", "Shipped"],
        }),
        columnPreset.lookupValue({
          id: "meal",
          name: "Meal",
          valueLookup: new StaticValueLookup(MEALS),
          searchLookup: new StaticSearchLookup(MEALS),
        }),
        columnPreset.text({ id: "note", name: "Note" }),
      ],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const path = rootPath("orders");

function runtimeFor(schema: GridSchema): GridRuntime {
  return createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: [
        {
          rowKey: "1",
          levelName: "orders",
          columns: {
            customer: "Ann",
            status: "Paid",
            meal: "b",
            note: "first",
          },
        },
        {
          rowKey: "2",
          levelName: "orders",
          columns: {
            customer: "Bob",
            status: "Draft",
            meal: "l",
            note: "second",
          },
        },
      ],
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
        children: createElement(GridLevel, { path, presentation: "tabular" }),
      }),
    );
  });
  mounted = { container, root };
}

// Puts the cursor on the cell and opens its editor as Enter would.
async function openEditor(runtime: GridRuntime, rowKey: string, colId: string) {
  const coord = { rowId: makeRowId(path, rowKey), colId };
  const internals = runtimeInternalsFor(runtime);
  await act(async () => {
    internals.cursorManager.moveCellCursorTo({ path, ...coord }, "take");
  });
  await act(async () => {
    internals.controllerFor(path).startEdit(coord, "enter");
  });
  await settle();
  const input = document.activeElement;
  expect(input?.getAttribute("data-grid-part")).toBe("editor-input");
  return input as HTMLInputElement;
}

// Opens a custom editor on row 1, which focuses its own textarea.
async function openCustomEditor(runtime: GridRuntime, colId: string) {
  const coord = { rowId: makeRowId(path, "1"), colId };
  const internals = runtimeInternalsFor(runtime);
  await act(async () => {
    internals.cursorManager.moveCellCursorTo({ path, ...coord }, "take");
  });
  await act(async () => {
    internals.controllerFor(path).startEdit(coord, "enter");
  });
  await settle();
  const input = document.activeElement;
  expect(input).toBeInstanceOf(HTMLTextAreaElement);
  return input as HTMLTextAreaElement;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
}

async function changeInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        data: value.at(-1) ?? null,
        inputType: "insertText",
      }),
    );
  });
}

// A synthetic Tab has no browser default: what it does is only what the
// grid and the editor do with the keydown.
async function pressTab(
  input: HTMLElement,
  shiftKey = false,
): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    input.dispatchEvent(event);
  });
  await settle();
  return event;
}

function cursor(runtime: GridRuntime) {
  const c = runtimeInternalsFor(runtime).cursorManager.currentCellCursor();
  return c ? `${c.rowId.split("#").pop()}/${c.colId}` : null;
}

function editing(runtime: GridRuntime) {
  return runtimeInternalsFor(runtime).controllerFor(path).getState().editing;
}

function valueAt(runtime: GridRuntime, rowKey: string, colId: string) {
  return runtime.level(path).displayedRow(makeRowId(path, rowKey))?.columns[
    colId
  ];
}

// Focus rests in the grid: on the level's container or inside it.
function focusInGrid(): boolean {
  const active = document.activeElement;
  return (
    active != null &&
    active !== document.body &&
    active.closest("[data-grid-path]") != null
  );
}

describe("Tab in an open editor", () => {
  it("moves on from the text editor (control)", async () => {
    const runtime = runtimeFor(schema);
    await mount(runtime);
    const input = await openEditor(runtime, "1", "customer");

    const event = await pressTab(input);

    expect(event.defaultPrevented).toBe(true);
    expect(editing(runtime)).toBeNull();
    expect(cursor(runtime)).toBe("1/status");
    expect(focusInGrid()).toBe(true);
  });

  describe.each([
    ["select", "status", "Paid", "Shi", "Shipped"],
    ["lookup", "meal", "b", "Lun", "l"],
  ])("from the %s editor", (_kind, colId, start, search, chosen) => {
    it("Tab with nothing highlighted keeps the value and moves next", async () => {
      const runtime = runtimeFor(schema);
      await mount(runtime);
      const input = await openEditor(runtime, "1", colId);

      const event = await pressTab(input);

      expect(event.defaultPrevented).toBe(true);
      expect(editing(runtime)).toBeNull();
      expect(
        document.querySelector('[data-grid-part="editor-input"]'),
      ).toBeNull();
      expect(valueAt(runtime, "1", colId)).toBe(start);
      expect(cursor(runtime)).toBe(colId === "status" ? "1/meal" : "1/note");
      expect(focusInGrid()).toBe(true);
    });

    // The earlier observation: a synthetic Shift+Tab left the select editor
    // open, since nothing handled it and a synthetic key moves no focus.
    it("Shift+Tab closes the editor and moves to the previous cell", async () => {
      const runtime = runtimeFor(schema);
      await mount(runtime);
      const input = await openEditor(runtime, "1", colId);

      const event = await pressTab(input, true);

      expect(event.defaultPrevented).toBe(true);
      expect(editing(runtime)).toBeNull();
      expect(
        document.querySelector('[data-grid-part="editor-input"]'),
      ).toBeNull();
      expect(valueAt(runtime, "1", colId)).toBe(start);
      expect(cursor(runtime)).toBe(
        colId === "status" ? "1/customer" : "1/status",
      );
      expect(focusInGrid()).toBe(true);
    });

    it("Tab with an option highlighted commits it and moves next", async () => {
      const runtime = runtimeFor(schema);
      await mount(runtime);
      const input = await openEditor(runtime, "1", colId);

      await changeInput(input, search);
      await settle();
      // The select editor highlights the first match as you type. The
      // lookup editor waits for an arrow key, and lists the current value
      // first, so the match is the second entry.
      for (let i = 0; i < (colId === "meal" ? 2 : 0); i++) {
        await act(async () => {
          input.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowDown",
              bubbles: true,
              cancelable: true,
            }),
          );
        });
      }
      await pressTab(input);

      expect(editing(runtime)).toBeNull();
      expect(valueAt(runtime, "1", colId)).toBe(chosen);
      expect(focusInGrid()).toBe(true);
    });
  });

  it("Tab at the last cell commits and stays put", async () => {
    const runtime = runtimeFor(schema);
    await mount(runtime);
    const input = await openEditor(runtime, "2", "note");

    await pressTab(input);

    expect(editing(runtime)).toBeNull();
    expect(cursor(runtime)).toBe("2/note");
    expect(focusInGrid()).toBe(true);
  });
});

// What Tab commits: only a value the editor reported. A hover is never a
// choice, and Tab with nothing chosen writes nothing.
describe("what Tab commits from a combobox editor", () => {
  it("writes nothing to the other cells of a selected range when nothing is chosen", async () => {
    const runtime = runtimeFor(schema);
    await mount(runtime);
    await act(async () => {
      runtimeInternalsFor(runtime).cursorManager.setCellRange(
        path,
        { rowId: makeRowId(path, "1"), colId: "status" },
        { rowId: makeRowId(path, "2"), colId: "status" }, "take",
      );
    });
    const mutations: unknown[] = [];
    runtime.on("saved", (event) => mutations.push(event));
    runtime.on("failed", (event) => mutations.push(event));
    const input = await openEditor(runtime, "1", "status");

    await pressTab(input);

    expect(editing(runtime)).toBeNull();
    expect(valueAt(runtime, "1", "status")).toBe("Paid");
    expect(valueAt(runtime, "2", "status")).toBe("Draft");
    expect(mutations).toEqual([]);
  });

  it("keeps the value when a search clears an earlier highlight", async () => {
    const runtime = runtimeFor(schema);
    await mount(runtime);
    const input = await openEditor(runtime, "1", "status");

    await changeInput(input, "Shi");
    await settle();
    expect(isHighlighted("Shipped")).toBe(true);
    await changeInput(input, "zzz");
    await settle();
    await pressTab(input);

    expect(valueAt(runtime, "1", "status")).toBe("Paid");
  });

  it("never commits a disabled lookup entry the arrow keys land on", async () => {
    const runtime = runtimeFor(schema);
    await mount(runtime);
    const input = await openEditor(runtime, "1", "meal");

    await changeInput(input, "Din");
    await settle();
    // The current value is listed first, then the match.
    await pressKey(input, "ArrowDown");
    await pressKey(input, "ArrowDown");
    expect(isHighlighted("Dinner")).toBe(true);
    await pressTab(input);

    expect(editing(runtime)).toBeNull();
    expect(valueAt(runtime, "1", "meal")).toBe("b");
  });

  describe.each([
    ["select", "status", "Paid", "Shipped", "Shipped"],
    ["lookup", "meal", "b", "Lunch", "l"],
  ])("in the %s editor", (_kind, colId, start, label, value) => {
    it("a hover does not highlight, and Tab after it keeps the value", async () => {
      const runtime = runtimeFor(schema);
      await mount(runtime);
      const input = await openEditor(runtime, "1", colId);

      await hover(requiredOption(label));
      expect(isHighlighted(label)).toBe(false);
      await pressTab(input);

      expect(valueAt(runtime, "1", colId)).toBe(start);
    });

    it("Enter after a hover commits nothing", async () => {
      const runtime = runtimeFor(schema);
      await mount(runtime);
      const input = await openEditor(runtime, "1", colId);

      await hover(requiredOption(label));
      await pressKey(input, "Enter");

      expect(editing(runtime)).not.toBeNull();
      expect(valueAt(runtime, "1", colId)).toBe(start);
    });

    it("a click after a hover commits the clicked option", async () => {
      const runtime = runtimeFor(schema);
      await mount(runtime);
      await openEditor(runtime, "1", colId);

      const option = requiredOption(label);
      await hover(option);
      await act(async () => {
        option.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      });
      await settle();

      expect(editing(runtime)).toBeNull();
      expect(valueAt(runtime, "1", colId)).toBe(value);
    });
  });
});

async function pressKey(input: HTMLInputElement, key: string) {
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

// The option list is portaled to document.body.
function requiredOption(text: string): Element {
  const option = Array.from(document.querySelectorAll('[role="option"]')).find(
    (candidate) => candidate.textContent?.includes(text),
  );
  if (!option) throw new Error(`Expected option '${text}'.`);
  return option;
}

function isHighlighted(text: string): boolean {
  return requiredOption(text).hasAttribute("data-highlighted");
}

// A pointer moving onto an option: Base UI ignores a WebKit mousemove with no
// movement.
async function hover(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(
      new MouseEvent("mousemove", {
        bubbles: true,
        cancelable: true,
        movementX: 1,
        movementY: 1,
      }),
    );
  });
}

// A custom editor that wants Tab for itself, as a rich text editor that
// indents does: a native keydown listener (as ProseMirror attaches) and a
// React onKeyDown. Each records the Tab presses it sees.
type TabLog = { native: string[]; react: string[] };

function tabRecordingEditor(
  log: TabLog,
  options: {
    handlesTab?: boolean;
    stopInCapture?: boolean;
    leaveOnTab?: boolean;
  } = {},
): CellEditor {
  function TabRecordingEditor({ value, commit }: CellEditorProps) {
    const ref = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
      const node = ref.current;
      if (!node) return;
      node.focus();
      function onNative(e: KeyboardEvent) {
        if (e.key === "Tab") log.native.push(e.shiftKey ? "shift+tab" : "tab");
      }
      node.addEventListener("keydown", onNative);
      return () => node.removeEventListener("keydown", onNative);
    }, []);
    return createElement("textarea", {
      ref,
      defaultValue: String(value ?? ""),
      onKeyDownCapture: options.stopInCapture
        ? (e: ReactKeyboardEvent) => {
            if (e.key === "Tab") e.stopPropagation();
          }
        : undefined,
      onKeyDown: (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key !== "Tab") return;
        log.react.push(e.shiftKey ? "shift+tab" : "tab");
        e.preventDefault();
        if (options.leaveOnTab) {
          commit(e.currentTarget.value + "!", e.shiftKey ? "prev" : "next");
        }
      },
    });
  }
  TabRecordingEditor.handlesTab = options.handlesTab;
  return TabRecordingEditor;
}

function customEditorSchema(editor: CellEditor): GridSchema {
  return {
    rootLevel: "orders",
    levels: {
      orders: {
        name: "orders",
        rowHeaderColumn: "none",
        columns: [
          columnPreset.text({ id: "customer", name: "Customer" }),
          columnPreset.text({
            id: "note",
            name: "Note",
            edit: { editor },
          }),
          columnPreset.text({ id: "status", name: "Status" }),
        ],
        options: {},
        childLevels: [],
      },
    },
  };
}

// The escape hatch the docs used to give: stop Tab in onKeyDownCapture.
// React runs capture handlers from its root container, above the editor, so
// stopping the event there also keeps it from the editor's own handlers.
describe("stopping Tab in an editor's onKeyDownCapture", () => {
  it("hides Tab from the editor's own native and React handlers", async () => {
    const log: TabLog = { native: [], react: [] };
    const runtime = runtimeFor(
      customEditorSchema(tabRecordingEditor(log, { stopInCapture: true })),
    );
    await mount(runtime);
    const input = await openCustomEditor(runtime, "note");

    await pressTab(input);

    expect(log).toEqual({ native: [], react: [] });
    expect(editing(runtime)).not.toBeNull();
    expect(cursor(runtime)).toBe("1/note");
  });
});

// An editor that sets `handlesTab` gets Tab and Shift+Tab as on
// a normal page, and leaves the cell itself with `commit(value, "next")`.
describe("an editor that handles Tab itself", () => {
  it.each([
    [false, "tab"],
    [true, "shift+tab"],
  ])(
    "receives the key and the grid neither closes the edit nor moves (shift %s)",
    async (shiftKey, seen) => {
      const log: TabLog = { native: [], react: [] };
      const runtime = runtimeFor(
        customEditorSchema(tabRecordingEditor(log, { handlesTab: true })),
      );
      await mount(runtime);
      const input = await openCustomEditor(runtime, "note");

      const event = await pressTab(input, shiftKey);

      expect(log).toEqual({ native: [seen], react: [seen] });
      // The editor's own preventDefault, not the grid's.
      expect(event.defaultPrevented).toBe(true);
      expect(editing(runtime)).not.toBeNull();
      expect(cursor(runtime)).toBe("1/note");
      expect(valueAt(runtime, "1", "note")).toBe("first");
    },
  );

  it("leaves the grid's default alone: the grid does not prevent Tab", async () => {
    // An editor with only a native listener that does not prevent the key.
    const log: TabLog = { native: [], react: [] };
    function NativeOnlyEditor() {
      const ref = useRef<HTMLTextAreaElement>(null);
      useEffect(() => {
        const node = ref.current;
        if (!node) return;
        node.focus();
        const onNative = (e: KeyboardEvent) => {
          if (e.key === "Tab") log.native.push("tab");
        };
        node.addEventListener("keydown", onNative);
        return () => node.removeEventListener("keydown", onNative);
      }, []);
      return createElement("textarea", { ref });
    }
    NativeOnlyEditor.handlesTab = true;
    const runtime = runtimeFor(customEditorSchema(NativeOnlyEditor));
    await mount(runtime);
    const input = await openCustomEditor(runtime, "note");

    const event = await pressTab(input);

    expect(log.native).toEqual(["tab"]);
    expect(event.defaultPrevented).toBe(false);
    expect(editing(runtime)).not.toBeNull();
  });

  it.each([
    [false, "1/status"],
    [true, "1/customer"],
  ])(
    "commit(value, next|prev) from its Tab handler saves and moves (shift %s)",
    async (shiftKey, landed) => {
      const log: TabLog = { native: [], react: [] };
      const runtime = runtimeFor(
        customEditorSchema(
          tabRecordingEditor(log, { handlesTab: true, leaveOnTab: true }),
        ),
      );
      await mount(runtime);
      const input = await openCustomEditor(runtime, "note");

      await pressTab(input, shiftKey);

      expect(editing(runtime)).toBeNull();
      expect(valueAt(runtime, "1", "note")).toBe("first!");
      expect(cursor(runtime)).toBe(landed);
      expect(focusInGrid()).toBe(true);
    },
  );

  it("without the flag, the grid closes the edit before the editor can use Tab", async () => {
    const log: TabLog = { native: [], react: [] };
    const runtime = runtimeFor(customEditorSchema(tabRecordingEditor(log)));
    await mount(runtime);
    const input = await openCustomEditor(runtime, "note");

    await pressTab(input);

    expect(editing(runtime)).toBeNull();
    expect(cursor(runtime)).toBe("1/status");
  });
});
