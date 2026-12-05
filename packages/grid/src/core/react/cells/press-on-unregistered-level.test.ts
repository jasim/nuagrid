// @vitest-environment happy-dom
//
// These grids render with `virtualization: false`: happy-dom has no layout,
// so a virtualized grid (the default) would mount no data columns.

// One mousedown on a child row's cell reaches the cell's handler and then,
// bubbling, the row's. The cell's press moves the cursor, which saves the
// edit open on the parent row; when the saved value takes the parent out of
// the filtered rows, the child level unregisters before the row's handler
// runs. That handler still holds the old level's controller, and its press
// does nothing. Nor does the cursor move that ran the save act on the
// target's level after it: a later registration of the same path starts
// clean. Bug row 31 of the property-testing plan (git history).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { columnPreset } from "../../../column-preset";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "../../runtime/runtime";
import {
  controllerFor,
  cursorManagerFor,
} from "../../runtime/runtime-controls";
import type { GridRuntime } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { childPath, makeRowId, rootPath } from "../../types/identity";
import type { GridPath } from "../../types/identity";
import type { GridPresentation } from "../../types/presentation";
import type { GridSchema } from "../../types/schema";
import { displayedRowById } from "../../types/level-row";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Records every controller lookup of a path after that path unregistered. A
// lookup on a miss creates a controller, which a later registration of the
// same path would inherit. Until the path is registered again, there must be
// none.
const lookups = vi.hoisted(() => ({
  gone: new Set<string>(),
  ofGonePaths: [] as string[],
}));
vi.mock("../../runtime/interaction-runtime", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../runtime/interaction-runtime")>();
  return {
    ...actual,
    createInteractionRuntime: (
      args: Parameters<typeof actual.createInteractionRuntime>[0],
    ) => {
      const inner = actual.createInteractionRuntime(args);
      return {
        ...inner,
        controller: (path: GridPath) => {
          if (lookups.gone.has(path)) lookups.ofGonePaths.push(path);
          return inner.controller(path);
        },
        unregister: (path: GridPath) => {
          inner.unregister(path);
          lookups.gone.add(path);
        },
      };
    },
  };
});

afterEach(() => {
  lookups.gone.clear();
  lookups.ofGonePaths.length = 0;
});

let mounted: { container: HTMLDivElement; root: Root } | null = null;
const pageErrors: unknown[] = [];
const onPageError = (event: ErrorEvent) => {
  pageErrors.push(event.error);
  event.preventDefault();
};

afterEach(async () => {
  window.removeEventListener("error", onPageError);
  pageErrors.length = 0;
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [columnPreset.text({ id: "name", name: "Name" })],
      options: {},
      childLevels: ["lines"],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [columnPreset.text({ id: "qty", name: "Qty" })],
      options: {},
      childLevels: [],
    },
  },
};

const items = rootPath("items");
const lines = childPath(items, "birch", "lines");
const birch = makeRowId(items, "birch");
const line = makeRowId(lines, "l2");

// The root level filters on a name fragment.
function itemsRuntime() {
  const observerErrors: unknown[] = [];
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource<string>({
      schema,
      tree: ["birch", "birchwood", "oak"].map((key) => ({
        rowKey: key,
        levelName: "items",
        columns: { name: key },
        children: {
          lines: ["l1", "l2"].map((lineKey) => ({
            rowKey: lineKey,
            levelName: "lines",
            columns: { qty: lineKey },
          })),
        },
      })),
      levels: {
        items: {
          sortMode: "none",
          filterMode: "client",
          paginationMode: "none",
          compileFilter: (fragment: string | undefined) =>
            fragment === undefined
              ? undefined
              : (columns: Readonly<Record<string, unknown>>) =>
                  String(columns.name).includes(fragment),
        },
        lines: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    }),
    onObserverError: (error) => observerErrors.push(error),
  });
  return { runtime, observerErrors };
}

async function mount(runtime: GridRuntime, presentation: GridPresentation) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(GridRuntimeProvider, {
        runtime,
        children: createElement(GridLevel, {
          virtualization: false,
          path: items,
          presentation,
        }),
      }),
    );
  });
  mounted = { container, root };
}

function cellElement(rowId: string, colId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    `[data-grid-part="row"][data-row-id="${rowId}"] [data-grid-part="cell"][data-col-id="${colId}"]`,
  );
  if (!el) throw new Error(`no cell ${rowId}/${colId}`);
  return el;
}

