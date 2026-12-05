// Structural snapshots: rows that no one can change after the grid reads
// them. A snapshot of a row is the row with its own record, its `columns`,
// `rollup`, `children` and `childFooterRows` records and its lists of child
// rows and footer rows frozen, all the way down. Cell values themselves are
// not copied.
//
// A row that is already a structural snapshot, such as one this package's
// sources published, is its own snapshot and is not copied; neither is a
// frozen list of such rows. Every other row is copied once per cache.

import type { FooterRow, TreeNode } from "../types/level-row";
import type { SnapshotGroup, SnapshotGrouping } from "../types/group";
import type { LevelSnapshot } from "./types";

export type StructuralSnapshotCache = {
  readonly treeNodes: WeakMap<TreeNode, TreeNode>;
  readonly footerRows: WeakMap<FooterRow, FooterRow>;
};

export function createStructuralSnapshotCache(): StructuralSnapshotCache {
  return {
    treeNodes: new WeakMap(),
    footerRows: new WeakMap(),
  };
}

export function snapshotFooterRow(
  row: FooterRow,
  cache: StructuralSnapshotCache,
): FooterRow {
  const existing = cache.footerRows.get(row);
  if (existing) return existing;
  const snapshot =
    Object.isFrozen(row) && Object.isFrozen(row.columns)
      ? row
      : Object.freeze({
          rowKey: row.rowKey,
          columns: Object.freeze({ ...row.columns }),
        });
  cache.footerRows.set(row, snapshot);
  cache.footerRows.set(snapshot, snapshot);
  return snapshot;
}

export function snapshotFooterRows(
  rows: readonly FooterRow[],
  cache: StructuralSnapshotCache,
): readonly FooterRow[] {
  const snapshots = rows.map((row) => snapshotFooterRow(row, cache));
  return sameList(rows, snapshots) ? rows : Object.freeze(snapshots);
}

export function snapshotTreeNode(
  node: TreeNode,
  cache: StructuralSnapshotCache,
): TreeNode {
  const existing = cache.treeNodes.get(node);
  if (existing) return existing;

  // Whether every part of `node` is already a snapshot.
  let isSnapshot =
    Object.isFrozen(node) &&
    Object.isFrozen(node.columns) &&
    (node.rollup === undefined || Object.isFrozen(node.rollup)) &&
    (node.children === undefined || Object.isFrozen(node.children)) &&
    (node.childFooterRows === undefined ||
      Object.isFrozen(node.childFooterRows));

  const children: Record<string, TreeNode | readonly TreeNode[]> = {};
  for (const [levelName, child] of Object.entries(node.children ?? {})) {
    const snapshot = Array.isArray(child)
      ? snapshotTreeNodes(child, cache)
      : snapshotTreeNode(child as TreeNode, cache);
    if (snapshot !== child) isSnapshot = false;
    children[levelName] = snapshot;
  }

  const childFooterRows: Record<string, readonly FooterRow[]> = {};
  for (const [levelName, rows] of Object.entries(node.childFooterRows ?? {})) {
    const snapshot = snapshotFooterRows(rows, cache);
    if (snapshot !== rows) isSnapshot = false;
    childFooterRows[levelName] = snapshot;
  }

  const snapshot = isSnapshot
    ? node
    : Object.freeze({
        rowKey: node.rowKey,
        levelName: node.levelName,
        columns: Object.freeze({ ...node.columns }),
        ...(node.rollup ? { rollup: Object.freeze({ ...node.rollup }) } : {}),
        ...(Object.keys(children).length > 0
          ? { children: Object.freeze(children) }
          : {}),
        ...(Object.keys(childFooterRows).length > 0
          ? { childFooterRows: Object.freeze(childFooterRows) }
          : {}),
        ...(node.kind ? { kind: node.kind } : {}),
      });
  cache.treeNodes.set(node, snapshot);
  cache.treeNodes.set(snapshot, snapshot);
  return snapshot;
}

export function snapshotTreeNodes(
  nodes: readonly TreeNode[],
  cache: StructuralSnapshotCache,
): readonly TreeNode[] {
  const snapshots = nodes.map((node) => snapshotTreeNode(node, cache));
  return sameList(nodes, snapshots) ? nodes : Object.freeze(snapshots);
}

/**
 * The snapshot of `nodes`, a list made from `from` by replacing the nodes at
 * `at` (each listed once), given `held`, the snapshot of `from`. The caller
 * has checked that every other position of `nodes` holds `from`'s node, so
 * only the listed nodes are read: in time proportional to them, unless the
 * list must be copied. Returns the snapshot and the positions whose node
 * differs from `held`'s; when there are none, the snapshot is `held`.
 *
 * As in `snapshotTreeNodes`, `nodes` is its own snapshot when it is frozen
 * and holds only snapshots: here, when `held` is `from` itself and each
 * listed node is its own snapshot.
 */
