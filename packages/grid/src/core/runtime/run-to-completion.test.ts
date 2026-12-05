// Run to completion (packages/grid/src/core/sync/DESIGN.md,
// "The runtime"): one queue for every runtime input, handled one at a time.
// An input raised while another is handled waits its turn, and a cursor move
// is two messages: `Move` saves the edit it leaves, and `ResolveMove`
// resolves the target against the state after the save.

import { describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../data-sources/memory/in-memory-grid-source";
import type { GridDataSource, LevelDataSource } from "../data-sources/types";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeRowId, rootPath } from "../types/identity";
import { displayedRowById } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { createGridRuntime, runtimeInternalsFor, type GridRuntime } from "./runtime";
import { controllerFor, cursorManagerFor } from "./runtime-controls";

const orders = rootPath("orders");

const textColumn = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  edit: { editor: () => null, startsOn: ["enter" as const] },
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

// `during.write` is true while the level source's `edit` runs, including the
// publish the source makes inside it; `edits` lists the rows each edit wrote.
function ordersRuntime() {
  const during = { write: false };
  const edits: string[] = [];
  const observerErrors: unknown[] = [];
  const memory = inMemoryGridDataSource<string>({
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
        // The filter is a name to hide.
        compileFilter: (hidden: string | undefined) =>
          hidden === undefined
            ? undefined
            : (columns: Readonly<Record<string, unknown>>) =>
                columns.name !== hidden,
      },
    },
  });
  const marking = (source: LevelDataSource): LevelDataSource => {
    const write = source.write!;
    return {
      ...source,
      write: {
        ...write,
        edit: (changes) => {
          edits.push(changes.map((change) => change.rowKey).join(","));
          during.write = true;
          try {
            write.edit(changes);
          } finally {
            during.write = false;
          }
        },
      },
    };
  };
  const dataSource: GridDataSource = {
    ...memory,
    rootSource: () => marking(memory.rootSource()),
  };
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource,
    onObserverError: (error) => observerErrors.push(error),
  });
  return { runtime, during, edits, observerErrors };
}

const cell = (key: string, colId = "name") => ({
  rowId: makeRowId(orders, key),
  colId,
});

function nameOf(runtime: GridRuntime, key: string): unknown {
  return displayedRowById(
    runtime.root.displayedRows(),
    makeRowId(orders, key),
  )?.columns.name;
}

function cursor(runtime: GridRuntime) {
  return cursorManagerFor(runtime).currentCellCursor();
}

// Opens an edit on o2/name holding `value`, with the cursor on it.
function editO2(runtime: GridRuntime, value: string) {
  cursorManagerFor(runtime).moveCellCursorTo({ path: orders, ...cell("o2") });
  const controller = controllerFor(runtime, orders);
  controller.startEdit(cell("o2"), "enter");
  controller.setEditValue(value);
  return controller;
}

const press = {
  gesture: "press",
  button: 0,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
} as const;

