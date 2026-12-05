import { describe, expect, it } from "vitest";
import {
  assertGroupBy,
  assertGroupColumns,
  groupSourceNodes,
} from "./grouping";
import type { TreeNode } from "../types/level-row";
import type { ColumnSchema } from "../types/schema";
import type { SnapshotGroup } from "../types/group";

const node = (rowKey: string, columns: Record<string, unknown>): TreeNode => ({
  rowKey,
  levelName: "items",
  columns,
});

const column = (
  id: string,
  extra: Partial<ColumnSchema> = {},
): ColumnSchema => ({
  id,
  name: id,
  renderCell: () => null,
  compare: (a, b) => String(a).localeCompare(String(b)),
  ...extra,
});

const nodes = [
  node("1", { kind: "b", size: 3, day: "2024-03-05T10:00" }),
  node("2", { kind: "a", size: 1, day: "2024-03-05T12:00" }),
  node("3", { kind: null, size: 7, day: "2024-03-06T09:00" }),
  node("4", { kind: "b", size: 2, day: null }),
  node("5", { kind: "", size: "x", day: "2024-03-05T08:00" }),
];

function summary(groups: readonly SnapshotGroup[]): unknown[] {
  return groups.map((g) => ({
    key: g.key,
    label: g.label,
    count: g.count,
    ...(g.rowKeys ? { rowKeys: g.rowKeys } : {}),
    ...(g.groups ? { groups: summary(g.groups) } : {}),
  }));
}

