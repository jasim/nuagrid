// Building and following changes of a level's nodes: how one list of a
// level's nodes became the next.
//
// A cell write changes a few nodes and nothing else, yet each layer between a
// source and the displayed rows (source shaping, the source registry,
// displayed-row derivation) would otherwise rebuild, revalidate and re-key the
// whole level. Each layer instead turns the change it receives into the change
// of its own output, and patches that output in time proportional to the
// replaced nodes. A receiver follows "cells" only from the list it holds
// (`from`, see `cellsChangeFrom`); from any other list it rebuilds, as it does
// for "reset".

import type { ColId } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { CellsChange } from "./types";

/**
 * A change of a level's nodes as the runtime hands it on: a "cells" change
 * (the public `CellsChange`, whose doc states what it promises) or "reset",
 * anything else, after which the receiver rebuilds.
 */
export type NodesChange = CellsChange | { readonly kind: "reset" };

export const RESET: NodesChange = Object.freeze({ kind: "reset" });

/**
 * `change` when it is a "cells" change made from `held`, the list the
 * receiver holds; otherwise undefined, and the receiver rebuilds.
 */
export function cellsChangeFrom(
  change: NodesChange,
  held: readonly TreeNode[] | null,
): CellsChange | undefined {
  return change.kind === "cells" && change.from === held ? change : undefined;
}

/**
 * `from` with `replace(index)` at each position in `at`, frozen, and the
 * "cells" change that made it. Positions whose replacement is the node
 * already there are left out of the change; when every one is, `nodes` is
 * `from` itself. A replacement that breaks `assertCellsReplacement` throws,
 * since every receiver of the change would misread it.
 */
export function patchNodes(
  from: readonly TreeNode[],
  at: readonly number[],
  replace: (index: number) => TreeNode,
  colIds: readonly ColId[],
): { readonly nodes: readonly TreeNode[]; readonly change: CellsChange } {
  let next: TreeNode[] | null = null;
  const changed: number[] = [];
  for (const index of at) {
    const node = replace(index);
    const prior = from[index];
    if (node === prior) continue;
    assertCellsReplacement(prior, node, colIds);
    // Spread, not `slice`: V8 copies a frozen array by slice slowly.
    next ??= [...from];
    next[index] = node;
    changed.push(index);
  }
  return {
    nodes: next === null ? from : Object.freeze(next),
    change: Object.freeze({ kind: "cells", from, at: changed, colIds }),
  };
}

/**
 * Throws unless `node`, replacing `prior` in a "cells" change, keeps its row
 * key and the value of every column not in `colIds`.
 */
export function assertCellsReplacement(
  prior: TreeNode,
  node: TreeNode,
  colIds: readonly ColId[],
): void {
  if (node.rowKey !== prior.rowKey) {
    throw new Error(
      `a replacement changed row key "${prior.rowKey}" to "${node.rowKey}"`,
    );
  }
  if (node.columns === prior.columns) return;
  const keys = new Set([
    ...Object.keys(prior.columns),
    ...Object.keys(node.columns),
  ]);
  for (const key of keys) {
    if (colIds.includes(key)) continue;
    if (!Object.is(prior.columns[key], node.columns[key])) {
      throw new Error(
        `a replacement of row "${prior.rowKey}" changed column "${key}", which the change does not name`,
      );
    }
  }
}
