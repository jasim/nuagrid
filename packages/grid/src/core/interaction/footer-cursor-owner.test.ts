// @vitest-environment happy-dom

// The cursor manager is the owner of "the cell cursor never lands on a row
// that cannot hold it". These tests pin its refusal, which the public cursor
// commands inherit, and the copy command that resolves a footer target
// instead of moving the cursor there.
import { afterEach, describe, expect, it } from "vitest";
import { createGridRuntime, runtimeInternalsFor } from "../runtime/runtime";
import { cursorManagerFor } from "../runtime/runtime-controls";
import { prepareGridCopyTarget } from "../copy/target";
import {
  gridCellIdentityAttrs,
  gridRootIdentityAttrs,
  gridRowIdentityAttrs,
} from "../react/internal/dom-targets";
import type { GridDataSource } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import {
  makeLevelRowId,
  makeRowId,
  rootPath,
  type RowId,
} from "../types/identity";
import type { GridSchema } from "../types/schema";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeSelection } from "../types/selection";

const column = (id: string) => ({
  id,
  name: id,
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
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
const a = makeRowId(root, "a");

function setup() {
  const dataSource: GridDataSource = syncGridDataSource({
    rootPath: root,
    level: () => ({
      fetch: () => ({
        request: {},
        answer: {
          nodes: [{ rowKey: "a", levelName: "items", columns: { name: "A", qty: 1 } }],
          footerRows: [{ rowKey: "total", columns: { name: "Total", qty: 1 } }],
        },
      }),
    }),
    canHaveChildRows: () => false,
  });
  const runtime = createGridRuntime({
    schema,
    dataSource,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  });
  return { runtime, internals: runtimeInternalsFor(runtime) };
}

function cellTarget(rowId: RowId, colId: string): HTMLElement {
  const set = (el: HTMLElement, attrs: Record<string, string>) => {
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    return el;
  };
  const rootEl = set(document.createElement("div"), gridRootIdentityAttrs(root));
  const rowEl = set(document.createElement("div"), gridRowIdentityAttrs(rowId));
  const cellEl = set(document.createElement("div"), gridCellIdentityAttrs(colId));
  const content = document.createElement("span");
  cellEl.append(content);
  rowEl.append(cellEl);
  rootEl.append(rowEl);
  document.body.append(rootEl);
  return content;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the cursor manager refuses a cell cursor on a row that cannot hold it", () => {
  it.each([
    ["a footer row", footerId],
    ["a row the level does not display", makeRowId(root, "missing")],
  ])("moveCellCursorTo throws for %s", (_label, rowId) => {
    const { runtime } = setup();
    const cursors = cursorManagerFor(runtime);
    expect(() =>
      cursors.moveCellCursorTo({ path: root, rowId, colId: "qty" }),
    ).toThrow(/not a displayed row that can hold the cell cursor/);
    expect(cursors.currentCellCursor()).toBeNull();
  });

  it("extendCellSelectionTo and setCellRange throw for a footer head", () => {
    const { runtime } = setup();
    const cursors = cursorManagerFor(runtime);
    cursors.moveCellCursorTo({ path: root, rowId: a, colId: "name" });
    expect(() =>
      cursors.extendCellSelectionTo({ path: root, rowId: footerId, colId: "qty" }),
    ).toThrow(/not a displayed row that can hold the cell cursor/);
    expect(() =>
      cursors.setCellRange(
        root,
        { rowId: a, colId: "name" },
        { rowId: footerId, colId: "qty" },
      ),
    ).toThrow(/not a displayed row that can hold the cell cursor/);
    expect(cursors.currentCellCursor()).toEqual({
      path: root,
      rowId: a,
      colId: "name",
    });
  });
});

describe("copy on a footer cell", () => {
  it("copies that cell and leaves the cursor where it was", () => {
    const { runtime, internals } = setup();
    internals.cursorManager.moveCellCursorTo(
      { path: root, rowId: a, colId: "name" },
      "take",
    );

    const target = prepareGridCopyTarget(runtime, cellTarget(footerId, "qty"), "tabular");

    expect(target).toEqual({
      path: root,
      presentation: "tabular",
      selection: makeSelection({ rowId: footerId, colId: "qty" }),
    });
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path: root,
      rowId: a,
      colId: "name",
    });
  });
});
