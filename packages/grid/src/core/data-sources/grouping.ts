// Grouping rows in the browser: the pure helper `inMemoryLevelSource` runs
// after its filter and sort. A source that groups elsewhere, such as on a
// server, publishes the same `SnapshotGrouping` instead.
//
// The helper decides everything the grid shows about a group: which rows it
// holds, its order among its siblings, its label, its count and its
// aggregates. The grid only lays the groups out (see `withGroups`).

import type { ColId } from "../types/identity";
import { isEmptyCellValue, type TreeNode } from "../types/level-row";
import type { ColumnSchema } from "../types/schema";
import type { SortDescriptor } from "../pipeline/types";
import {
  groupKeyOf,
  isGroupable,
  type SnapshotGroup,
  type SnapshotGrouping,
} from "../types/group";
import { cellToCsvString } from "../copy/csv-row";
import { avgBy, sumBy } from "./memory/aggregator";

/** The label of the group whose key is blank. */
export const BLANK_GROUP_LABEL = "(Blank)";

export type GroupedNodes = {
  /** The rows, each group's rows together, in group order. */
  readonly nodes: readonly TreeNode[];
  readonly grouping: SnapshotGrouping;
};

/**
 * Throws unless `groupBy` names distinct columns of the level that can be
 * grouped by (`isGroupable`).
 */
export function assertGroupBy(
  groupBy: readonly ColId[],
  columns: readonly ColumnSchema[],
  label: string,
): void {
  const seen = new Set<ColId>();
  for (const colId of groupBy) {
    const column = columns.find((candidate) => candidate.id === colId);
    if (!column) {
      throw new Error(
        `${label}: groupBy names column "${colId}", which is not a column of the level (columns: ${columns.map((c) => c.id).join(", ")})`,
      );
    }
    if (!isGroupable(column)) {
      throw new Error(
        `${label}: groupBy names column "${colId}", which is not groupable`,
      );
    }
    if (seen.has(colId)) {
      throw new Error(`${label}: groupBy names column "${colId}" twice`);
    }
    seen.add(colId);
  }
}

/**
 * Throws for a column whose `aggregate` cannot be computed: `"min"` and
 * `"max"` need the column's `compare`.
 */
export function assertGroupColumns(
  columns: readonly ColumnSchema[],
  label: string,
): void {
  for (const column of columns) {
    if (
      (column.aggregate === "min" || column.aggregate === "max") &&
      !column.compare
    ) {
      throw new Error(
        `${label}: column "${column.id}" has aggregate "${column.aggregate}" but no compare`,
      );
    }
  }
}

/**
 * Groups `nodes` by the columns of `groupBy`, outermost first. Rows keep their
 * input order inside each group, so a sort the source applied before still
 * orders the rows of every group. Groups are ordered by their column's key
 * order (`ColumnGroupBehavior.compare`), descending when `sort` holds the
 * column descending, with the blank group last; without a key order they
 * keep the order their first rows came in. Counts and aggregates cover a
 * group's data rows; a bracket node (`TreeNode.kind`) stays with its group
 * but is not one of its rows.
 */
export function groupSourceNodes(
  nodes: readonly TreeNode[],
  groupBy: readonly ColId[],
  columns: readonly ColumnSchema[],
  sort: readonly SortDescriptor[] | undefined,
): GroupedNodes {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const aggregated = columns.filter((column) => column.aggregate);
  const ordered: TreeNode[] = [];

  function groupLevel(
    rows: readonly TreeNode[],
    depth: number,
  ): SnapshotGroup[] {
    const colId = groupBy[depth];
    const column = byId.get(colId)!;
    // A Map keeps its keys in insertion order and compares them by
    // SameValueZero, which is the rule for rows sharing a group.
    const buckets = new Map<unknown, TreeNode[]>();
    for (const node of rows) {
      const key = groupKeyOf(column, node.columns[colId]);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(node);
      else buckets.set(key, [node]);
    }
    const keys = orderGroupKeys(Array.from(buckets.keys()), column, sort);
    return keys.map((key) => {
      const members = buckets.get(key)!;
      const dataRows = members.filter((node) => node.kind === undefined);
      const inner = depth + 1 < groupBy.length;
      const groups = inner ? groupLevel(members, depth + 1) : undefined;
      if (!inner) ordered.push(...members);
      return Object.freeze({
        key,
        label: key === null ? BLANK_GROUP_LABEL : groupLabel(column, key),
        count: dataRows.length,
        aggregates: Object.freeze(aggregatesOf(dataRows, aggregated)),
        ...(groups
          ? { groups: Object.freeze(groups) }
          : {
              rowKeys: Object.freeze(members.map((node) => node.rowKey)),
            }),
      });
    });
  }

  const by = Object.freeze([...groupBy]);
  if (groupBy.length === 0) {
    return { nodes, grouping: Object.freeze({ by, groups: Object.freeze([]) }) };
  }
  const groups = Object.freeze(groupLevel(nodes, 0));
  return {
    nodes: Object.freeze(ordered),
    grouping: Object.freeze({ by, groups }),
  };
}

function orderGroupKeys(
  keys: unknown[],
  column: ColumnSchema,
  sort: readonly SortDescriptor[] | undefined,
): unknown[] {
  // A key a column's `group.key` made may not be a value of the column, so
  // the column's `compare` orders keys only when there is no `group.key`.
  const compare =
    column.group?.compare ?? (column.group?.key ? undefined : column.compare);
  const descending = sort?.some(
    (descriptor) =>
      descriptor.colId === column.id && descriptor.direction === "desc",
  );
  const sign = descending ? -1 : 1;
  // `Array.prototype.sort` is stable, so keys that compare equal, and every
  // key of a column without a key order, keep their first-seen order.
  return keys.sort((a, b) => {
    const aBlank = a === null;
    const bBlank = b === null;
    if (aBlank || bBlank) return aBlank === bBlank ? 0 : aBlank ? 1 : -1;
    return compare ? sign * compare(a, b) : 0;
  });
}

function groupLabel(column: ColumnSchema, key: unknown): string {
  return column.group?.label ? column.group.label(key) : cellToCsvString(key);
}

function aggregatesOf(
  members: readonly TreeNode[],
  columns: readonly ColumnSchema[],
): Record<ColId, unknown> {
  const out: Record<ColId, unknown> = {};
  for (const column of columns) {
    out[column.id] = aggregateOf(members, column);
  }
  return out;
}

function aggregateOf(
  members: readonly TreeNode[],
  column: ColumnSchema,
): unknown {
  const aggregate = column.aggregate!;
  if (typeof aggregate === "function") {
    return aggregate(members.map((node) => node.columns[column.id]));
  }
  switch (aggregate) {
    case "sum":
      return sumBy(members, column.id);
    case "avg":
      return avgBy(members, column.id);
    case "count":
      return members.filter(
        (node) => !isEmptyCellValue(node.columns[column.id]),
      ).length;
    case "min":
    case "max": {
      // `assertGroupColumns` makes sure the column has `compare`.
      const sign = aggregate === "min" ? 1 : -1;
      const compare = column.compare!;
      let best: unknown = null;
      for (const node of members) {
        const value = node.columns[column.id];
        if (isEmptyCellValue(value)) continue;
        if (best === null || sign * compare(value, best) < 0) best = value;
      }
      return best;
    }
  }
}