describe("an input raised while another is handled waits its turn", () => {
  it("a host listener that writes from `saved` sees its write handled after the change that told it", () => {
    const { runtime, observerErrors } = ordersRuntime();
    const heard: string[] = [];
    runtime.on("saved", ({ op }) => {
      if (op.kind === "set" && op.rowKey === "o2") {
        runtime.root.writeCell(cell("o3"), "from saved");
      }
    });
    runtime.on("saved", ({ op }) => {
      if (op.kind === "set") {
        heard.push(`${op.rowKey}, o3 shows ${String(nameOf(runtime, "o3"))}`);
      }
    });

    runtime.root.writeCell(cell("o2"), "typed");

    // Every listener hears of o2's save before anything of the write it
    // led to, and while the rows show the state that save left.
    expect(heard).toEqual(["o2, o3 shows o3", "o3, o3 shows from saved"]);
    expect(nameOf(runtime, "o3")).toBe("from saved");
    expect(observerErrors).toEqual([]);
  });

  it("a command a host listener makes while the runtime is busy waits its turn", () => {
    const { runtime, edits, observerErrors } = ordersRuntime();
    let editsInListener: string[] = [];
    runtime.on("saved", ({ op }) => {
      if (op.kind !== "set" || op.rowKey !== "o2") return;
      // The write waits: it answers that it is taken, and reaches the
      // source once the listener is done.
      expect(runtime.root.writeCell(cell("o3"), "from saved")).toBe(true);
      editsInListener = [...edits];
    });

    runtime.root.writeCell(cell("o2"), "typed");

    expect(editsInListener).toEqual(["o2"]);
    expect(edits).toEqual(["o2", "o3"]);
    expect(nameOf(runtime, "o3")).toBe("from saved");
    expect(observerErrors).toEqual([]);
  });

  it("a listener hears of a step once it is done", () => {
    const { runtime, observerErrors } = ordersRuntime();
    const controller = editO2(runtime, "typed");
    const whenEditClosed: unknown[] = [];
    controller.subscribe((state, previous) => {
      if (previous.editing && !state.editing) {
        whenEditClosed.push(cursor(runtime)?.rowId, nameOf(runtime, "o2"));
      }
    });

    cursorManagerFor(runtime).moveCellCursorTo({ path: orders, ...cell("o4") });

    // The edit closes in `Move`; the listener hears of it once the cursor
    // has landed too.
    expect(whenEditClosed).toEqual([makeRowId(orders, "o4"), "typed"]);
    expect(observerErrors).toEqual([]);
  });

  it("an async command a host listener makes settles once it has run", async () => {
    const { runtime, observerErrors } = ordersRuntime();
    let removal: Promise<void> | undefined;
    runtime.on("saved", ({ op }) => {
      if (op.kind === "set" && op.rowKey === "o2") {
        removal = runtime.root.removeRow("o3");
      }
    });

    runtime.root.writeCell(cell("o2"), "typed");

    expect(nameOf(runtime, "o3")).toBe(undefined);
    await expect(removal).resolves.toBe(undefined);
    expect(observerErrors).toEqual([]);
  });

  it("a publish raised inside a write call is handled after that call's step", () => {
    const { runtime, during, observerErrors } = ordersRuntime();
    const handledDuringWrite: boolean[] = [];
    runtime.root.data.subscribe(() => handledDuringWrite.push(during.write));

    runtime.root.writeCell(cell("o2"), "typed");

    expect(handledDuringWrite.length).toBeGreaterThan(0);
    expect(handledDuringWrite.every((inside) => !inside)).toBe(true);
    expect(nameOf(runtime, "o2")).toBe("typed");
    expect(observerErrors).toEqual([]);
  });
});

describe("a move off an open edit saves it, and resolves against the state after the save", () => {
  it.each<[string, (runtime: GridRuntime) => void]>([
    [
      "the public moveCellCursorTo",
      (runtime) =>
        cursorManagerFor(runtime).moveCellCursorTo({ path: orders, ...cell("o4") }),
    ],
    [
      "level.focusRow",
      (runtime) => {
        runtime.root.focusRow("o4");
      },
    ],
    [
      "a press on another cell",
      (runtime) => {
        controllerFor(runtime, orders).handleCellPointer(
          cell("o4"),
          press,
          "tabular",
        );
      },
    ],
    [
      "an internal move outside any command",
      (runtime) =>
        runtimeInternalsFor(runtime).cursorManager.moveCellCursorTo(
          { path: orders, ...cell("o4") },
          "keep",
        ),
    ],
  ])("through %s: the cursor lands once the rows show the save", (_, move) => {
    const { runtime, observerErrors } = ordersRuntime();
    const controller = editO2(runtime, "typed");
    const atLanding: unknown[] = [];
    cursorManagerFor(runtime).subscribe(() => {
      if (cursor(runtime)?.rowId === makeRowId(orders, "o4")) {
        atLanding.push(nameOf(runtime, "o2"));
      }
    });

    move(runtime);

    expect(controller.getState().editing).toBe(null);
    expect(atLanding).toEqual(["typed"]);
    expect(cursor(runtime)).toEqual({ path: orders, ...cell("o4") });
    expect(observerErrors).toEqual([]);
  });

  it("through clearCellCursor: the cursor leaves once the rows show the save", () => {
    const { runtime } = ordersRuntime();
    editO2(runtime, "typed");
    const atLeaving: unknown[] = [];
    cursorManagerFor(runtime).subscribe(() => {
      if (cursor(runtime) === null) atLeaving.push(nameOf(runtime, "o2"));
    });

    cursorManagerFor(runtime).clearCellCursor();

    expect(atLeaving).toEqual(["typed"]);
  });

  it("lands on the nearest row that survives when the save takes the target's row away", async () => {
    const { runtime, observerErrors } = ordersRuntime();
    await runtime.root.data.query!.filter!.set("gone");
    editO2(runtime, "gone");

    // The target is the edited row itself, in another column: the save
    // filters the row out before the move resolves.
    cursorManagerFor(runtime).moveCellCursorTo({
      path: orders,
      ...cell("o2", "note"),
    });

    expect(nameOf(runtime, "o2")).toBe(undefined);
    expect(cursor(runtime)).toEqual({ path: orders, ...cell("o3", "note") });
    expect(observerErrors).toEqual([]);
  });
});
