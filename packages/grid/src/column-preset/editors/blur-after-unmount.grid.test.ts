// @vitest-environment happy-dom
//
// These grids render with `virtualization: false`: happy-dom has no layout,
// so a virtualized grid (the default) would mount no data columns.

// Bug row 05 of the property-testing plan (git history). The select and
// lookup editors end their edit a task after focus leaves them. A click on a
// control that unmounts the grid blurs the editor and then disposes the
// runtime before that task runs; the timer then called `cancel` on the
// disposed runtime, which threw "GridRuntime has been disposed.". An
// editor's callbacks now act only on the edit it was opened for and do
// nothing once that edit ends: the pending edit is dropped with the grid and
// nothing throws (owner ruling: drop the edit silently).

import { act, createElement, useState } from "react";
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
import { useGridRuntimeEffect } from "../../core/react/GridRuntimeEffect";
import { StaticSearchLookup, StaticValueLookup } from "../../lookup";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { container: HTMLDivElement; root: Root } | null = null;
// What a timer callback throws is uncaught; record it so the test sees it.
let errors: unknown[] = [];
function recordTimerErrors() {
  const setTimeout = window.setTimeout.bind(window);
  vi.spyOn(window, "setTimeout").mockImplementation(((
    handler: TimerHandler,
    ms?: number,
  ) =>
    setTimeout(() => {
      try {
        if (typeof handler === "function") handler();
      } catch (error) {
        errors.push(error);
      }
    }, ms)) as typeof window.setTimeout);
}

afterEach(async () => {
  vi.restoreAllMocks();
  errors = [];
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
          options: ["Draft", "Paid"],
        }),
        columnPreset.lookupValue({
          id: "meal",
          name: "Meal",
          valueLookup: new StaticValueLookup(MEALS),
          searchLookup: new StaticSearchLookup(MEALS),
        }),
      ],
      options: {},
      childLevels: [],
    },
  },
} satisfies GridSchema;

const path = rootPath("orders");

