import { describe, expect, it } from "vitest";
import {
  createStructuralSnapshotCache,
  snapshotPatchedTreeNodes,
  snapshotTreeNode,
  snapshotTreeNodes,
} from "./immutable-snapshot";
import type { TreeNode } from "../types/level-row";

const frozenNode = (rowKey: string, extra: Partial<TreeNode> = {}): TreeNode =>
  Object.freeze({
    rowKey,
    levelName: "items",
    columns: Object.freeze({ qty: 1 }),
    ...extra,
  });

describe("structural snapshots", () => {
  it("takes a row that is already a snapshot as it is, children included", () => {
    const child = frozenNode("p0");
    const node = frozenNode("a", {
      children: Object.freeze({ parts: Object.freeze([child]) }),
      childFooterRows: Object.freeze({
        parts: Object.freeze([
          Object.freeze({ rowKey: "sum", columns: Object.freeze({ qty: 1 }) }),
        ]),
      }),
    });
    expect(snapshotTreeNode(node, createStructuralSnapshotCache())).toBe(node);
  });

  it("copies a row with any part not frozen", () => {
    const cache = createStructuralSnapshotCache();
    const open = { rowKey: "a", levelName: "items", columns: { qty: 1 } };
    const openColumns = Object.freeze({ ...open });
    const openChildren = frozenNode("b", {
      children: Object.freeze({ parts: [frozenNode("p0")] }),
    });
    for (const node of [open, openColumns, openChildren]) {
      const snapshot = snapshotTreeNode(node, cache);
      expect(snapshot).not.toBe(node);
      expect(Object.isFrozen(snapshot.columns)).toBe(true);
      expect(snapshot).toEqual(node);
    }
  });

  it("takes a frozen list of snapshots as it is, and copies any other", () => {
    const cache = createStructuralSnapshotCache();
    const nodes = Object.freeze([frozenNode("a"), frozenNode("b")]);
    expect(snapshotTreeNodes(nodes, cache)).toBe(nodes);
    const open = [...nodes];
    const copied = snapshotTreeNodes(open, cache);
    expect(copied).not.toBe(open);
    expect(Object.isFrozen(copied)).toBe(true);
    expect(copied[0]).toBe(nodes[0]);
  });

  it("takes a patched frozen list as it is when it held the source's own list", () => {
    const cache = createStructuralSnapshotCache();
    const from = Object.freeze([frozenNode("a"), frozenNode("b")]);
    const held = snapshotTreeNodes(from, cache);
    const nodes = Object.freeze([from[0], frozenNode("b")]);
    const patched = snapshotPatchedTreeNodes(held, from, nodes, [1], cache);
    expect(patched.nodes).toBe(nodes);
    expect(patched.at).toEqual([1]);
  });

  it("copies the held list with snapshots of the replaced nodes otherwise", () => {
    const cache = createStructuralSnapshotCache();
    const from = [frozenNode("a"), frozenNode("b")];
    const held = snapshotTreeNodes(from, cache);
    expect(held).not.toBe(from);
    const open = { rowKey: "b", levelName: "items", columns: { qty: 2 } };
    const patched = snapshotPatchedTreeNodes(
      held,
      from,
      [from[0], open],
      [0, 1],
      cache,
    );
    expect(patched.at).toEqual([1]);
    expect(patched.nodes[0]).toBe(held[0]);
    expect(patched.nodes[1]).not.toBe(open);
    expect(patched.nodes[1]).toEqual(open);
    expect(Object.isFrozen(patched.nodes)).toBe(true);
  });

  it("keeps the held list when no listed node changed", () => {
    const cache = createStructuralSnapshotCache();
    const from = Object.freeze([frozenNode("a")]);
    const held = snapshotTreeNodes(from, cache);
    const patched = snapshotPatchedTreeNodes(held, from, from, [0], cache);
    expect(patched.nodes).toBe(held);
    expect(patched.at).toEqual([]);
  });
});
