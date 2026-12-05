import { describe, expect, it, vi } from "vitest";
import { createGridRuntime } from "./runtime";
import type { GridDataSource } from "../data-sources/types";
import { syncGridDataSource } from "../sync/level";
import {
  childPath,
  makeRowId,
  rootPath,
  trailingEdge,
  type GridPath,
} from "../types/identity";
import type { TreeNode } from "../types/level-row";
import { ROW_PRIMARY_MASTER_DETAIL } from "../types/interaction";
import type { GridSchema, LevelSchema } from "../types/schema";

const nameColumn = {
  id: "name",
  name: "Name",
  renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
};

function journalSchema(defaultExpanded?: boolean): GridSchema {
  const journals: LevelSchema = {
    name: "journals",
    rowHeaderColumn: "none",
    columns: [nameColumn],
    options: {},
    childLevels: ["lines"],
    ...(defaultExpanded === undefined ? {} : { defaultExpanded }),
  };
  const lines: LevelSchema = {
    name: "lines",
    rowHeaderColumn: "none",
    columns: [nameColumn],
    options: {},
    childLevels: [],
  };
  return { rootLevel: "journals", levels: { journals, lines } };
}

const journal = (key: string): TreeNode => ({
  rowKey: key,
  levelName: "journals",
  columns: { name: key },
});

// A data source whose root rows the test replaces, as another client's
// change or a page change would (the adapter reports the rows changed and
// the grid fetches them), and whose child levels each hold one line.
// `canHaveChildRows` answers for every row unless the test passes its own.
function journalsRig(
  initial: readonly TreeNode[],
  canHaveChildRows: GridDataSource["canHaveChildRows"] = () => true,
) {
  let nodes = initial;
  let rowsChanged: ((path: GridPath) => void) | null = null;
  const rootLevel = rootPath("journals");
  const source = syncGridDataSource({
    rootPath: rootLevel,
    level: (path) => {
      if (path === rootLevel) {
        return { fetch: () => ({ request: {}, answer: { nodes } }) };
      }
      const parentRowKey = trailingEdge(path)!.parentRowKey;
      return {
        fetch: () => ({
          request: {},
          answer: {
            nodes: [
              {
                rowKey: `${parentRowKey}-1`,
                levelName: "lines",
                columns: { name: `${parentRowKey} line` },
              },
            ],
          },
        }),
      };
    },
    canHaveChildRows,
    onRowsChanged: (notify) => {
      rowsChanged = notify;
      return () => {
        rowsChanged = null;
      };
    },
    refreshDelay: 0,
  });
  const resolveChild = vi.fn(source.resolveChild);
  const dataSource: GridDataSource = { ...source, resolveChild };
  return {
    dataSource,
    resolveChild,
    publish(next: readonly TreeNode[]) {
      nodes = next;
      rowsChanged?.(rootLevel);
    },
  };
}

const root = rootPath("journals");
// A journal whose `lineCount` column says whether its source has lines.
const journalWithLines = (key: string, lineCount: number): TreeNode => ({
  rowKey: key,
  levelName: "journals",
  columns: { name: key, lineCount },
});
const answersFromLineCount: GridDataSource["canHaveChildRows"] = (
  _path,
  node,
) => (node.columns.lineCount as number) > 0;
const linesOf = (key: string) => childPath(root, key, "lines");

