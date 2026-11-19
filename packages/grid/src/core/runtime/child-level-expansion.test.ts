import { describe, expect, it, vi } from "vitest";
import { createGridRuntime } from "./runtime";
import { inMemoryLevelSource } from "../data-sources/memory/in-memory-level-source";
import type {
  GridDataSource,
  LevelDataSource,
  LevelSourceState,
} from "../data-sources/types";
import { childPath, makeRowId, rootPath } from "../types/identity";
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

// A root source whose rows the test replaces, as a refetch or page change
// would, and child sources that each hold one line.
function journalsRig(initial: readonly TreeNode[]) {
  let nodes = initial;
  const subscribers = new Set<() => void>();
  const state = (): LevelSourceState => ({
    status: "ready",
    snapshot: { nodes },
  });
  let current = state();
  const root: LevelDataSource = {
    state: () => current,
    subscribe: (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    dispose: () => subscribers.clear(),
  };
  const resolveChild = vi.fn(
    (_parentPath: string, parentRowKey: string): LevelDataSource =>
      inMemoryLevelSource({
        columns: [nameColumn],
        initialNodes: [
          {
            rowKey: `${parentRowKey}-1`,
            levelName: "lines",
            columns: { name: `${parentRowKey} line` },
          },
        ],
        sortMode: "none",
        filterMode: "none",
        paginationMode: "none",
      }),
  );
  const dataSource: GridDataSource = {
    rootSource: () => root,
    resolveChild,
    dispose: () => {},
  };
  return {
    dataSource,
    resolveChild,
    publish(next: readonly TreeNode[]) {
      nodes = next;
      current = state();
      for (const fn of subscribers) fn();
    },
  };
}

const root = rootPath("journals");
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
});