function ordersRuntime(): GridRuntime {
  return createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: [
        {
          rowKey: "1",
          levelName: "orders",
          columns: { customer: "Ann", status: "Paid", meal: "b" },
        },
        {
          rowKey: "2",
          levelName: "orders",
          columns: { customer: "Bo", status: "Draft", meal: "l" },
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

let live: GridRuntime | null = null;
let setShown: ((shown: boolean) => void) | null = null;

// The app owns the runtime through `useGridRuntimeEffect`, so unmounting the
// grid disposes it, as in the fixture's mount toggle.
function OwnedGrid() {
  const runtime = useGridRuntimeEffect(ordersRuntime, []);
  live = runtime;
  if (!runtime) return null;
  return createElement(GridRuntimeProvider, {
    runtime,
    children: createElement(GridLevel, { virtualization: false, path, presentation: "tabular" }),
  });
}

function App() {
  const [shown, set] = useState(true);
  setShown = set;
  return createElement(
    "div",
    null,
    createElement("button", { id: "toggle" }, "Toggle grid"),
    shown ? createElement(OwnedGrid) : null,
  );
}

async function mount() {
  recordTimerErrors();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(App)));
  mounted = { container, root };
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
}

async function openEditor(runtime: GridRuntime, colId: string) {
  const coord = { rowId: makeRowId(path, "1"), colId };
  const internals = runtimeInternalsFor(runtime);
  await act(async () => {
    internals.cursorManager.moveCellCursorTo({ path, ...coord }, "take");
  });
  await act(async () => {
    internals.controllerFor(path).startEdit(coord, "enter");
  });
  await settle();
  expect(document.activeElement?.getAttribute("data-grid-part")).toBe(
    "editor-input",
  );
}

describe("a combobox editor whose grid unmounts while it is open", () => {
  it.each([
    ["select", "status"],
    ["lookup", "meal"],
  ])(
    "%s: focus leaves, the grid unmounts in the same task, nothing throws",
    async (_kind, colId) => {
      await mount();
      const runtime = live!;
      await openEditor(runtime, colId);

      // What a click on the toggle does in one task: focus moves to the
      // button (the editor's blur schedules its check), then the click
      // unmounts the grid, which disposes the runtime.
      await act(async () => {
        (document.getElementById("toggle") as HTMLButtonElement).focus();
        setShown!(false);
      });
      expect(document.querySelector("[data-grid-path]")).toBeNull();
      expect(() => runtime.level(path)).toThrow(
        "GridRuntime has been disposed.",
      );

      await settle();
      await settle();

      expect(errors).toEqual([]);
    },
  );

  it.each([
    ["select", "status"],
    ["lookup", "meal"],
  ])(
    "%s: focus leaves while the grid stays, the edit is cancelled (control)",
    async (_kind, colId) => {
      await mount();
      const runtime = live!;
      await openEditor(runtime, colId);

      await act(async () => {
        (document.getElementById("toggle") as HTMLButtonElement).focus();
      });
      await settle();

      expect(
        runtimeInternalsFor(runtime).controllerFor(path).getState().editing,
      ).toBeNull();
      expect(
        runtime.level(path).displayedRow(makeRowId(path, "1"))?.columns[colId],
      ).toBe(colId === "status" ? "Paid" : "b");
      expect(errors).toEqual([]);
    },
  );

  it.each([
    ["select", "status"],
    ["lookup", "meal"],
  ])(
    "%s: an edit that replaces another gets its own focused editor, and the old edit's late cancel does nothing",
    async (_kind, colId) => {
      await mount();
      const runtime = live!;
      await openEditor(runtime, colId);
      const controller = runtimeInternalsFor(runtime).controllerFor(path);

      // Focus leaves edit 1 (its check is scheduled), and in the same task
      // an edit opens on row 2 in the same column, replacing edit 1.
      // `startEdit` is called directly, as an application can, so nothing
      // but the new editor moves focus. Edit 2 mounts its own editor, which
      // takes focus, and edit 1's late check does nothing. When edit 2
      // reused edit 1's editor, it never took focus, and edit 2 stayed open
      // while focus and the cursor moved on.
      await act(async () => {
        (document.getElementById("toggle") as HTMLButtonElement).focus();
        controller.startEdit({ rowId: makeRowId(path, "2"), colId }, "enter");
      });
      await settle();
      await settle();

      expect(controller.getState().editing?.coord).toEqual({
        rowId: makeRowId(path, "2"),
        colId,
      });
      expect(document.activeElement?.getAttribute("data-grid-part")).toBe(
        "editor-input",
      );
      expect(errors).toEqual([]);
    },
  );
});

// An application that owns its runtime outside the grid: unmounting the grid
// keeps the runtime alive. The grid's presentation is the app's state too.
let appRuntime: GridRuntime | null = null;
let setPresentation: ((p: "tabular" | "cards") => void) | null = null;

function AppOwnedRuntime() {
  const [shown, set] = useState(true);
  setShown = set;
  const [presentation, setP] = useState<"tabular" | "cards">("tabular");
  setPresentation = setP;
  return createElement(
    "div",
    null,
    createElement("button", { id: "toggle" }, "Toggle grid"),
    shown
      ? createElement(GridRuntimeProvider, {
          runtime: appRuntime!,
          children: createElement(GridLevel, { virtualization: false, path, presentation }),
        })
      : null,
  );
}

async function mountAppOwned(): Promise<GridRuntime> {
  recordTimerErrors();
  appRuntime = ordersRuntime();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(AppOwnedRuntime)));
  mounted = { container, root };
  return appRuntime;
}

describe("an editor whose runtime the application owns", () => {
  it("keeps the editor and its typed text when the presentation changes mid-edit", async () => {
    const runtime = await mountAppOwned();
    await openEditor(runtime, "customer");
    const input = document.activeElement as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "Zed");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => setPresentation!("cards"));
    await settle();

    const after = document.querySelector<HTMLInputElement>(
      '[data-grid-part="editor-input"]',
    );
    expect(after).toBe(input);
    expect(after?.value).toBe("Zed");
  });

  it.each([
    ["select", "status"],
    ["lookup", "meal"],
  ])(
    "%s: the grid unmounts while the runtime lives, and the late cancel closes the edit",
    async (_kind, colId) => {
      const runtime = await mountAppOwned();
      await openEditor(runtime, colId);

      await act(async () => {
        (document.getElementById("toggle") as HTMLButtonElement).focus();
        setShown!(false);
      });
      await settle();
      await settle();

      expect(
        runtimeInternalsFor(runtime).controllerFor(path).getState().editing,
      ).toBeNull();
      expect(errors).toEqual([]);
    },
  );
});