describe("groupSourceNodes", () => {
  it("groups by a column's value, ordered by compare, with one blank group last", () => {
    const result = groupSourceNodes(nodes, ["kind"], [column("kind")], undefined);
    expect(summary(result.grouping.groups)).toEqual([
      { key: "a", label: "a", count: 1, rowKeys: ["2"] },
      { key: "b", label: "b", count: 2, rowKeys: ["1", "4"] },
      { key: null, label: "(Blank)", count: 2, rowKeys: ["3", "5"] },
    ]);
    expect(result.nodes.map((n) => n.rowKey)).toEqual(["2", "1", "4", "3", "5"]);
  });

  it("orders groups descending when the sort holds the column descending", () => {
    const result = groupSourceNodes(nodes, ["kind"], [column("kind")], [
      { colId: "kind", direction: "desc" },
    ]);
    expect(result.grouping.groups.map((g) => g.key)).toEqual(["b", "a", null]);
  });

  it("keeps the first-seen order of groups for a column without compare", () => {
    const result = groupSourceNodes(
      nodes,
      ["kind"],
      [column("kind", { compare: undefined })],
      undefined,
    );
    expect(result.grouping.groups.map((g) => g.key)).toEqual(["b", "a", null]);
  });

  it("maps values to keys and labels keys with the column's group behaviour", () => {
    const day = column("day", {
      group: {
        key: (value) => (typeof value === "string" ? value.slice(0, 10) : value),
        label: (key) => `Day ${String(key)}`,
      },
    });
    const result = groupSourceNodes(nodes, ["day"], [day], undefined);
    expect(summary(result.grouping.groups)).toEqual([
      { key: "2024-03-05", label: "Day 2024-03-05", count: 3, rowKeys: ["1", "2", "5"] },
      { key: "2024-03-06", label: "Day 2024-03-06", count: 1, rowKeys: ["3"] },
      { key: null, label: "(Blank)", count: 1, rowKeys: ["4"] },
    ]);
  });

  it("nests groups for a second column and keeps rows in input order", () => {
    const result = groupSourceNodes(
      nodes,
      ["kind", "size"],
      [column("kind"), column("size")],
      undefined,
    );
    expect(summary(result.grouping.groups)[1]).toEqual({
      key: "b",
      label: "b",
      count: 2,
      groups: [
        { key: 2, label: "2", count: 1, rowKeys: ["4"] },
        { key: 3, label: "3", count: 1, rowKeys: ["1"] },
      ],
    });
  });

  it("computes each built-in aggregate over the group's rows, skipping blanks", () => {
    const aggregate = (kind: ColumnSchema["aggregate"]) =>
      groupSourceNodes(
        nodes,
        ["kind"],
        [
          column("kind"),
          column("size", {
            aggregate: kind,
            compare: (a, b) => Number(a) - Number(b),
          }),
        ],
        undefined,
      ).grouping.groups.map((g) => g.aggregates.size);
    expect(aggregate("sum")).toEqual([1, 5, 7]);
    expect(aggregate("avg")).toEqual([1, 2.5, 7]);
    expect(aggregate("min")).toEqual([1, 2, 7]);
    expect(aggregate("max")).toEqual([1, 3, 7]);
    expect(aggregate("count")).toEqual([1, 2, 2]);
    expect(
      aggregate((values) => values.length),
    ).toEqual([1, 2, 2]);
  });

  it("orders keys a group.key made by group.compare, never by the column's compare", () => {
    const bucket = (value: unknown) => (Number(value) < 3 ? "small" : "large");
    const columns = (group: ColumnSchema["group"]) => [
      column("size", { compare: () => 0, group }),
    ];
    const byFirstSeen = groupSourceNodes(
      nodes,
      ["size"],
      columns({ key: bucket }),
      undefined,
    );
    expect(byFirstSeen.grouping.groups.map((g) => g.key)).toEqual([
      "large",
      "small",
    ]);
    const byKeyOrder = groupSourceNodes(
      nodes,
      ["size"],
      columns({
        key: bucket,
        compare: (a, b) => (a === b ? 0 : a === "small" ? -1 : 1),
      }),
      undefined,
    );
    expect(byKeyOrder.grouping.groups.map((g) => g.key)).toEqual([
      "small",
      "large",
    ]);
  });

  it("throws for a group key that is not a primitive", () => {
    const at = column("at", { group: { key: () => new Date(0) } });
    expect(() =>
      groupSourceNodes(nodes, ["at"], [at], undefined),
    ).toThrow(/group key must be a string, number, boolean or bigint, not a Date/);
  });

  it("counts and aggregates a group's data rows, not its bracket rows", () => {
    const withBracket: TreeNode[] = [
      node("1", { kind: "a", size: 2 }),
      { ...node("s", { kind: "a", size: 2 }), kind: "subtotal" },
    ];
    const result = groupSourceNodes(
      withBracket,
      ["kind"],
      [column("kind"), column("size", { aggregate: "sum" })],
      undefined,
    );
    expect(result.grouping.groups[0]).toMatchObject({
      count: 1,
      aggregates: { size: 2 },
      rowKeys: ["1", "s"],
    });
  });

  it("publishes the grouped columns with the groups", () => {
    const result = groupSourceNodes(
      nodes,
      ["kind", "size"],
      [column("kind"), column("size")],
      undefined,
    );
    expect(result.grouping.by).toEqual(["kind", "size"]);
  });

  it("returns the rows as they are when grouped by nothing", () => {
    const result = groupSourceNodes(nodes, [], [column("kind")], undefined);
    expect(result).toEqual({ nodes, grouping: { by: [], groups: [] } });
  });
});

describe("assertGroupBy", () => {
  it("rejects unknown, ungroupable and repeated columns", () => {
    const columns = [column("kind"), column("size", { groupable: false })];
    expect(() => assertGroupBy(["nope"], columns, "test")).toThrow(
      /not a column of the level/,
    );
    expect(() => assertGroupBy(["size"], columns, "test")).toThrow(
      /not groupable/,
    );
    expect(() => assertGroupBy(["kind", "kind"], columns, "test")).toThrow(
      /twice/,
    );
    expect(() => assertGroupBy(["kind"], columns, "test")).not.toThrow();
  });
});

describe("assertGroupColumns", () => {
  it("rejects a min or max aggregate on a column without compare", () => {
    expect(() =>
      assertGroupColumns(
        [column("size", { aggregate: "max", compare: undefined })],
        "test",
      ),
    ).toThrow(/column "size" has aggregate "max" but no compare/);
    expect(() =>
      assertGroupColumns(
        [column("size", { aggregate: "sum", compare: undefined })],
        "test",
      ),
    ).not.toThrow();
  });
});
