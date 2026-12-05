import type { RowKey } from "./types/identity";
import type { TreeNode } from "./types/level-row";

export function rowKeyOfTreeNode(node: TreeNode, context: string): RowKey {
  const rowKey = (node as { readonly rowKey?: unknown }).rowKey;
  if (typeof rowKey !== "string") {
    throw new Error(`${context}: TreeNode.rowKey is required`);
  }
  if (rowKey.length === 0) {
    throw new Error(`${context}: TreeNode.rowKey must be non-empty`);
  }
  return rowKey;
}

// The rows of a level by key, each with the value `valueOf` gives it from
// its key and position, in one pass. Throws on a missing, empty or
// duplicate key: each row of a level has its own key. Every index of rows by
// key is built here, so that is checked wherever rows are indexed.
export function indexRowKeys<T>(
  nodes: readonly TreeNode[],
  context: string,
  valueOf: (rowKey: RowKey, index: number) => T,
): Map<RowKey, T> {
  const index = new Map<RowKey, T>();
  for (let i = 0; i < nodes.length; i++) {
    const rowKey = rowKeyOfTreeNode(nodes[i], context);
    if (index.has(rowKey)) throw duplicateRowKeyError(context, rowKey);
    index.set(rowKey, valueOf(rowKey, i));
  }
  return index;
}

// The position of each row by its key (`indexRowKeys`).
export function rowPositions(
  nodes: readonly TreeNode[],
  context: string,
): Map<RowKey, number> {
  return indexRowKeys(nodes, context, (_, i) => i);
}

export function assertUniqueTreeNodeRowKeys(
  nodes: readonly TreeNode[],
  context: string,
): void {
  rowPositions(nodes, context);
}

/** The error for a row key a level's rows already hold. */
export function duplicateRowKeyError(context: string, rowKey: RowKey): Error {
  return new Error(`${context}: duplicate TreeNode.rowKey "${rowKey}"`);
}

export function assertTreeNodeCanBeInserted(
  nodes: readonly TreeNode[],
  node: TreeNode,
  context: string,
): void {
  const rowKey = rowKeyOfTreeNode(node, context);
  for (const existing of nodes) {
    if (rowKeyOfTreeNode(existing, context) === rowKey) {
      throw duplicateRowKeyError(context, rowKey);
    }
  }
}
