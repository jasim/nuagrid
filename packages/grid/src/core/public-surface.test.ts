import { describe, expect, expectTypeOf, it } from "vitest";
import {
  controllerFor,
  createGridRuntime,
  cursorManagerFor,
  inMemoryGridDataSource,
  makeRowId,
  rootPath,
  ROW_MULTISELECT_LIST,
  type CellActivationGesture,
  type CellActivationTrigger,
  type ControllerState,
  type CursorManager,
  type GridActiveRow,
  type GridController,
  type GridEffect,
  type GridReadonlyStore,
  type GridSchema,
  type LevelRowOfKind,
} from "./index";

type ActiveRowFor<Kind extends GridActiveRow["row"]["kind"]> = Extract<
  GridActiveRow,
  { row: { kind: Kind } }
>;

const runtimeSchema: GridSchema = {
  rootLevel: "rows",
  levels: {
    rows: {
      name: "rows",
      rowHeaderColumn: "none",
      columns: [
        {
          id: "name",
          name: "Name",
          renderCell: ({ value }) => String(value ?? ""),
        },
      ],
      options: {},
      childLevels: [],
    },
  },
};

function publicRuntime() {
  return createGridRuntime({
    schema: runtimeSchema,
    interaction: ROW_MULTISELECT_LIST,
    dataSource: inMemoryGridDataSource({
      schema: runtimeSchema,
      tree: [{ rowKey: "a", levelName: "rows", columns: { name: "Alpha" } }],
      levels: {
        rows: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
        },
      },
    }),
  });
}

