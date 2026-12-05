// A level's cells share one LevelCellState, which wakes only the cells of
// the rows a change concerns. These tests subscribe a listener per row, as
// the cells of each row do, and count which ones a change runs.

import { describe, expect, it, vi } from "vitest";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import type {
  CellWriteState,
  GridDataSource,
  LevelSnapshot,
  LevelSourceState,
} from "../../data-sources/types";
import { createGridRuntime, type GridRuntime } from "../../runtime/runtime";
import { cursorManagerFor } from "../../runtime/runtime-controls";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { makeRowId, rootPath, type RowId } from "../../types/identity";
import type { TreeNode } from "../../types/level-row";
import type { GridSchema } from "../../types/schema";
import { cellStatusOf, levelCellStateFor } from "./cell-state";

const text = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  compare: (x: unknown, y: unknown) => Number(x) - Number(y),
});

const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [text("a"), text("b"), text("c")],
      options: {},
      childLevels: [],
    },
  },
};

const path = rootPath("items");
const ROWS = 10;
const nodes: TreeNode[] = Array.from({ length: ROWS }, (_, i) => ({
  rowKey: `r${i}`,
  levelName: "items",
  columns: { a: i, b: i, c: i },
}));
const rowId = (i: number) => makeRowId(path, `r${i}`);
const colOrder = ["a", "b", "c"];

function inMemoryRuntime(): GridRuntime {
  return createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: nodes,
      levels: {
        items: { sortMode: "client", filterMode: "none", paginationMode: "none" },
      },
    }),
  });
}

// Subscribes one listener per row to its facts and one to its writes, and
// returns the rows each change woke.
function watchRows(runtime: GridRuntime) {
  const cells = levelCellStateFor(runtime, path);
  const facts: number[] = [];
  const writes: number[] = [];
  const offs: (() => void)[] = [];
  for (let i = 0; i < ROWS; i++) {
    offs.push(cells.subscribeRowFacts(rowId(i), () => facts.push(i)));
    offs.push(cells.subscribeRowWrites(`r${i}`, () => writes.push(i)));
  }
  return {
    cells,
    facts,
    writes,
    take() {
      // A command can change the controller more than once (the focus, then
      // the range); each row is listed once.
      const out = {
        facts: [...new Set(facts)].sort(),
        writes: [...new Set(writes)].sort(),
      };
      facts.length = 0;
      writes.length = 0;
      return out;
    },
    off() {
      for (const off of offs) off();
    },
  };
}