describe("child-level expansion", () => {
  it("starts collapsed and registers nothing by default", () => {
    const rig = journalsRig([journal("J1"), journal("J2")]);
    const rt = createGridRuntime({
      schema: journalSchema(),
      dataSource: rig.dataSource,
    });
    expect(rt.root.childLevels!.isExpanded(makeRowId(root, "J1"))).toBe(false);
    expect(rig.resolveChild).not.toHaveBeenCalled();
  });

  it("with defaultExpanded, registers every row's child levels, including rows that load later", () => {
    const rig = journalsRig([journal("J1"), journal("J2")]);
    const rt = createGridRuntime({
      schema: journalSchema(true),
      dataSource: rig.dataSource,
    });
    expect(rt.root.childLevels!.isExpanded(makeRowId(root, "J1"))).toBe(true);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      root,
      linesOf("J1"),
      linesOf("J2"),
    ]);

    rig.publish([journal("J1"), journal("J2"), journal("J3")]);
    expect(rt.root.childLevels!.isExpanded(makeRowId(root, "J3"))).toBe(true);
    expect(rt.registeredLevels().map((level) => level.path)).toContain(
      linesOf("J3"),
    );
    expect(rig.resolveChild).toHaveBeenCalledTimes(3);
  });

  it("a collapsed row stays collapsed while the default expands the others", () => {
    const rig = journalsRig([journal("J1"), journal("J2")]);
    const rt = createGridRuntime({
      schema: journalSchema(true),
      dataSource: rig.dataSource,
    });
    rt.root.childLevels!.collapse(makeRowId(root, "J1"));
    rig.publish([journal("J1"), journal("J2")]);
    expect(rt.root.childLevels!.isExpanded(makeRowId(root, "J1"))).toBe(false);
    expect(rt.root.childLevels!.isExpanded(makeRowId(root, "J2"))).toBe(true);
  });

  it("expandAll expands loaded and later rows; collapseAll clears every toggle", () => {
    const rig = journalsRig([journal("J1"), journal("J2")]);
    const rt = createGridRuntime({
      schema: journalSchema(),
      dataSource: rig.dataSource,
    });
    rt.root.childLevels!.expand(makeRowId(root, "J1"));
    rt.root.childLevels!.collapse(makeRowId(root, "J1"));

    rt.root.childLevels!.expandAll();
    expect(rt.root.childLevels!.isExpanded(makeRowId(root, "J1"))).toBe(true);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      root,
      linesOf("J1"),
      linesOf("J2"),
    ]);
    rig.publish([journal("J1"), journal("J2"), journal("J3")]);
    expect(rt.root.childLevels!.isExpanded(makeRowId(root, "J3"))).toBe(true);

    const notified = vi.fn();
    rt.root.childLevels!.subscribe(notified);
    rt.root.childLevels!.collapseAll();
    expect(notified).toHaveBeenCalledTimes(1);
    for (const key of ["J1", "J2", "J3"]) {
      expect(rt.root.childLevels!.isExpanded(makeRowId(root, key))).toBe(false);
    }
    rig.publish([journal("J1"), journal("J4")]);
    expect(rt.root.childLevels!.isExpanded(makeRowId(root, "J4"))).toBe(false);
  });

  it("a row that leaves the page is collapsed and its child levels are released", () => {
    const rig = journalsRig([journal("J1"), journal("J2")]);
    const rt = createGridRuntime({
      schema: journalSchema(),
      dataSource: rig.dataSource,
    });
    rt.root.childLevels!.expand(makeRowId(root, "J1"));
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      root,
      linesOf("J1"),
    ]);

    rig.publish([journal("J3")]);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([root]);

    rig.publish([journal("J1"), journal("J3")]);
    expect(rt.root.childLevels!.isExpanded(makeRowId(root, "J1"))).toBe(false);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([root]);
  });

  it("expanding a row that is not loaded throws and registers nothing", () => {
    const rig = journalsRig([journal("J1")]);
    const rt = createGridRuntime({
      schema: journalSchema(),
      dataSource: rig.dataSource,
    });
    expect(() => rt.root.childLevels!.expand(makeRowId(root, "GHOST"))).toThrow(
      /not a loaded row/,
    );
    expect(rig.resolveChild).not.toHaveBeenCalled();
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([root]);
  });

  it("rows that leave the page change the expansion once", () => {
    const rig = journalsRig([journal("J1"), journal("J2")]);
    const rt = createGridRuntime({
      schema: journalSchema(),
      dataSource: rig.dataSource,
    });
    rt.root.childLevels!.expand(makeRowId(root, "J1"));
    rt.root.childLevels!.expand(makeRowId(root, "J2"));
    let notifications = 0;
    rt.root.childLevels!.subscribe(() => notifications++);

    rig.publish([journal("J3")]);
    expect(notifications).toBe(1);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([root]);
  });

  it("with defaultExpanded, a row that returns to the page fetches its child levels again", () => {
    const rig = journalsRig([journal("J1")]);
    const rt = createGridRuntime({
      schema: journalSchema(true),
      dataSource: rig.dataSource,
    });
    rig.publish([journal("J2")]);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      root,
      linesOf("J2"),
    ]);
    rig.publish([journal("J1")]);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      root,
      linesOf("J1"),
    ]);
    expect(rig.resolveChild).toHaveBeenCalledTimes(3);
  });

  it("moves a row cursor out of a child level whose parent row left the page", () => {
    const rig = journalsRig([journal("J1"), journal("J2")]);
    const rt = createGridRuntime({
      schema: journalSchema(true),
      dataSource: rig.dataSource,
      interaction: ROW_PRIMARY_MASTER_DETAIL,
    });
    const lines = rt.level(linesOf("J1"));
    expect(lines.focusRow("J1-1")).toBe(true);
    expect(rt.activeRow()?.level.path).toBe(linesOf("J1"));

    rig.publish([journal("J2")]);
    expect(rt.activeRow()?.level.path ?? null).not.toBe(linesOf("J1"));
  });

  it("releases a row's child levels when its source stops letting it expand, and registers them again when it does", () => {
    const rig = journalsRig(
      [journalWithLines("J1", 1), journalWithLines("J2", 1)],
      answersFromLineCount,
    );
    const rt = createGridRuntime({
      schema: journalSchema(true),
      dataSource: rig.dataSource,
      interaction: ROW_PRIMARY_MASTER_DETAIL,
    });
    const j1 = makeRowId(root, "J1");
    expect(rt.level(linesOf("J1")).focusRow("J1-1")).toBe(true);

    rig.publish([journalWithLines("J1", 0), journalWithLines("J2", 1)]);
    expect(rt.root.childLevels!.isExpanded(j1)).toBe(false);
    expect(rt.registeredLevels().map((level) => level.path)).toEqual([
      root,
      linesOf("J2"),
    ]);
    expect(rt.activeRow()?.level.path ?? null).not.toBe(linesOf("J1"));

    rig.publish([journalWithLines("J1", 2), journalWithLines("J2", 1)]);
    expect(rt.root.childLevels!.isExpanded(j1)).toBe(true);
    expect(rt.registeredLevels().map((level) => level.path)).toContain(
      linesOf("J1"),
    );
  });

  it("answers isExpanded the same through the cell action API and childLevels", () => {
    const schema = journalSchema(true);
    const journals = schema.levels.journals;
    const withActivation: GridSchema = {
      ...schema,
      levels: {
        ...schema.levels,
        journals: {
          ...journals,
          columns: [
            {
              ...nameColumn,
              activation: {
                startsOn: ["enter"],
                describe: ({ path, row, actions }) => ({
                  label: actions.rowExpansion.isExpanded({
                    path,
                    rowId: row.id,
                  })
                    ? "expanded"
                    : "collapsed",
                  availability: { kind: "enabled" },
                }),
                run: () => {},
              },
            },
          ],
        },
      },
    };
    const rig = journalsRig(
      [journalWithLines("J1", 0), journalWithLines("J2", 1)],
      answersFromLineCount,
    );
    const rt = createGridRuntime({
      schema: withActivation,
      dataSource: rig.dataSource,
    });
    // defaultExpanded expands J2, which has a line; J1 has none to show.
    for (const [key, expected] of [
      ["J1", "collapsed"],
      ["J2", "expanded"],
    ] as const) {
      const rowId = makeRowId(root, key);
      const label = rt.root.cellActivation({ rowId, colId: "name" })?.label;
      expect(label).toBe(expected);
      expect(rt.root.childLevels!.isExpanded(rowId)).toBe(
        expected === "expanded",
      );
    }
  });
});

