import { describe, expect, it } from "vitest";
import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  createGridRuntime,
  inMemoryGridDataSource,
  makeRowId,
  rootPath,
  type GridSchema,
} from "../../index";
import { runtimeInternalsFor } from "../../runtime/runtime";
import {
  createRowVirtualizer,
  DEFAULT_ROW_HEIGHT_PX,
  type BodyPiece,
} from "./row-virtualizer";
import { keyEventToCellIntent } from "../../interaction/key-handling";

const schema: GridSchema = {
  rootLevel: "rows",
  levels: {
    rows: {
      name: "rows",
      rowHeaderColumn: "none",
      columns: [
        { id: "name", name: "Name", renderCell: ({ value }) => String(value) },
      ],
      options: {},
      childLevels: [],
    },
  },
};

const ROWS = 1000;
const H = DEFAULT_ROW_HEIGHT_PX;

function setup() {
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: Array.from({ length: ROWS }, (_, i) => ({
        rowKey: `r${i}`,
        levelName: "rows",
        columns: { name: `row ${i}` },
      })),
      levels: {
        rows: { sortMode: "none", filterMode: "none", paginationMode: "none" },
      },
    }),
  });
  const v = createRowVirtualizer(runtime);
  const path = rootPath("rows");
  return { runtime, v, path };
}

function idsOf(path: ReturnType<typeof rootPath>, count: number) {
  return { count, at: (i: number) => (i < count ? makeRowId(path, `r${i}`) : undefined) };
}

function rowsOf(pieces: BodyPiece[]): number[] {
  return pieces.flatMap((p) => (p.kind === "row" ? [p.index] : []));
}

function heightOf(pieces: BodyPiece[]): number {
  return pieces.reduce((sum, p) => sum + (p.kind === "spacer" ? p.height : H), 0);
}

