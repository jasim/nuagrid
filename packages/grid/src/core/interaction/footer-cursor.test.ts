// A footer row cannot hold the cell cursor. Keys never land on one; these
// tests pin that a press on a footer cell does not either, and that a level
// showing only its footer gets no cursor from any key until a data row is
// shown again.
import { describe, expect, it } from "vitest";
import { createGridRuntime, runtimeInternalsFor } from "../runtime/runtime";
import type { GridDataSource } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import {
  makeLevelRowId,
  makeRowId,
  rootPath,
  type GridPath,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";

const column = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
  edit: { editor: () => null, startsOn: ["enter"] as const },
});

const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [column("name"), column("qty")],
      options: {},
      childLevels: [],
    },
  },
};

const root = rootPath("items");
const footerId = makeLevelRowId(root, "footer", "total");
const nodes: TreeNode[] = [
  { rowKey: "a", levelName: "items", columns: { name: "A", qty: 1 } },
  { rowKey: "b", levelName: "items", columns: { name: "B", qty: 2 } },
];

// A level whose rows the test replaces, as a filter or a refetch would: the
// adapter says the rows changed, and the grid fetches them again. The footer
// row stays in every fetch.
function setup(initial: TreeNode[]) {
  let current = initial;
  let rowsChanged: ((path: GridPath) => void) | undefined;
  const dataSource: GridDataSource = syncGridDataSource({
    rootPath: root,
    level: () => ({
      fetch: () => ({
        request: {},
        answer: {
          nodes: current,
          footerRows: [{ rowKey: "total", columns: { name: "Total", qty: 3 } }],
        },
      }),
      // Writes are answered and dropped: the editor test only needs the
      // cells to be editable.
      commit: (ops) => ops.map(() => ({ status: "fulfilled" as const, value: {} })),
    }),
    canHaveChildRows: () => false,
    onRowsChanged: (notify) => {
      rowsChanged = notify;
      return () => {
        rowsChanged = undefined;
      };
    },
  });
  const rt = runtimeInternalsFor(
    createGridRuntime({
      schema,
      dataSource,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    }),
  );
  const show = (next: TreeNode[]) => {
    current = next;
    rowsChanged?.(root);
  };
  return { rt, show };
}

type Key = {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  label: string;
};

const keys: Key[] = [
  { key: "ArrowUp", label: "ArrowUp" },
  { key: "ArrowDown", label: "ArrowDown" },
  { key: "ArrowLeft", label: "ArrowLeft" },
  { key: "ArrowRight", label: "ArrowRight" },
  { key: "Home", label: "Home" },
  { key: "End", label: "End" },
  { key: "Home", ctrlKey: true, label: "Ctrl+Home" },
  { key: "End", ctrlKey: true, label: "Ctrl+End" },
  { key: "ArrowUp", ctrlKey: true, label: "Ctrl+ArrowUp" },
  { key: "ArrowDown", ctrlKey: true, label: "Ctrl+ArrowDown" },
  { key: "PageUp", label: "PageUp" },
  { key: "PageDown", label: "PageDown" },
  { key: "Tab", label: "Tab" },
  { key: "Tab", shiftKey: true, label: "Shift+Tab" },
  { key: "ArrowDown", shiftKey: true, label: "Shift+ArrowDown" },
];

function press(
  rt: ReturnType<typeof setup>["rt"],
  k: Pick<Key, "key" | "shiftKey" | "ctrlKey">,
) {
  rt.controllerFor(root).handleKey(
    {
      key: k.key,
      ctrlKey: !!k.ctrlKey,
      metaKey: false,
      shiftKey: !!k.shiftKey,
      altKey: false,
      preventDefault: () => {},
    } as KeyboardEvent,
    "tabular",
  );
}

function pressCell(
  rt: ReturnType<typeof setup>["rt"],
  rowId: ReturnType<typeof makeRowId>,
  colId: string,
  extend = false,
) {
  rt.coordinator.navigateCell(
    root,
    { type: "cellPressed", target: { rowId, colId }, extend, focus: "take" },
    "tabular",
  );
}