describe("grid public surface", () => {
  it("represents every active-row kind through the public discriminated union", () => {
    expectTypeOf<LevelRowOfKind<"data">["kind"]>().toEqualTypeOf<"data">();
    expectTypeOf<LevelRowOfKind<"rollup">["kind"]>().toEqualTypeOf<"rollup">();
    expectTypeOf<
      LevelRowOfKind<"opening">["kind"]
    >().toEqualTypeOf<"opening">();
    expectTypeOf<
      LevelRowOfKind<"closing">["kind"]
    >().toEqualTypeOf<"closing">();
    expectTypeOf<
      LevelRowOfKind<"subtotal">["kind"]
    >().toEqualTypeOf<"subtotal">();
    expectTypeOf<LevelRowOfKind<"footer">["kind"]>().toEqualTypeOf<"footer">();
    expectTypeOf<
      LevelRowOfKind<"phantom">["kind"]
    >().toEqualTypeOf<"phantom">();
    expectTypeOf<ActiveRowFor<"data">["row"]["kind"]>().toEqualTypeOf<"data">();
    expectTypeOf<
      ActiveRowFor<"rollup">["row"]["kind"]
    >().toEqualTypeOf<"rollup">();
    expectTypeOf<
      ActiveRowFor<"opening">["row"]["kind"]
    >().toEqualTypeOf<"opening">();
    expectTypeOf<
      ActiveRowFor<"closing">["row"]["kind"]
    >().toEqualTypeOf<"closing">();
    expectTypeOf<
      ActiveRowFor<"subtotal">["row"]["kind"]
    >().toEqualTypeOf<"subtotal">();
    expectTypeOf<
      ActiveRowFor<"footer">["row"]["kind"]
    >().toEqualTypeOf<"footer">();
    expectTypeOf<
      ActiveRowFor<"phantom">["row"]["kind"]
    >().toEqualTypeOf<"phantom">();
  });
  it("retains the public cell activation type names", () => {
    expectTypeOf<CellActivationGesture>().toEqualTypeOf<
      "enter" | "space" | "click" | "doubleClick"
    >();
    expectTypeOf<CellActivationTrigger>().toEqualTypeOf<
      | { readonly kind: "keyboard"; readonly gesture: "enter" | "space" }
      | { readonly kind: "pointer"; readonly gesture: "click" | "doubleClick" }
    >();
  });
  it("does not export removed internal grid APIs", async () => {
    const mod = (await import("./index")) as Record<string, unknown>;

    expect(mod).not.toHaveProperty("GridTree");
    expect(mod).not.toHaveProperty("applyTransaction");
    expect(mod).not.toHaveProperty("Transaction");
    expect(mod).not.toHaveProperty("initialSortByPath");
    expect(mod).not.toHaveProperty("initialFilterByPath");
    expect(mod).not.toHaveProperty("useDisplayedRows");
    expect(mod).not.toHaveProperty("computeDisplayedRows");
  });

  it("exports the runtime, React bridge, and grid data-source factories", async () => {
    const mod = (await import("./index")) as Record<string, unknown>;

    expect(typeof mod.createGridRuntime).toBe("function");
    expect(typeof mod.GridRuntimeProvider).toBe("function");
    expect(typeof mod.prepareGridCopyTarget).toBe("function");
    expect(mod).not.toHaveProperty("GridCopyContextMenu");
    expect(typeof mod.serializeGridCopyTargetToCsv).toBe("function");
    expect(typeof mod.resolveCellSelectionRectangle).toBe("function");
    expect(typeof mod.useGridRuntimeEffect).toBe("function");
    expect(typeof mod.useGridActiveRow).toBe("function");
    expect(typeof mod.useCellSelectionRectangle).toBe("function");
    expect(typeof mod.GridLevel).toBe("function");
    expect(typeof mod.inMemoryGridDataSource).toBe("function");
    expect(typeof mod.restGridDataSource).toBe("function");
    expect(mod).not.toHaveProperty("GridRuntimeRoot");
    expect(mod).not.toHaveProperty("useCommittedDisposableResource");
    expect(mod).not.toHaveProperty("useGridRuntimeResource");
    expect(typeof mod.restLevelSource).toBe("function");
    expect(typeof mod.commitEach).toBe("function");
    expect(typeof mod.inMemoryLevelSource).toBe("function");
    expect(typeof mod.inMemoryReadonlyLevelSource).toBe("function");
    expect(typeof mod.useLevelSourceState).toBe("function");
    expect(mod).not.toHaveProperty("summarizeCellSelection");
  });

  it("publishes exactly the proposed GridRuntime keys", () => {
    const runtime = publicRuntime();

    expect(Object.keys(runtime).sort()).toEqual([
      "activeRow",
      "dispose",
      "hasUnsavedWork",
      "interaction",
      "isDisposed",
      "level",
      "on",
      "registeredLevels",
      "root",
      "rowOperations",
      "schema",
      "schemaAt",
      "subscribeActiveRow",
      "subscribeLevels",
    ]);
    expect(runtime).not.toHaveProperty("controllerFor");
    expect(runtime).not.toHaveProperty("cursorManager");
    expect(runtime).not.toHaveProperty("invalidateDisplayedRows");
    expect(runtime).not.toHaveProperty("requestLoadedRowsBoundary");
    expect(runtime).not.toHaveProperty("sourceFor");
  });

  it("exports cursor and controller commands from the main entry", async () => {
    const mod = (await import("./index")) as Record<string, unknown>;

    expect(typeof mod.controllerFor).toBe("function");
    expect(typeof mod.cursorManagerFor).toBe("function");
    expect(mod).not.toHaveProperty("runtimeInternalsFor");
    expect(mod).not.toHaveProperty("createGridCoordinator");
    expect(mod).not.toHaveProperty("createPhantomRowLifecycle");
    expect(mod).not.toHaveProperty("createPhantomChannel");
    expect(mod).not.toHaveProperty("cellActivationFor");
    expect(mod).not.toHaveProperty("materializedChildren");
    expect(mod).not.toHaveProperty("planCursorContinuationForRowRemoval");
    expect(mod).not.toHaveProperty("applyCursorContinuation");
    expect(mod).not.toHaveProperty("invalidateDisplayedRows");
    expect(mod).not.toHaveProperty("requestLoadedRowsBoundary");

    const runtime = publicRuntime();
    const path = rootPath("rows");
    const rowId = makeRowId(path, "a");
    const cursors = cursorManagerFor(runtime);
    cursors.moveRowCursorTo({ path, rowId });

    expect(cursors.currentRowCursor()).toEqual({ path, rowId });
    expect(cursorManagerFor(runtime)).toBe(cursors);
    expect(controllerFor(runtime, path)).toBe(controllerFor(runtime, path));
    expect(controllerFor(runtime, path).getState().liveRowFocus).toBe(rowId);

    runtime.dispose();
    expect(() => cursors.currentRowCursor()).toThrow();
  });

  it("types the cursor and controller commands with public types", () => {
    expectTypeOf(cursorManagerFor).returns.toEqualTypeOf<CursorManager>();
    expectTypeOf(controllerFor).returns.toEqualTypeOf<GridController>();
    expectTypeOf<GridController>().toMatchTypeOf<
      GridReadonlyStore<ControllerState>
    >();
    expectTypeOf<GridController["effects"]>().toEqualTypeOf<
      GridReadonlyStore<readonly GridEffect[]>
    >();
  });

  it("returns frozen schema and interaction snapshots", () => {
    const runtime = publicRuntime();
    const level = runtime.schema.levels.rows;

    expect(Object.isFrozen(runtime.schema)).toBe(true);
    expect(Object.isFrozen(runtime.schema.levels)).toBe(true);
    expect(Object.isFrozen(level)).toBe(true);
    expect(Object.isFrozen(level.columns)).toBe(true);
    expect(Object.isFrozen(level.columns[0])).toBe(true);
    expect(Object.isFrozen(level.options)).toBe(true);
    expect(Object.isFrozen(level.childLevels)).toBe(true);
    expect(Object.isFrozen(runtime.interaction)).toBe(true);
    expect(Object.isFrozen(runtime.interaction.activeRow)).toBe(true);
    expect(Object.isFrozen(runtime.interaction.selectedRows)).toBe(true);
    expect(runtime.interaction.activeRow).not.toHaveProperty("activation");
  });
});