describe("LevelCellState", () => {
  it("is shared by the cells of one level registration", () => {
    const runtime = inMemoryRuntime();
    expect(levelCellStateFor(runtime, path)).toBe(
      levelCellStateFor(runtime, path),
    );
  });

  it("wakes the rows a cursor move leaves and enters, and no others", () => {
    const runtime = inMemoryRuntime();
    const watched = watchRows(runtime);
    const cursor = cursorManagerFor(runtime);

    cursor.moveCellCursorTo({ path, rowId: rowId(1), colId: "a" });
    expect(watched.take()).toEqual({ facts: [1], writes: [] });
    cursor.moveCellCursorTo({ path, rowId: rowId(2), colId: "b" });
    expect(watched.take()).toEqual({ facts: [1, 2], writes: [] });
    // A move along the row changes only that row's cells.
    cursor.moveCellCursorTo({ path, rowId: rowId(2), colId: "c" });
    expect(watched.take()).toEqual({ facts: [2], writes: [] });
    expect(
      colOrder.map((colId) =>
        cellStatusOf(watched.cells.rowFacts(rowId(2)), colId, colOrder),
      ),
    ).toEqual(["none", "none", "focus"]);
    watched.off();
  });

  it("wakes the rows a range change covers or uncovers", () => {
    const runtime = inMemoryRuntime();
    const watched = watchRows(runtime);
    const cursor = cursorManagerFor(runtime);
    cursor.moveCellCursorTo({ path, rowId: rowId(2), colId: "a" });
    watched.take();

    cursor.extendCellSelectionTo({ path, rowId: rowId(4), colId: "b" });
    expect(watched.take().facts).toEqual([2, 3, 4]);
    // Growing the range by a row wakes that row and the head's old and new
    // rows; rows that stay inside with the same columns stay asleep.
    cursor.extendCellSelectionTo({ path, rowId: rowId(5), colId: "b" });
    expect(watched.take().facts).toEqual([4, 5]);
    expect(
      colOrder.map((colId) =>
        cellStatusOf(watched.cells.rowFacts(rowId(3)), colId, colOrder),
      ),
    ).toEqual(["in-selection", "in-selection", "none"]);
    watched.off();
  });

  it("wakes no cell for a cell write to a source without write states", () => {
    const runtime = inMemoryRuntime();
    const watched = watchRows(runtime);
    cursorManagerFor(runtime).moveCellCursorTo({
      path,
      rowId: rowId(1),
      colId: "a",
    });
    watched.take();

    runtime.root.writeCell({ rowId: rowId(3), colId: "b" }, 99);
    expect(watched.take()).toEqual({ facts: [], writes: [] });
    watched.off();
  });

  it("wakes the rows a reorder moves into or out of a range, and only those", async () => {
    const runtime = inMemoryRuntime();
    const watched = watchRows(runtime);
    const cursor = cursorManagerFor(runtime);
    cursor.moveCellCursorTo({ path, rowId: rowId(0), colId: "a" });
    cursor.extendCellSelectionTo({ path, rowId: rowId(2), colId: "a" });
    runtime.root.writeCell({ rowId: rowId(5), colId: "c" }, 0.5);
    watched.take();

    // By c: r0, r5, r1, r2, … — r5 moves into the range r0 to r2.
    await runtime.root.data.query!.sort!.set([{ colId: "c", direction: "asc" }]);
    expect(watched.take().facts).toEqual([5]);
    // By a, descending: … r2, r1, r0 — r5 leaves it again.
    await runtime.root.data.query!.sort!.set([{ colId: "a", direction: "desc" }]);
    expect(watched.take().facts).toEqual([5]);
    watched.off();
  });

  // The level source here is written by hand, not an adapter: the test
  // states the exact cell-write maps a source publishes, including the
  // rebuilt-but-equal maps of the last step, which the runtime must accept
  // from any source.
  it("wakes only the row whose write states changed", () => {
    let snapshot: LevelSnapshot = { nodes, epoch: 1 };
    const listeners = new Set<() => void>();
    const publish = (next: LevelSnapshot) => {
      snapshot = next;
      for (const listener of listeners) listener();
    };
    const dataSource: GridDataSource = {
      rootSource: () => ({
        state: (): LevelSourceState => ({ status: "ready", snapshot }),
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        dispose: () => listeners.clear(),
      }),
      resolveChild: () => {
        throw new Error("no child levels");
      },
      canHaveChildRows: () => false,
      dispose: () => {},
    };
    const runtime = createGridRuntime({ schema, dataSource });
    const watched = watchRows(runtime);

    const r3: ReadonlyMap<string, CellWriteState> = new Map([
      ["b", { kind: "pending" }],
    ]);
    publish({ nodes, epoch: 1, cellWrites: new Map([["r3", r3]]) });
    expect(watched.take()).toEqual({ facts: [], writes: [3] });
    expect(watched.cells.rowWrites("r3")?.get("b")).toEqual({
      kind: "pending",
    });

    // r3 keeps its map while r6 gains one.
    publish({
      nodes,
      epoch: 1,
      cellWrites: new Map<string, ReadonlyMap<string, CellWriteState>>([
        ["r3", r3],
        ["r6", new Map([["a", { kind: "rejected", reason: "no", value: 1 }]])],
      ]),
    });
    expect(watched.take()).toEqual({ facts: [], writes: [6] });

    // A source may build every row's map anew; r3's entries are the same.
    publish({
      nodes,
      epoch: 1,
      cellWrites: new Map<string, ReadonlyMap<string, CellWriteState>>([
        ["r3", new Map(r3)],
        ["r6", snapshot.cellWrites!.get("r6")!],
      ]),
    });
    expect(watched.take()).toEqual({ facts: [], writes: [] });
    watched.off();
  });

  it("wakes every listener of a row when one of them throws", () => {
    const reported: unknown[] = [];
    vi.stubGlobal("reportError", (error: unknown) => reported.push(error));
    try {
      const runtime = inMemoryRuntime();
      const cells = levelCellStateFor(runtime, path);
      const woken: string[] = [];
      const offs = [
        cells.subscribeRowFacts(rowId(1), () => {
          woken.push("first");
          throw new Error("cell failed");
        }),
        cells.subscribeRowFacts(rowId(1), () => woken.push("second")),
      ];
      cursorManagerFor(runtime).moveCellCursorTo({
        path,
        rowId: rowId(1),
        colId: "a",
      });
      expect(woken).toEqual(["first", "second"]);
      expect(reported).toEqual([new Error("cell failed")]);
      for (const off of offs) off();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("observes the level only while a cell listens", () => {
    const runtime = inMemoryRuntime();
    const cells = levelCellStateFor(runtime, path);
    let woken = 0;
    const off = cells.subscribeRowFacts(rowId(1), () => {
      woken += 1;
    });
    const cursor = cursorManagerFor(runtime);
    cursor.moveCellCursorTo({ path, rowId: rowId(1), colId: "a" });
    expect(woken).toBe(1);
    off();
    cursor.moveCellCursorTo({ path, rowId: rowId(2), colId: "a" });
    expect(woken).toBe(1);
    // A later listener starts from the facts as they are then.
    const rows: RowId[] = [];
    const offAgain = cells.subscribeRowFacts(rowId(2), () => {
      rows.push(rowId(2));
    });
    cursor.moveCellCursorTo({ path, rowId: rowId(2), colId: "a" });
    expect(rows).toEqual([]);
    cursor.moveCellCursorTo({ path, rowId: rowId(3), colId: "a" });
    expect(rows).toEqual([rowId(2)]);
    offAgain();
  });
});
