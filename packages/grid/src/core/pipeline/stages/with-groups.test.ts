import { describe, expect, it } from "vitest";
import { withGroups } from "./with-groups";
import { makeLevelRowId, rootPath } from "../../types/identity";
import { groupRowKey, type SnapshotGroup } from "../../types/group";
import { initialExpansion, withRowExpanded } from "../../types/expansion";
import type { PhantomRow, TreeNode } from "../../types/level-row";
import type { ColumnSchema } from "../../types/schema";
import type { ProtoRow } from "../types";

const path = rootPath("items");
const groupId = (...keys: unknown[]) =>
  makeLevelRowId(path, "group", groupRowKey(keys));

const node = (rowKey: string, kind: string, size: number): TreeNode => ({
  rowKey,
  levelName: "items",
  columns: { kind, size },
});

const columns: ColumnSchema[] = [
  { id: "kind", name: "Kind", renderCell: () => null },
  { id: "size", name: "Size", renderCell: () => null },
];

const group = (
  key: unknown,
  rowKeys: string[],
  extra: Partial<SnapshotGroup> = {},
): SnapshotGroup => ({
  key,
  label: String(key),
  count: rowKeys.length,
  aggregates: {},
  rowKeys,
  ...extra,
});

const nodes = [node("1", "a", 1), node("2", "a", 2), node("3", "b", 3)];
const groups = [group("a", ["1", "2"]), group("b", ["3"])];

function shown(rows: readonly ProtoRow[]): string[] {
  return rows.map((row) => {
    const depth = row.kind === "group" || row.kind === "data" || row.kind === "phantom"
      ? (row.tree?.depth ?? 0)
      : 0;
    const label = row.kind === "group" ? `[${row.group.label}]` : `${row.kind}:${row.rowKey}`;
    return `${"  ".repeat(depth)}${label}`;
  });
}

const draft = (rowKey: string, columns: Record<string, unknown>): PhantomRow => ({
  rowKey,
  columns,
  state: { kind: "editing" },
});

function run(
  overrides: Partial<Parameters<typeof withGroups>[0]> = {},
): ReturnType<typeof withGroups> {
  return withGroups({
    path,
    nodes,
    grouping: { by: ["kind"], groups },
    columns,
    phantoms: [],
    options: { allowPhantoms: true },
    expansion: initialExpansion(true),
    ...overrides,
  });
}

describe("withGroups", () => {
  it("lays each group row out above its rows, with tree facts", () => {
    const result = run();
    expect(shown(result.rows)).toEqual([
      "[a]",
      "  data:1",
      "  data:2",
      "[b]",
      "  data:3",
    ]);
    const first = result.rows[0];
    expect(first.kind === "group" && first.tree).toEqual({
      depth: 0,
      parentId: null,
      childCount: 2,
      expanded: true,
      positionInSet: 1,
      setSize: 2,
      context: false,
    });
    expect(result.structure.parentById.get(makeLevelRowId(path, "data", "1"))).toBe(
      groupId("a"),
    );
  });

  it("names a group by its key chain, so the same group keeps its id", () => {
    const nested = [
      group("a", [], {
        groups: [group(1, ["1"]), group(2, ["2"])],
        rowKeys: undefined,
      }),
    ];
    const result = run({
      grouping: { by: ["kind", "size"], groups: nested },
      nodes: nodes.slice(0, 2),
    });
    expect(result.structure.order).toEqual([
      groupId("a"),
      groupId("a", 1),
      makeLevelRowId(path, "data", "1"),
      groupId("a", 2),
      makeLevelRowId(path, "data", "2"),
    ]);
    // The number 1 and the string "1" name different groups.
    expect(groupId("a", 1)).not.toBe(groupId("a", "1"));
    // Each group row names the column of its depth.
    const inner = result.rows.find(
      (row) => row.kind === "group" && row.group.key === 1,
    );
    expect(inner?.kind === "group" && inner.group.colId).toBe("size");
  });

  it("throws when groups nest deeper than the grouped columns", () => {
    const nested = [
      group("a", [], { groups: [group(1, ["1"])], rowKeys: undefined }),
    ];
    expect(() =>
      run({ grouping: { by: ["kind"], groups: nested } }),
    ).toThrow(/nest deeper than the 1 grouped column/);
  });

  it("omits the rows of a collapsed group but keeps them in the structure", () => {
    const expansion = withRowExpanded(initialExpansion(true), groupId("a"), false);
    const result = run({ expansion });
    expect(shown(result.rows)).toEqual(["[a]", "[b]", "  data:3"]);
    expect(result.structure.order).toHaveLength(5);
  });

  it("places a draft in the group its values name, after the group's rows", () => {
    const result = run({
      phantoms: [
        draft("d1", { kind: "a" }),
        draft("d2", {}),
        draft("d3", { kind: "zzz" }),
      ],
    });
    expect(shown(result.rows)).toEqual([
      "[a]",
      "  data:1",
      "  data:2",
      "  phantom:d1",
      "[b]",
      "  data:3",
    ]);
    expect(shown(result.trailingDrafts)).toEqual(["phantom:d2", "phantom:d3"]);
  });

  it("shows rows that no group lists at top level after the groups", () => {
    const result = run({ grouping: { by: ["kind"], groups: [group("a", ["1"])] } });
    expect(shown(result.rows)).toEqual([
      "[a]",
      "  data:1",
      "data:2",
      "data:3",
    ]);
  });
});
