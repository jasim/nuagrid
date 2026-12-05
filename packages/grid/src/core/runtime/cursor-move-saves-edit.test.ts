// A cursor move off an open edit saves it, with the value its editor last
// reported, whichever route moved the cursor (owner ruling 27). The save is
// made where the cursor is written, so it does not depend on DOM focus: these
// runtimes mount no React at all.

import { describe, expect, it, vi } from "vitest";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";
import { controllerFor, cursorManagerFor } from "./runtime-controls";
import type { GridRuntime } from "./runtime";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  CELL_GRID_WITH_ROW_CLICK_ACTIVATION,
  type GridInteractionConfig,
} from "../types/interaction";
import { makeRowId, rootPath, type RowKey } from "../types/identity";
import type {
  CellEdit,
  GridDataSource,
  LevelDataSource,
} from "../data-sources/types";
import type { GridSchema } from "../types/schema";
import { displayedRowById } from "../types/level-row";

const orders = rootPath("orders");

const textColumn = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  edit: {
    editor: () => null,
    startsOn: ["enter" as const, "doubleClick" as const],
  },
});

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      columns: [textColumn("name"), textColumn("note")],
      options: {},
      childLevels: [],
    },
  },
};

// The writes the grid makes, one call per `edit` or `remove` of the level
// source: `{ kind: "edit", edits }` or `{ kind: "remove", rowKeys }`.
type Write =
  | { readonly kind: "edit"; readonly edits: readonly CellEdit[] }
  | { readonly kind: "remove"; readonly rowKeys: readonly RowKey[] };

