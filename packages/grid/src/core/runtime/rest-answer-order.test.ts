// The runtime over a REST level whose answers come back in another order than
// the calls went out. `removeRow` and a draft's commit settle once the write
// is answered, and the level shows the write on top of every fetch that
// doesn't include it, whatever order the server's answers arrive in. Bugs 32,
// 35 and 46 of the property-testing plan (git history). A saving draft
// stays on screen over a fetched row with its key (by *Keys are unique* that
// row is its own), and a refused insert whose key the last fetch shows is
// retired as saved (snapshot-causal-design.md, "A refused insert").

import { describe, expect, it } from "vitest";
import { restGridDataSource } from "../data-sources/rest/rest-grid-source";
import {
  commitEach,
  sourceOwnedRowQuery,
} from "../data-sources/rest/rest-level-source";
import type { FetchPageResponse } from "../data-sources/types";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../types/interaction";
import { makeLevelRowId, makeRowId, rootPath } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { GridSchema } from "../types/schema";
import { createGridRuntime, runtimeInternalsFor } from "./runtime";

const TestEditor = () => null;
const schema: GridSchema = {
  rootLevel: "items",
  levels: {
    items: {
      name: "items",
      rowHeaderColumn: "none",
      columns: [
        {
          id: "name",
          name: "name",
          renderCell: ({ value }: { value: unknown }) => String(value ?? ""),
          edit: { editor: TestEditor, startsOn: ["enter" as const] },
        },
      ],
      options: { allowPhantoms: true },
      childLevels: [],
    },
  },
};
const items = rootPath("items");
const item = (rowKey: string): TreeNode => ({
  rowKey,
  levelName: "items",
  columns: { name: rowKey },
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}

// Every fetch, insert and remove waits until the test answers it.
function restRuntime() {
  const fetches: ReturnType<typeof deferred<FetchPageResponse>>[] = [];
  const inserts: ReturnType<typeof deferred<TreeNode>>[] = [];
  const removes: ReturnType<typeof deferred<void>>[] = [];
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
    dataSource: restGridDataSource({
      schema,
      // The level fetches again right after its writes are answered.
      refreshDelay: 0,
      endpoints: {
        items: () => ({
          rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 50 }),
          fetchPage: () => {
            const d = deferred<FetchPageResponse>();
            fetches.push(d);
            return d.promise;
          },
          commit: commitEach({
            patchCell: async () => ({}),
            insertNode: () => {
              const d = deferred<TreeNode>();
              inserts.push(d);
              return d.promise;
            },
            removeNode: () => {
              const d = deferred<void>();
              removes.push(d);
              return d.promise;
            },
          }),
        }),
      },
    }),
  });
  const rowKeys = () =>
    runtime.root.data.state().snapshot.nodes.map((node) => node.rowKey);
  return { runtime, fetches, inserts, removes, rowKeys };
}

