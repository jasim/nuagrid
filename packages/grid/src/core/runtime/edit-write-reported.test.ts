// A write that throws when an edit closes, or when the Delete key clears a
// cell, is reported through `onObserverError` and thrown out of nothing: not
// the user's key press, not the host's commit (bug 49). The edit stays closed.

import { describe, expect, it } from "vitest";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";
import { makeRowId, rootPath } from "../types/identity";
import type { LevelSourceState, LevelWrites } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";

const rows = rootPath("rows");
const schema: GridSchema = {
  rootLevel: "rows",
  levels: {
    rows: {
      name: "rows",
      rowHeaderColumn: "none",
      columns: [
        {
          id: "name",
          name: "Name",
          renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
          edit: { editor: () => null, startsOn: ["enter" as const] },
        },
      ],
      options: {},
      childLevels: [],
    },
  },
};

const nodes = (): TreeNode[] => [
  { rowKey: "a", levelName: "rows", columns: { name: "Alpha" } },
  { rowKey: "b", levelName: "rows", columns: { name: "Beta" } },
];

const key = (k: string) =>
  ({
    key: k,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
  }) as KeyboardEvent;

// A level source over the kernel. The kernel refuses a fetch whose rows
// break row identity, so the test publishes such rows through a wrapper
// (`publish`), as a source that breaks the contract would. `edit` stands in
// for the level source's own write verb: a test that passes one that throws
// sees what the grid does when the write itself throws.
function rowsRuntime(edit?: LevelWrites["edit"]) {
  let override: LevelSourceState | null = null;
  const notify = new Set<() => void>();
  const observerErrors: unknown[] = [];
  const runtime = createGridRuntime({
    schema,
    dataSource: syncGridDataSource(
      {
        rootPath: rows,
        level: () => ({
          fetch: () => ({ request: {}, answer: { nodes: nodes() } }),
          commit: (ops) => ops.map(() => ({ status: "fulfilled", value: {} })),
        }),
        canHaveChildRows: () => false,
        refreshDelay: 0,
      },
      {
        extendLevel: (_path, source) => ({
          ...source,
          state: () => override ?? source.state(),
          subscribe: (fn) => {
            notify.add(fn);
            const off = source.subscribe(fn);
            return () => {
              notify.delete(fn);
              off();
            };
          },
          ...(source.write && edit ? { write: { ...source.write, edit } } : {}),
        }),
      },
    ),
    onObserverError: (error) => observerErrors.push(error),
  });
  const internals = runtimeInternalsFor(runtime);
  const coord = { rowId: makeRowId(rows, "a"), colId: "name" };
  internals.cursorManager.moveCellCursorTo({ path: rows, ...coord }, "take");
  const controller = internals.controllerFor(rows);
  const publish = (next: TreeNode[]) => {
    override = { status: "ready", snapshot: { nodes: next, epoch: 1 } };
    for (const fn of notify) fn();
  };
  return { runtime, controller, coord, observerErrors, publish };
}

function breakIdentity(publish: (next: TreeNode[]) => void) {
  const broken = nodes();
  broken[1] = { ...broken[1], rowKey: "a" };
  publish(broken);
}

describe("an edit open when its level's row identity breaks", () => {
  it("closes on Tab and reports the refused write", () => {
    const { runtime, controller, coord, observerErrors, publish } =
      rowsRuntime();
    controller.startEdit(coord, "enter");
    controller.setEditValue("typed");
    breakIdentity(publish);
    expect(runtime.root.data.state().status).toBe("refreshError");

    expect(() => controller.handleKey(key("Tab"), "tabular")).not.toThrow();
    expect(controller.getState().editing).toBe(null);
    expect(observerErrors.map(String)).toEqual([
      expect.stringContaining("has invalid row identity and cannot be mutated"),
    ]);
  });

  it("closes on the editor's commit and reports the refused write", () => {
    const { controller, coord, observerErrors, publish } = rowsRuntime();
    controller.startEdit(coord, "enter");
    breakIdentity(publish);

    expect(() => controller.commitEdit("typed", "stay", "tabular")).not.toThrow();
    expect(controller.getState().editing).toBe(null);
    expect(observerErrors).toHaveLength(1);
  });
});

it("a Delete the source refuses is reported, not thrown out of the key press", () => {
  const { runtime, controller, observerErrors } = rowsRuntime(() => {
    throw new Error("refused");
  });

  expect(() => controller.handleKey(key("Delete"), "tabular")).not.toThrow();
  expect(observerErrors.map(String)).toEqual(["Error: refused"]);
  expect(runtime.root.displayedRow(makeRowId(rows, "a"))?.columns.name).toBe(
    "Alpha",
  );
});
