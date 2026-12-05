// Repros written for the build of the sync design (core/sync/DESIGN.md).
// Each failed on a4b79cdc.
//
// The epoch repro: geometry told a filter from a removal by sampling the
// sort and filter when the rows changed, so a cell write while a filter's
// request was out made the filter's answer look like a removal, and the
// view anchored to a row instead of keeping its offset. Geometry now reads
// the snapshot's epoch.
import { describe, expect, it } from "vitest";
import { createGridRuntime } from "../runtime/runtime";
import {
  restLevelSource,
  sourceOwnedRowQuery,
} from "../data-sources/rest/rest-level-source";
import type {
  FetchPageResponse,
  GridDataSource,
  CommitOp,
  CommitResult,
} from "../data-sources/types";
import { makeRowId, rootPath } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { bindGridGeometry } from "./runtime-geometry";
import type { GeometryChange } from "./types";

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

const col = { id: "name", name: "Name", renderCell: () => "" };
const keys = ["a", "b", "c", "d", "e", "f", "g", "h"];
const node = (k: string): TreeNode => ({
  rowKey: k,
  levelName: "orders",
  columns: { name: k },
});
const root = rootPath("orders");
const oid = (k: string) => makeRowId(root, k);

function rig() {
  const fetches: { filter: unknown; answer: (keys: string[]) => void }[] = [];
  const src = restLevelSource<string>({
    fetchPage: (req) => {
      const d = deferred<FetchPageResponse>();
      fetches.push({
        filter: req.filter,
        answer: (ks) => d.resolve({ nodes: ks.map(node) }),
      });
      return d.promise;
    },
    rowQuery: sourceOwnedRowQuery<string>({ page: 0, pageSize: 100 }),
    commit: (_ops: readonly CommitOp[]) => new Promise<readonly CommitResult[]>(() => {}),
  });
  const schema: GridSchema = {
    rootLevel: "orders",
    levels: {
      orders: {
        name: "orders",
        rowHeaderColumn: "none",
        columns: [col],
        options: {},
        childLevels: [],
      },
    },
  };
  const dataSource: GridDataSource = {
    rootSource: () => src,
    resolveChild: () => {
      throw new Error("no child levels");
    },
    canHaveChildRows: () => false,
    dispose: () => {},
  };
  const runtime = createGridRuntime({ schema, dataSource });
  const bound = bindGridGeometry(runtime, {
    rowHeight: 30,
    textMeasurer: { measure: (t) => t.length * 6 },
  });
  const changes: GeometryChange[] = [];
  bound.geometry.subscribe((c) => changes.push(c));
  return { runtime, src, geometry: bound.geometry, fetches, changes };
}

describe("geometry tells a filter from a removal", () => {
  it("control: a REST filter with nothing else in between keeps the offset", async () => {
    const { runtime, geometry, fetches, changes } = rig();
    fetches[0].answer(keys);
    await flush();
    geometry.setScrollAnchor({ path: root, rowId: oid("g") });
    changes.length = 0;
    void runtime.root.data.query!.filter!.set("g");
    await flush();
    fetches[1].answer(["g"]);
    await flush();
    expect(geometry.levelRows(root)!.rowCount()).toBe(1);
    expect(changes.every((c) => c.anchorShift === null)).toBe(true);
  });

  it("a cell write while the filter is out makes the answer look like a removal", async () => {
    const { runtime, src, geometry, fetches, changes } = rig();
    fetches[0].answer(keys);
    await flush();
    geometry.setScrollAnchor({ path: root, rowId: oid("g") });
    changes.length = 0;
    void runtime.root.data.query!.filter!.set("g");
    await flush();
    // Any change to the shown rows while the filter's request is out.
    src.write!.edit([{ rowKey: "a", colId: "name", value: "a2" }]);
    await flush();
    fetches[1].answer(["g"]);
    await flush();
    expect(geometry.levelRows(root)!.rowCount()).toBe(1);
    expect(changes.every((c) => c.anchorShift === null)).toBe(true);
  });
});
