import { describe, expect, it } from "vitest";
import { cellsChangeFrom, patchNodes, RESET } from "./nodes-change";
import type { TreeNode } from "../types/level-row";

const nodes: readonly TreeNode[] = Object.freeze(
  ["a", "b", "c"].map((rowKey) =>
    Object.freeze({
      rowKey,
      levelName: "items",
      columns: Object.freeze({ qty: 1, note: rowKey }),
    }),
  ),
);

describe("patchNodes", () => {
  it("replaces the listed nodes and records a cells change from the list", () => {
    const { nodes: next, change } = patchNodes(
      nodes,
      [1],
      (i) => ({ ...nodes[i], columns: { ...nodes[i].columns, qty: 2 } }),
      ["qty"],
    );
    expect(next[0]).toBe(nodes[0]);
    expect(next[1].columns.qty).toBe(2);
    expect(change).toEqual({ kind: "cells", from: nodes, at: [1], colIds: ["qty"] });
    expect(cellsChangeFrom(change, nodes)).toBe(change);
    expect(cellsChangeFrom(change, next)).toBeUndefined();
    expect(cellsChangeFrom(RESET, nodes)).toBeUndefined();
  });

  it("refuses a replacement that changes the row key", () => {
    expect(() =>
      patchNodes(nodes, [1], (i) => ({ ...nodes[i], rowKey: "z" }), []),
    ).toThrow(/changed row key "b" to "z"/);
  });

  it("refuses a replacement that changes a column the change does not name", () => {
    expect(() =>
      patchNodes(
        nodes,
        [1],
        (i) => ({ ...nodes[i], columns: { ...nodes[i].columns, note: "x" } }),
        ["qty"],
      ),
    ).toThrow(/changed column "note"/);
  });
});