describe("runtime writes over REST answers in another order", () => {
  it("removeRow settles when a refetch read before the delete is answered first", async () => {
    const { runtime, fetches, removes, rowKeys } = restRuntime();
    fetches[0].resolve({ nodes: [item("a"), item("b"), item("c")] });
    await settle();

    const removal = runtime.root.removeRow("b");
    await settle();
    expect(rowKeys()).toEqual(["a", "c"]);
    // A fetch sent while the delete is out doesn't include it: the delete
    // stays on top of the rows it brings.
    void runtime.root.data.query!.refetch!();
    fetches[1].resolve({ nodes: [item("a"), item("b"), item("c")] });
    await settle();
    expect(rowKeys()).toEqual(["a", "c"]);

    removes[0].resolve(undefined);
    await expect(removal).resolves.toBeUndefined();
    expect(rowKeys()).toEqual(["a", "c"]);
    expect(runtime.root.data.state().snapshot.updating?.level).toBe(true);

    // The answer sends the level's refresh (`refreshDelay: 0`); the row
    // stays gone until it lands, and after.
    await settle();
    expect(fetches).toHaveLength(3);
    fetches[2].resolve({ nodes: [item("a"), item("c")] });
    await settle();
    expect(rowKeys()).toEqual(["a", "c"]);
    expect(runtime.root.data.state().snapshot.updating).toBeUndefined();
  });

  it("a draft's commit leaves the cursor on the saved row when a refetch read before the insert is answered first", async () => {
    const { runtime, fetches, inserts, rowKeys } = restRuntime();
    fetches[0].resolve({ nodes: [item("a"), item("b")] });
    await settle();

    const internals = runtimeInternalsFor(runtime);
    runtime.root.drafts.add("n1", { name: "new" });
    internals.cursorManager.moveCellCursorTo(
      {
        path: items,
        rowId: makeLevelRowId(items, "phantom", "n1"),
        colId: "name",
      },
      "take",
    );

    const commit = runtime.root.drafts.commit("n1");
    await settle();
    void runtime.root.data.query!.refetch!();
    fetches[1].resolve({ nodes: [item("a"), item("b")] });
    await settle();
    inserts[0].resolve({
      rowKey: "n1",
      levelName: "items",
      columns: { name: "new" },
    });

    await commit;
    expect(rowKeys()).toEqual(["a", "b", "n1"]);
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path: items,
      rowId: makeRowId(items, "n1"),
      colId: "name",
    });
  });

  // Bug 46: a refetch read after the server took the insert in, answered
  // before the insert, brings the draft's own row while the draft saves.
  // The draft stays on screen, saving, with the fetched row hidden behind
  // it (one row, not two), and becomes the saved row when the insert is
  // answered.
  const shownAfterSave = [
    makeRowId(items, "a"),
    makeRowId(items, "b"),
    makeRowId(items, "n1"),
  ];

  it("a saving draft hides its own row that a refetch answered before the insert brings", async () => {
    const { runtime, fetches, inserts } = restRuntime();
    const shown = () => runtime.root.displayedRows().rows.map((row) => row.id);
    fetches[0].resolve({ nodes: [item("a"), item("b")] });
    await settle();

    const internals = runtimeInternalsFor(runtime);
    runtime.root.drafts.add("n1", { name: "new" });
    internals.cursorManager.moveCellCursorTo(
      {
        path: items,
        rowId: makeLevelRowId(items, "phantom", "n1"),
        colId: "name",
      },
      "take",
    );
    const committed: string[] = [];
    runtime.on("saved", ({ op, draftKey }) => {
      if (op.kind === "insert" && draftKey !== undefined) committed.push(draftKey);
    });
    const commit = runtime.root.drafts.commit("n1");
    await settle();
    expect(runtime.root.drafts.get()[0]?.state.kind).toBe("saving");

    void runtime.root.data.query!.refetch!();
    fetches[1].resolve({ nodes: [item("a"), item("b"), item("n1")] });
    await settle();
    expect(shown()).toEqual([
      makeRowId(items, "a"),
      makeRowId(items, "b"),
      makeLevelRowId(items, "phantom", "n1"),
    ]);
    expect(runtime.root.drafts.get()).toMatchObject([
      { rowKey: "n1", columns: { name: "new" }, state: { kind: "saving" } },
    ]);
    expect(committed).toEqual([]);

    inserts[0].resolve({ rowKey: "n1", levelName: "items", columns: { name: "new" } });
    await expect(commit).resolves.toMatchObject({ node: { rowKey: "n1" } });
    expect(committed).toEqual(["n1"]);
    expect(shown()).toEqual(shownAfterSave);
    expect(runtime.root.drafts.get()).toEqual([]);
    expect(internals.cursorManager.currentCellCursor()).toEqual({
      path: items,
      rowId: makeRowId(items, "n1"),
      colId: "name",
    });
  });

  // A level whose draft `n1 {name: "new"}` is saving, with the events the
  // host sees. The server's facts decide the end state, not the order its
  // answers arrive in.
  async function savingDraft() {
    const harness = restRuntime();
    const { runtime, fetches } = harness;
    fetches[0].resolve({ nodes: [item("a"), item("b")] });
    await settle();
    runtime.root.drafts.add("n1", { name: "new" });
    const failed: string[] = [];
    const moved: string[] = [];
    runtime.on("failed", ({ op }) => {
      if (op.kind === "insert") failed.push(op.node.rowKey);
    });
    runtime.on("phantomRowKeyMoved", ({ from, to }) =>
      moved.push(`${from}>${to}`),
    );
    const commit = runtime.root.drafts.commit("n1");
    await settle();
    const refetch = async (nodes: TreeNode[]) => {
      void runtime.root.data.query!.refetch!();
      fetches[fetches.length - 1].resolve({ nodes });
      await settle();
    };
    const shown = () => runtime.root.displayedRows().rows.map((row) => row.id);
    return { ...harness, commit, failed, moved, refetch, shown };
  }
  const refusedDraft = {
    rowKey: "n1",
    columns: { name: "new" },
    state: { kind: "failed", reason: "timed out" },
  };
  const nameOf = (runtime: ReturnType<typeof restRuntime>["runtime"], key: string) =>
    runtime.root.displayedRow(makeRowId(items, key))?.columns.name;

  // By *Keys are unique*, a fetch that shows the draft's key shows the
  // draft's own row: the server saved it. A refusal then is retired as
  // saved (`retire.refused-insert`), whichever arrived first, and the
  // user's values on the draft are sent again (`retire.resend-edit`).
  it("an insert refused after a refetch brought its row is retired as saved", async () => {
    const { runtime, inserts, commit, failed, moved, refetch, shown } =
      await savingDraft();
    await refetch([item("a"), item("b"), item("n1")]);
    expect(runtime.root.drafts.get()).toMatchObject([
      { rowKey: "n1", state: { kind: "saving" } },
    ]);

    inserts[0].reject(new Error("timed out"));
    await expect(commit).resolves.toMatchObject({ node: { rowKey: "n1" } });
    expect(failed).toEqual([]);
    expect(moved).toEqual([]);
    expect(runtime.root.drafts.get()).toEqual([]);
    expect(shown()).toEqual(shownAfterSave);
    expect(nameOf(runtime, "n1")).toBe("new");
  });

  it("an insert refused before the refetch that brings its row ends the same way", async () => {
    const { runtime, inserts, commit, failed, moved, refetch, shown } =
      await savingDraft();
    inserts[0].reject(new Error("timed out"));
    await expect(commit).rejects.toThrow("timed out");
    expect(failed).toEqual(["n1"]);
    expect(runtime.root.drafts.get()).toEqual([refusedDraft]);

    await refetch([item("a"), item("b"), item("n1")]);

    expect(moved).toEqual([]);
    expect(runtime.root.drafts.get()).toEqual([]);
    expect(shown()).toEqual(shownAfterSave);
    expect(nameOf(runtime, "n1")).toBe("new");
  });

  it("the values of a refused insert survive a read that doesn't show its row", async () => {
    const { runtime, inserts, commit, refetch, shown } = await savingDraft();
    inserts[0].reject(new Error("timed out"));
    await expect(commit).rejects.toThrow("timed out");
    await refetch([item("a"), item("b")]);

    expect(runtime.root.drafts.get()).toEqual([refusedDraft]);
    expect(shown()).toEqual([
      makeRowId(items, "a"),
      makeRowId(items, "b"),
      makeLevelRowId(items, "phantom", "n1"),
    ]);
  });

  it("the key of a saving draft stays taken while fetches show its row and then don't", async () => {
    const { runtime, inserts, commit, refetch } = await savingDraft();
    await refetch([item("a"), item("b"), item("n1")]);
    await refetch([item("a"), item("b")]);

    expect(() => runtime.root.drafts.add("n1", { name: "host new" })).toThrow(
      /draft rowKey "n1" at path "items" is taken/,
    );
    await expect(runtime.root.createRow(item("n1"))).rejects.toThrow(
      /rowKey "n1" at path "items" is a draft's key/,
    );
    expect(inserts).toHaveLength(1);

    // Refused while the last fetch doesn't show its key: the draft stays,
    // failed, under its own key.
    inserts[0].reject(new Error("timed out"));
    await expect(commit).rejects.toThrow("timed out");
    expect(runtime.root.drafts.get()).toEqual([refusedDraft]);
  });
});
