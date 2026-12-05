import type { LevelOptions, TreeNode } from "../../types/level-row";
import type { ProtoRow } from "../types";

// Foundation step: TreeNode[] → ProtoRow[], each node becoming the rows of
// `rowsOfNode`. Subsequent stages decorate this list.
export function buildDataRows(
  nodes: readonly TreeNode[],
  options: LevelOptions,
): ProtoRow[] {
  void options;
  const out: ProtoRow[] = [];
  for (const node of nodes) out.push(...rowsOfNode(node));
  return out;
}

// The rows one source node becomes: its data or bracket row, and after a data
// row that carries `rollup` values, a rollup row. The rollup row's identity is
// derived from the node's rowKey; displayed row kind is encoded separately in
// the final RowId.
export function rowsOfNode(node: TreeNode): ProtoRow[] {
  const key = node.rowKey;
  if (
    node.kind === "opening" ||
    node.kind === "closing" ||
    node.kind === "subtotal"
  ) {
    return [
      { kind: node.kind, rowKey: key, columns: node.columns, source: node },
    ];
  }
  const data: ProtoRow = {
    kind: "data",
    rowKey: key,
    columns: node.columns,
    source: node,
  };
  if (!node.rollup) return [data];
  return [
    data,
    { kind: "rollup", rowKey: key, columns: node.rollup, source: node },
  ];
}
