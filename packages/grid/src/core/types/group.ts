// Shared vocabulary for row grouping.
//
// A source that can group (`LevelQueryCapabilities.group`) publishes its
// groups with each snapshot (`LevelSnapshot.grouping`): the grouped columns,
// and the groups' keys, labels, counts and aggregates. The grid lays them out
// as group rows above the rows they contain, and owns their expansion. These
// types and helpers are in the types layer so that sources, displayed-row
// derivation and the runtime can all import them.

import type { ColId, RowKey } from "./identity";
import { isEmptyCellValue } from "./level-row";
import type { ColumnSchema } from "./schema";

/**
 * The groups of a grouped snapshot (`LevelSnapshot.grouping`): the columns
 * the level is grouped by, outermost first, and the top groups in display
 * order. A group at depth `d` groups by `by[d]`.
 */
export type SnapshotGrouping = {
  readonly by: readonly ColId[];
  readonly groups: readonly SnapshotGroup[];
};

/**
 * One group of a grouped snapshot. A group holds either inner groups, when
 * the level is grouped by a further column, or the keys of its rows.
 */
export type SnapshotGroup = {
  /**
   * The value the group's rows share in the grouped column, after the
   * column's `group.key` (`groupKeyOf`). `null` for the blank group, which
   * holds rows whose value is `null`, `undefined` or `""`.
   */
  readonly key: unknown;
  /** The text the group row shows after the column's name. */
  readonly label: string;
  /** How many data rows the group holds. */
  readonly count: number;
  /** The group's aggregate values, by column, for columns with `aggregate`. */
  readonly aggregates: Readonly<Record<ColId, unknown>>;
  /** Inner groups, in display order, when the level groups by a further column. */
  readonly groups?: readonly SnapshotGroup[];
  /** The group's rows in display order, when it holds no inner groups. */
  readonly rowKeys?: readonly RowKey[];
};

/** What a group row says about its group: the grouped column, and the group's key, label and count. */
export type GroupRowFacts = Pick<SnapshotGroup, "key" | "label" | "count"> & {
  readonly colId: ColId;
};

/**
 * The key a value groups under in `column`: the column's `group.key` of the
 * value, or the value itself. Blank keys (`null`, `undefined`, `""`) all
 * read as `null`, so they share one group. Rows share a group when their
 * keys are equal by SameValueZero, which agrees with naming the same group
 * (`groupRowKey`) only for primitive keys, so any other key throws.
 */
export function groupKeyOf(column: ColumnSchema, value: unknown): unknown {
  const key = column.group?.key ? column.group.key(value) : value;
  if (isEmptyCellValue(key)) return null;
  switch (typeof key) {
    case "string":
    case "number":
    case "boolean":
    case "bigint":
      return key;
    default:
      throw new Error(
        `Column "${column.id}": a group key must be a string, number, boolean or bigint, not ${describeKey(key)}; give the column a \`group.key\` that returns one.`,
      );
  }
}

function describeKey(key: unknown): string {
  if (typeof key !== "object" || key === null) return `a ${typeof key}`;
  const name = (key as { constructor?: { name?: string } }).constructor?.name;
  return name ? `a ${name}` : "an object";
}

/**
 * Whether a level that can group may be grouped by `column`: unless its
 * `groupable` is `false`. `query.group.set` rejects any other column, and a
 * header menu offers "Group by" only for these.
 */
export function isGroupable(column: ColumnSchema): boolean {
  return column.groupable !== false;
}

/**
 * The row key of the group named by `keys`, the chain of group keys from the
 * top group down. Two different chains never share a row key: each key is
 * written with its type, so the string `"1"` and the number `1` differ. Keys
 * are primitives (`groupKeyOf`), so equal keys write the same text.
 */
export function groupRowKey(keys: readonly unknown[]): RowKey {
  return JSON.stringify(keys.map(encodeGroupKey));
}

function encodeGroupKey(key: unknown): unknown {
  if (key === null || typeof key === "string") return key;
  return [typeof key, String(key)];
}

export function groupRowFactsEqual(
  a: GroupRowFacts | undefined,
  b: GroupRowFacts | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.colId === b.colId &&
    Object.is(a.key, b.key) &&
    a.label === b.label &&
    a.count === b.count
  );
}