// The grid's own remove holds a master row's expansion while it is out, so a
// refused remove brings the row back as it was. Once the remove is answered,
// the hold ends and the expansion goes with the row: a row of its key that
// comes later is a new row, collapsed.
describe("a master row the grid's own remove took", () => {
  function removableJournals(refuse: boolean) {
    let nodes: readonly TreeNode[] = [journal("J1"), journal("J2")];
    let rowsChanged: ((path: GridPath) => void) | null = null;
    const dataSource = syncGridDataSource({
      rootPath: root,
      level: (path) =>
        path === root
          ? {
              fetch: () => ({ request: {}, answer: { nodes } }),
              commit: (ops) =>
                ops.map((op) => {
                  if (refuse) return { status: "rejected", reason: "no" };
                  if (op.kind === "remove") {
                    nodes = nodes.filter((n) => n.rowKey !== op.rowKey);
                  }
                  return { status: "fulfilled", value: {} };
                }),
            }
          : { fetch: () => ({ request: {}, answer: { nodes: [] } }) },
      canHaveChildRows: () => true,
      onRowsChanged: (notify) => {
        rowsChanged = notify;
        return () => {
          rowsChanged = null;
        };
      },
      refreshDelay: 0,
    });
    const rt = createGridRuntime({ schema: journalSchema(), dataSource });
    // Another client adds a row of the key.
    const addAgain = (key: string) => {
      nodes = [...nodes, journal(key)];
      rowsChanged?.(root);
    };
    return { rt, addAgain };
  }
  const j1 = makeRowId(root, "J1");

  it("loses its expansion once the remove is answered", async () => {
    const { rt, addAgain } = removableJournals(false);
    rt.root.childLevels!.expand(j1);

    await rt.root.removeRow("J1");
    addAgain("J1");

    expect(rt.root.childLevels!.isExpanded(j1)).toBe(false);
    expect(rt.registeredLevels().map((level) => level.path)).not.toContain(
      linesOf("J1"),
    );
  });

  it("keeps it when the remove is refused, and comes back expanded", async () => {
    const { rt } = removableJournals(true);
    rt.root.childLevels!.expand(j1);

    await rt.root.removeRow("J1").catch(() => {});

    expect(rt.root.childLevels!.isExpanded(j1)).toBe(true);
    expect(rt.registeredLevels().map((level) => level.path)).toContain(
      linesOf("J1"),
    );
  });
});