describe("footer rows and the cell cursor", () => {
  // Each starts with the cursor on a data cell, so "places no cursor" shows
  // as the cursor staying where it was.
  const onA = () => ({
    path: root,
    rowId: makeRowId(root, "a"),
    colId: "name",
  });

  it("a press on a footer cell places no cursor", () => {
    const { rt } = setup(nodes);
    pressCell(rt, makeRowId(root, "a"), "name");
    expect(rt.coordinator.getState().cellCursor).toEqual(onA());
    pressCell(rt, footerId, "qty");
    expect(rt.coordinator.getState().cellCursor).toEqual(onA());
  });

  it("a press on a row the level does not display places no cursor", () => {
    const { rt } = setup(nodes);
    pressCell(rt, makeRowId(root, "a"), "name");
    pressCell(rt, makeRowId(root, "not-a-row"), "name");
    expect(rt.coordinator.getState().cellCursor).toEqual(onA());
  });

  it("a click on a footer cell places no cursor", () => {
    const { rt } = setup(nodes);
    pressCell(rt, makeRowId(root, "a"), "name");
    rt.controllerFor(root).handleCellPointer(
      { rowId: footerId, colId: "qty" },
      {
        gesture: "click",
        button: 0,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      },
      "tabular",
    );
    expect(rt.coordinator.getState().cellCursor).toEqual(onA());
  });

  it("a press or Shift+press on a footer cell leaves the cursor, range and row selection as they were", () => {
    const { rt } = setup(nodes);
    const a = makeRowId(root, "a");
    const b = makeRowId(root, "b");
    rt.rowInteraction.selectRow(root, b);
    pressCell(rt, a, "name");
    rt.rowInteraction.selectRow(root, b);
    pressCell(rt, b, "qty", true);
    const before = rt.coordinator.getState().cellCursor;
    const rangeBefore = rt.controllerFor(root).getState().cellSelection;
    const rowsBefore = rt.controllerFor(root).getState().rowSelection;

    pressCell(rt, footerId, "name");
    pressCell(rt, footerId, "qty", true);

    expect(rt.coordinator.getState().cellCursor).toEqual(before);
    expect(rt.controllerFor(root).getState().cellSelection).toEqual(
      rangeBefore,
    );
    expect(rt.controllerFor(root).getState().rowSelection).toEqual(rowsBefore);
  });

  it.each(["replace", "extend", "toggle"] as const)(
    "a %s press on a footer's row header places no cursor and selects no row",
    (gesture) => {
      const { rt } = setup(nodes);
      const a = makeRowId(root, "a");
      pressCell(rt, a, "name");
      rt.rowInteraction.selectRow(root, a);
      const rowsBefore = rt.controllerFor(root).getState().rowSelection;

      rt.coordinator.selectRows(root, {
        type: "rowPressed",
        target: footerId,
        origin: { kind: "cell", target: { rowId: footerId, colId: "name" } },
        gesture,
      });

      expect(rt.coordinator.getState().cellCursor).toEqual({
        path: root,
        rowId: a,
        colId: "name",
      });
      expect(rt.controllerFor(root).getState().rowSelection).toEqual(
        rowsBefore,
      );
    },
  );

  it("a press on a footer cell focuses the level, without a cursor", () => {
    const { rt } = setup(nodes);
    rt.controllerFor(root).flushEffects();
    pressCell(rt, footerId, "qty");
    expect(
      rt.controllerFor(root).effects.getState().map((e) => e.type),
    ).toContain("focusContainer");
    expect(rt.coordinator.getState().cellCursor).toBeNull();
  });

  it("a press on a footer cell leaves an open editor with the keyboard", () => {
    const { rt } = setup(nodes);
    const a = makeRowId(root, "a");
    pressCell(rt, a, "name");
    rt.controllerFor(root).startEdit({ rowId: a, colId: "name" }, "enter");
    expect(rt.controllerFor(root).getState().editing).not.toBeNull();
    rt.controllerFor(root).flushEffects();

    pressCell(rt, footerId, "qty");

    expect(
      rt.controllerFor(root).effects.getState().map((e) => e.type),
    ).not.toContain("focusContainer");
    expect(rt.controllerFor(root).getState().editing).not.toBeNull();
    expect(rt.coordinator.getState().cellCursor).toEqual({
      path: root,
      rowId: a,
      colId: "name",
    });
  });

  it.each(keys)(
    "$label creates no cursor while the level shows only its footer",
    (k) => {
      const { rt } = setup([]);
      expect(rt.displayedRowsFor(root).rows.map((r) => r.id)).toEqual([
        footerId,
      ]);
      press(rt, k);
      expect(rt.coordinator.getState().cellCursor).toBeNull();
    },
  );

  it("keys create the cursor again once a data row is shown", () => {
    const { rt, show } = setup([]);
    press(rt, { key: "End" });
    expect(rt.coordinator.getState().cellCursor).toBeNull();

    show(nodes);
    press(rt, { key: "End" });
    expect(rt.coordinator.getState().cellCursor).toEqual({
      path: root,
      rowId: makeRowId(root, "a"),
      colId: "name",
    });
  });

  it("a filter that leaves only the footer clears the cursor, and a later key or footer press creates none", () => {
    const { rt, show } = setup(nodes);
    pressCell(rt, makeRowId(root, "b"), "qty");
    show([]);
    expect(rt.coordinator.getState().cellCursor).toBeNull();

    pressCell(rt, footerId, "qty");
    for (const k of keys) press(rt, k);
    expect(rt.coordinator.getState().cellCursor).toBeNull();
  });
});