export function snapshotPatchedTreeNodes(
  held: readonly TreeNode[],
  from: readonly TreeNode[],
  nodes: readonly TreeNode[],
  at: readonly number[],
  cache: StructuralSnapshotCache,
): { readonly nodes: readonly TreeNode[]; readonly at: readonly number[] } {
  const snapshots = at.map((index) => snapshotTreeNode(nodes[index], cache));
  const changed = at.filter((index, i) => snapshots[i] !== held[index]);
  if (changed.length === 0) return { nodes: held, at: changed };
  if (
    held === from &&
    Object.isFrozen(nodes) &&
    at.every((index, i) => snapshots[i] === nodes[index])
  ) {
    return { nodes, at: changed };
  }
  // Spread, not `slice`: V8 copies a frozen array by slice slowly.
  const next = [...held];
  at.forEach((index, i) => {
    next[index] = snapshots[i];
  });
  return { nodes: Object.freeze(next), at: changed };
}

// Whether `list` is frozen and holds exactly `snapshots`, so it is its own
// snapshot.
function sameList<T>(list: readonly T[], snapshots: readonly T[]): boolean {
  if (!Object.isFrozen(list)) return false;
  for (let i = 0; i < list.length; i++) {
    if (list[i] !== snapshots[i]) return false;
  }
  return true;
}

export function snapshotLevelSnapshot(
  snapshot: LevelSnapshot,
  cache: StructuralSnapshotCache,
): LevelSnapshot {
  const nodes = snapshotTreeNodes(snapshot.nodes, cache);
  const footerRows = snapshot.footerRows
    ? snapshotFooterRows(snapshot.footerRows, cache)
    : undefined;
  const treeContextRowKeys =
    snapshot.treeContextRowKeys && !Object.isFrozen(snapshot.treeContextRowKeys)
      ? Object.freeze([...snapshot.treeContextRowKeys])
      : snapshot.treeContextRowKeys;
  // The source builds a new map whenever an entry changes, so the map is
  // passed on as it is.
  const cellWrites = snapshot.cellWrites;
  const grouping = snapshot.grouping
    ? snapshotGrouping(snapshot.grouping)
    : undefined;
  if (
    Object.isFrozen(snapshot) &&
    nodes === snapshot.nodes &&
    footerRows === snapshot.footerRows &&
    treeContextRowKeys === snapshot.treeContextRowKeys &&
    grouping === snapshot.grouping
  ) {
    return snapshot;
  }
  return Object.freeze({
    ...snapshot,
    nodes,
    ...(footerRows ? { footerRows } : {}),
    ...(treeContextRowKeys ? { treeContextRowKeys } : {}),
    ...(grouping ? { grouping } : {}),
    ...(cellWrites ? { cellWrites } : {}),
  });
}

// A grouping a source has already frozen, as the in-memory source does, is
// kept as it is; others are copied and frozen.
function snapshotGrouping(grouping: SnapshotGrouping): SnapshotGrouping {
  if (
    Object.isFrozen(grouping) &&
    Object.isFrozen(grouping.by) &&
    Object.isFrozen(grouping.groups) &&
    grouping.groups.every(groupIsFrozen)
  ) {
    return grouping;
  }
  return Object.freeze({
    by: Object.freeze([...grouping.by]),
    groups: snapshotGroups(grouping.groups),
  });
}

function snapshotGroups(
  groups: readonly SnapshotGroup[],
): readonly SnapshotGroup[] {
  if (Object.isFrozen(groups) && groups.every(groupIsFrozen)) return groups;
  return Object.freeze(groups.map(snapshotGroup));
}

function groupIsFrozen(group: SnapshotGroup): boolean {
  return (
    Object.isFrozen(group) &&
    Object.isFrozen(group.aggregates) &&
    (group.rowKeys === undefined || Object.isFrozen(group.rowKeys)) &&
    (group.groups === undefined ||
      (Object.isFrozen(group.groups) && group.groups.every(groupIsFrozen)))
  );
}

function snapshotGroup(group: SnapshotGroup): SnapshotGroup {
  return Object.freeze({
    key: group.key,
    label: group.label,
    count: group.count,
    aggregates: Object.freeze({ ...group.aggregates }),
    ...(group.groups
      ? { groups: Object.freeze(group.groups.map(snapshotGroup)) }
      : {}),
    ...(group.rowKeys ? { rowKeys: Object.freeze([...group.rowKeys]) } : {}),
  });
}
