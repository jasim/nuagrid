import { describe, expect, it } from "vitest";
import { shouldRenderEmpty } from "./EmptyLevel";
import type { LevelSnapshot, LevelSourceState } from "../data-sources/types";
import type { TreeNode } from "../types/level-row";

const ready: LevelSnapshot = {
  nodes: [],
  epoch: 1,
};

const readyState = (snapshot: LevelSnapshot = ready): LevelSourceState => ({
  status: "ready",
  snapshot,
});

const oneNode: TreeNode = {
  rowKey: "a",
  levelName: "rows",
  columns: { id: "a" },
};

describe("shouldRenderEmpty", () => {
  it("renders when ready and no row is displayed", () => {
    expect(shouldRenderEmpty(readyState(), 0)).toBe(true);
  });

  it("does NOT render while initial loading — the status band owns that slot", () => {
    expect(
      shouldRenderEmpty(
        {
          status: "initialLoading",
          snapshot: ready,
        },
        0,
      ),
    ).toBe(false);
  });

  it("does NOT render on initial error", () => {
    expect(
      shouldRenderEmpty(
        {
          status: "initialError",
          snapshot: ready,
          error: new Error("failed"),
        },
        0,
      ),
    ).toBe(false);
  });

  it("keeps rendering while a loaded empty level refreshes or fails to refresh", () => {
    expect(
      shouldRenderEmpty(
        { status: "refreshing", snapshot: ready },
        0,
      ),
    ).toBe(true);
    expect(
      shouldRenderEmpty(
        {
          status: "refreshError",
          snapshot: ready,
          error: new Error("failed"),
        },
        0,
      ),
    ).toBe(true);
  });

  it("does NOT render when the level displays a row", () => {
    expect(
      shouldRenderEmpty(readyState({ ...ready, nodes: [oneNode] }), 1),
    ).toBe(false);
  });

  it("counts displayed rows only: drafts or nodes the level does not display do not hide it", () => {
    expect(
      shouldRenderEmpty(readyState({ ...ready, nodes: [oneNode] }), 0),
    ).toBe(true);
  });
});