describe("row virtualizer: the body plan", () => {
  it("draws the rows that overlap the window, with spacers for the rest", () => {
    const { v, path } = setup();
    const pieces = v.plan(path, idsOf(path, ROWS), { top: 100 * H, bottom: 110 * H }, "");
    expect(rowsOf(pieces)).toEqual(
      Array.from({ length: 10 }, (_, i) => 100 + i),
    );
    // The spacers and rows add up to the level's whole height.
    expect(heightOf(pieces)).toBe(ROWS * H);
  });

  it("keeps pinned rows outside the window, in display order", () => {
    const { v, path } = setup();
    const pieces = v.plan(
      path,
      idsOf(path, ROWS),
      { top: 100 * H, bottom: 102 * H },
      "5,900",
    );
    expect(rowsOf(pieces)).toEqual([5, 100, 101, 900]);
    expect(heightOf(pieces)).toBe(ROWS * H);
  });

  it("falls back to the estimate band when the model's order disagrees", () => {
    const { v, path } = setup();
    const swapped = {
      count: ROWS,
      at: (i: number) => makeRowId(path, i === 101 ? "r102" : i === 102 ? "r101" : `r${i}`),
    };
    const pieces = v.plan(path, swapped, { top: 100 * H, bottom: 103 * H }, "");
    // Same rows by index, but no spacer comes from a stale model placement.
    expect(rowsOf(pieces)).toEqual([100, 101, 102]);
    expect(pieces[0]).toMatchObject({ kind: "spacer", key: "window", height: 100 * H });
  });

  it("keeps the rows it drew while the model lags the runtime (r2-combine)", () => {
    const { v, path } = setup();
    const first = v.plan(path, idsOf(path, ROWS), { top: 100 * H, bottom: 103 * H }, "");
    v.commitPlan(path, first);
    // The runtime now has a row more at the top (an insert the model has not
    // seen): the same rows sit one index lower and stay drawn, by id.
    const shifted = {
      count: ROWS + 1,
      at: (i: number) => (i === 0 ? makeRowId(path, "new") : makeRowId(path, `r${i - 1}`)),
    };
    const pieces = v.plan(path, shifted, { top: 100 * H, bottom: 103 * H }, "");
    expect(rowsOf(pieces)).toEqual([101, 102, 103]);
    expect(heightOf(pieces)).toBe((ROWS + 1) * H);
  });

  it("plans a lagging level by id lookup with the same pieces as a scan", () => {
    const { runtime, v, path } = setup();
    const internals = runtimeInternalsFor(runtime);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: makeRowId(path, "r700"), colId: "name" },
      "keep",
    );
    const first = v.plan(path, idsOf(path, ROWS), { top: 100 * H, bottom: 103 * H }, "700");
    v.commitPlan(path, first);
    // Two rows inserted at the top, one more between the drawn rows, and
    // one drawn row removed: the model has seen none of it.
    const order = [
      "new0",
      "new1",
      ...Array.from({ length: ROWS }, (_, i) => `r${i}`).flatMap((k) =>
        k === "r101" ? [] : k === "r100" ? [k, "mid"] : [k],
      ),
    ].map((k) => makeRowId(path, k));
    const index = new Map(order.map((id, i) => [id, i]));
    const scan = { count: order.length, at: (i: number) => order[i] };
    const lookups: string[] = [];
    let reads = 0;
    const lookup = {
      count: order.length,
      at: (i: number) => {
        reads++;
        return order[i];
      },
      indexOf: (id: string) => {
        lookups.push(id);
        return index.get(id as never);
      },
    };
    const win = { top: 100 * H, bottom: 103 * H };
    const byScan = v.plan(path, scan, win, "");
    const byLookup = v.plan(path, lookup, win, "");
    expect(byLookup).toEqual(byScan);
    // r100, r102 and the cursor row r700, at their new indexes.
    expect(rowsOf(byLookup)).toEqual([102, 104, 702]);
    expect(byLookup[0]).toEqual({ kind: "spacer", key: `before:${makeRowId(path, "r100")}`, height: 102 * H });
    // Only the kept rows were looked up and read, not every displayed row.
    expect(lookups.length).toBeLessThanOrEqual(4);
    expect(reads).toBeLessThan(20);
    // An index that disagrees with the displayed order falls back to the scan.
    const stale = { ...scan, indexOf: () => 5 };
    expect(v.plan(path, stale, win, "")).toEqual(byScan);
  });

  it("remembers nothing from a plan whose render never committed", () => {
    const { v, path } = setup();
    // A render React threw away (StrictMode, an interrupted transition).
    v.plan(path, idsOf(path, ROWS), { top: 100 * H, bottom: 103 * H }, "");
    const shifted = {
      count: ROWS + 1,
      at: (i: number) => (i === 0 ? makeRowId(path, "new") : makeRowId(path, `r${i - 1}`)),
    };
    const pieces = v.plan(path, shifted, { top: 100 * H, bottom: 103 * H }, "");
    // Nothing was drawn at a commit, so the band comes from the estimate.
    expect(rowsOf(pieces)).toEqual([100, 101, 102]);
  });

  it("draws a bounded band when the model has not caught up with the runtime", () => {
    const { v, path } = setup();
    const pieces = v.plan(path, idsOf(path, 5000), { top: 10 * H, bottom: 13 * H }, "");
    expect(rowsOf(pieces)).toEqual([10, 11, 12]);
    expect(heightOf(pieces)).toBe(5000 * H);
  });
});

describe("row virtualizer: pinned rows", () => {
  it("reports the cursor row only while it is outside the window", () => {
    const { runtime, v, path } = setup();
    const internals = runtimeInternalsFor(runtime);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: makeRowId(path, "r700"), colId: "name" },
      "keep",
    );
    expect(v.keptOutsideKey(path, { top: 0, bottom: 10 * H })).toBe("700");
    expect(
      v.keptOutsideKey(path, { top: 690 * H, bottom: 710 * H }),
    ).toBe("");
  });

  it("does not wake for a cursor move inside the window", () => {
    const { runtime, v, path } = setup();
    const internals = runtimeInternalsFor(runtime);
    const win = { top: 0, bottom: 20 * H };
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: makeRowId(path, "r3"), colId: "name" },
      "keep",
    );
    const before = v.keptOutsideKey(path, win);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: makeRowId(path, "r4"), colId: "name" },
      "keep",
    );
    expect(v.keptOutsideKey(path, win)).toBe(before);
  });
});

describe("page keys", () => {
  it("move by the page size the grid passes, else by 10", () => {
    const { runtime, path } = setup();
    const internals = runtimeInternalsFor(runtime);
    internals.cursorManager.moveCellCursorTo(
      { path, rowId: makeRowId(path, "r0"), colId: "name" },
      "keep",
    );
    const controller = internals.controllerFor(path);
    const args = [
      CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      controller.getState(),
      runtime.level(path).displayedRows(),
      runtime.level(path).schema.columns,
      () => true,
      "tabular",
    ] as const;
    const key = { key: "PageDown", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    expect(keyEventToCellIntent(key, ...args)).toMatchObject({ delta: 10 });
    expect(keyEventToCellIntent(key, ...args, 27)).toMatchObject({ delta: 27 });
  });
});