describe.each<GridPresentation>(["tabular", "cards"])(
  "a press that saves an edit hiding its row, in %s",
  (presentation) => {
    it("does nothing on a row of the child level the save unregistered", async () => {
      const { runtime, observerErrors } = itemsRuntime();
      await runtime.root.data.query!.filter!.set("birch");
      await act(async () => {
        runtime.root.childLevels!.expand(birch);
      });
      await mount(runtime, presentation);
      const lineController = controllerFor(runtime, lines);
      await act(async () => {
        controllerFor(runtime, items).startEdit(
          { rowId: birch, colId: "name" },
          "type",
          "zzz",
        );
      });
      const lineCell = cellElement(line, "qty");
      window.addEventListener("error", onPageError);

      let held: unknown = null;
      await act(async () => {
        try {
          lineCell.dispatchEvent(
            new MouseEvent("mousedown", {
              bubbles: true,
              cancelable: true,
              button: 0,
            }),
          );
        } catch (error) {
          held = error;
        }
      });

      expect(held).toBe(null);
      expect(pageErrors).toEqual([]);
      expect(observerErrors).toEqual([]);
      // The save stands and hides the row, and the child level is gone.
      expect(
        displayedRowById(runtime.root.displayedRows(), birch),
      ).toBeUndefined();
      expect(runtimeInternalsFor(runtime).registeredPaths()).not.toContain(
        lines,
      );
      expect(() => lineController.getState()).toThrow(
        "Grid level is no longer registered.",
      );
      expect(lookups.ofGonePaths).toEqual([]);
      // The move resolves against the state after the save (run to
      // completion): its target's level is gone, so it lands nowhere and the
      // cursor stays where the save left it, here where it was.
      const cursor = runtimeInternalsFor(runtime).coordinator.getState()
        .cellCursor;
      expect(cursor).toBe(null);
      // The press still takes focus for the grid.
      expect(document.activeElement).toBe(
        document.querySelector('[data-grid-part="root"]'),
      );
    });
  },
);

describe("a cell press that saves an edit unregistering the pressed level", () => {
  it("leaves nothing behind for a later registration of the path", async () => {
    const { runtime, observerErrors } = itemsRuntime();
    await runtime.root.data.query!.filter!.set("birch");
    runtime.root.childLevels!.expand(birch);
    cursorManagerFor(runtime).moveCellCursorTo({
      path: items,
      rowId: birch,
      colId: "name",
    });
    const parentController = controllerFor(runtime, items);
    parentController.startEdit({ rowId: birch, colId: "name" }, "type", "zzz");
    // The editor would report its value; none is mounted here.
    parentController.setEditValue("zzz");
    parentController.flushEffects();

    controllerFor(runtime, lines).handleCellPointer(
      { rowId: line, colId: "qty" },
      {
        gesture: "press",
        button: 0,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      },
      "tabular",
    );
    expect(runtimeInternalsFor(runtime).registeredPaths()).not.toContain(
      lines,
    );
    expect(lookups.ofGonePaths).toEqual([]);
    // The press takes focus for the level the cursor landed in.
    expect(parentController.effects.getState()).toEqual([
      { type: "focusContainer" },
    ]);

    // Without the filter the parent row, now named `zzz`, is back.
    await runtime.root.data.query!.filter!.set(undefined);
    runtime.root.childLevels!.expand(birch);

    const again = controllerFor(runtime, lines);
    expect(again.effects.getState()).toEqual([]);
    expect(again.getState().liveCellFocus).toBe(null);
    expect(observerErrors).toEqual([]);
  });
});

describe("a key move inside a child level whose save unregisters that level", () => {
  // The cursor is in the child level and leaves a cell of it. The edit open
  // on the parent row (a host started it; the cursor did not go there) is
  // saved by the move, and its value filters the parent row out, so both the
  // level the cursor leaves and its target go away.
  it("reveals and focuses where the cursor landed, and leaves nothing behind", async () => {
    const { runtime, observerErrors } = itemsRuntime();
    await runtime.root.data.query!.filter!.set("birch");
    runtime.root.childLevels!.expand(birch);
    cursorManagerFor(runtime).moveCellCursorTo({
      path: lines,
      rowId: makeRowId(lines, "l1"),
      colId: "qty",
    });
    const parentController = controllerFor(runtime, items);
    parentController.startEdit({ rowId: birch, colId: "name" }, "type", "zzz");
    parentController.setEditValue("zzz");
    parentController.flushEffects();

    const handled = controllerFor(runtime, lines).handleKey(
      new KeyboardEvent("keydown", { key: "ArrowDown" }),
      "tabular",
    );

    expect(handled).toBe(true);
    expect(runtimeInternalsFor(runtime).registeredPaths()).not.toContain(
      lines,
    );
    expect(lookups.ofGonePaths).toEqual([]);
    const landed = runtimeInternalsFor(runtime).coordinator.getState()
      .cellCursor;
    expect(landed).toMatchObject({
      path: items,
      rowId: makeRowId(items, "birchwood"),
    });
    expect(parentController.effects.getState()).toEqual([
      { type: "focusContainer" },
      {
        type: "scrollFocusIntoView",
        coord: { rowId: landed!.rowId, colId: landed!.colId },
      },
    ]);

    await runtime.root.data.query!.filter!.set(undefined);
    runtime.root.childLevels!.expand(birch);

    const again = controllerFor(runtime, lines);
    expect(again.effects.getState()).toEqual([]);
    expect(again.getState().liveCellFocus).toBe(null);
    expect(observerErrors).toEqual([]);
  });
});