function recordingWrites(
  record: (write: Write) => void,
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
          record({ kind: "edit", edits });
          write.edit(edits);
        },
        remove: (rowKeys) => {
          record({ kind: "remove", rowKeys });
          return write.remove(rowKeys);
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

// The filter is a name to hide.
function ordersRuntime(
  interaction: GridInteractionConfig = CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
) {
  const committed = vi.fn<(write: Write) => void>();
  const observerErrors: unknown[] = [];
  const runtime = createGridRuntime({
    schema,
    interaction,
    dataSource: recordingWrites(committed, inMemoryGridDataSource<string>({
      schema,
      tree: ["o1", "o2", "o3", "o4"].map((key) => ({
        rowKey: key,
        levelName: "orders",
        columns: { name: key, note: "" },
      })),
      levels: {
        orders: {
          sortMode: "none",
          filterMode: "client",
          paginationMode: "none",
          compileFilter: (hidden: string | undefined) =>
            hidden === undefined
              ? undefined
              : (columns: Readonly<Record<string, unknown>>) =>
                  columns.name !== hidden,
        },
      },
    })),
    onObserverError: (error) => observerErrors.push(error),
  });
  return { runtime, committed, observerErrors };
}

const cell = (key: string, colId = "name") => ({
  rowId: makeRowId(orders, key),
  colId,
});

// Opens an edit on o2/name holding `value`, with the cursor on it.
function editA(runtime: GridRuntime, value = "typed") {
  const internals = runtimeInternalsFor(runtime);
  internals.cursorManager.moveCellCursorTo(
    { path: orders, ...cell("o2") },
    "take",
  );
  const controller = internals.controllerFor(orders);
  controller.startEdit(cell("o2"), "enter");
  controller.setEditValue(value);
  return controller;
}

function nameOf(runtime: GridRuntime, key: string) {
  return displayedRowById(
    runtime.level(orders).displayedRows(),
    makeRowId(orders, key),
  )?.columns.name;
}

function cursor(runtime: GridRuntime) {
  return runtimeInternalsFor(runtime).coordinator.getState().cellCursor;
}

const click = {
  button: 0,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
} as const;

describe("a cursor move off an open edit saves it", () => {
  it.each<[string, (runtime: GridRuntime) => void]>([
    [
      "the public moveCellCursorTo",
      (runtime) =>
        cursorManagerFor(runtime).moveCellCursorTo({
          path: orders,
          ...cell("o4"),
        }),
    ],
    [
      "an internal move that keeps focus",
      (runtime) =>
        runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo(
          { path: orders, ...cell("o4") },
          "keep",
        ),
    ],
    [
      "the public extendCellSelectionTo",
      (runtime) =>
        cursorManagerFor(runtime).extendCellSelectionTo({
          path: orders,
          ...cell("o4"),
        }),
    ],
    [
      "the public setCellRange",
      (runtime) =>
        cursorManagerFor(runtime).setCellRange(
          orders,
          cell("o3"),
          cell("o4"),
        ),
    ],
    [
      "the public clearCellCursor",
      (runtime) => cursorManagerFor(runtime).clearCellCursor(),
    ],
    [
      "level.focusRow",
      (runtime) => {
        runtime.level(orders).focusRow("o4");
      },
    ],
  ])("through %s", (_, move) => {
    const { runtime, committed, observerErrors } = ordersRuntime();
    const controller = editA(runtime);

    move(runtime);

    expect(controller.getState().editing).toBe(null);
    expect(nameOf(runtime, "o2")).toBe("typed");
    expect(committed).toHaveBeenCalledTimes(1);
    expect(observerErrors).toEqual([]);
  });

  it("through a host double-click on another cell, which then opens its own edit", () => {
    const { runtime } = ordersRuntime();
    const controller = editA(runtime);

    controllerFor(runtime, orders).handleCellPointer(
      cell("o4"),
      { gesture: "doubleClick", ...click },
      "tabular",
    );

    expect(nameOf(runtime, "o2")).toBe("typed");
    expect(controller.getState().editing?.coord).toEqual(cell("o4"));
  });

  it("through a host row activation, before rowActivated fires", () => {
    const { runtime, committed } = ordersRuntime(
      CELL_GRID_WITH_ROW_CLICK_ACTIVATION,
    );
    const controller = editA(runtime);
    const activated = vi.fn();
    runtime.on("rowActivated", activated);

    controllerFor(runtime, orders).handleRowPointer(makeRowId(orders, "o4"), {
      gesture: "click",
      ...click,
    });

    expect(controller.getState().editing).toBe(null);
    expect(nameOf(runtime, "o2")).toBe("typed");
    expect(activated).toHaveBeenCalledTimes(1);
    expect(committed.mock.invocationCallOrder[0]).toBeLessThan(
      activated.mock.invocationCallOrder[0]!,
    );
  });

  it("keeps the edit open for a move onto its own cell", () => {
    const { runtime, committed } = ordersRuntime();
    const controller = editA(runtime);

    cursorManagerFor(runtime).moveCellCursorTo({ path: orders, ...cell("o2") });

    expect(controller.getState().editing?.coord).toEqual(cell("o2"));
    expect(committed).not.toHaveBeenCalled();
  });

  it("cancels an edit whose editor reported no value, writing nothing", () => {
    const { runtime, committed } = ordersRuntime();
    const controller = editA(runtime);
    controller.clearEditValue();

    cursorManagerFor(runtime).moveCellCursorTo({ path: orders, ...cell("o4") });

    expect(controller.getState().editing).toBe(null);
    expect(nameOf(runtime, "o2")).toBe("o2");
    expect(committed).not.toHaveBeenCalled();
  });

  it("through a press, filling the single-column range the edit was opened in before the range is cleared", () => {
    const { runtime, committed } = ordersRuntime();
    const internals = runtimeInternalsFor(runtime);
    internals.cursorManager.setCellRange(orders, cell("o1"), cell("o3"), "take");
    const controller = internals.controllerFor(orders);
    controller.startEdit(cell("o3"), "enter");
    controller.setEditValue("typed");
    const cleared = vi.fn();
    runtime.on("cellSelectionChanged", cleared);

    controllerFor(runtime, orders).handleCellPointer(
      cell("o4", "note"),
      { gesture: "press", ...click },
      "tabular",
    );

    expect(["o1", "o2", "o3", "o4"].map((key) => nameOf(runtime, key))).toEqual(
      ["typed", "typed", "typed", "o4"],
    );
    expect(controller.getState().cellSelection).toBe(null);
    expect(committed).toHaveBeenCalledTimes(1);
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(committed.mock.invocationCallOrder[0]).toBeLessThan(
      cleared.mock.invocationCallOrder[0]!,
    );
  });

  it("leaves the cursor on the target when the saved value filters the edited row out", async () => {
    const { runtime, observerErrors } = ordersRuntime();
    await runtime.root.data.query!.filter!.set("gone");
    editA(runtime, "gone");

    cursorManagerFor(runtime).moveCellCursorTo({ path: orders, ...cell("o4") });

    expect(nameOf(runtime, "o2")).toBe(undefined);
    expect(cursor(runtime)).toMatchObject({ path: orders, ...cell("o4") });
    expect(observerErrors).toEqual([]);
  });
});

describe("a delete of the row being edited", () => {
  it("cancels the edit before it moves the cursor off the row", async () => {
    const { runtime, committed, observerErrors } = ordersRuntime();
    const controller = editA(runtime);

    await runtime.root.removeRow("o2");

    expect(controller.getState().editing).toBe(null);
    expect(committed.mock.calls.map(([event]) => event.kind)).toEqual([
      "remove",
    ]);
    expect(observerErrors).toEqual([]);
  });

  it("leaves an edit on another row open", async () => {
    const { runtime } = ordersRuntime();
    const controller = editA(runtime);

    await runtime.root.removeRow("o4");

    expect(controller.getState().editing?.coord).toEqual(cell("o2"));
    expect(nameOf(runtime, "o2")).toBe("o2");
  });
});
