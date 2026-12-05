import { describe, expect, it, vi } from "vitest";
import type { ColumnSchema } from "../../types/schema";
import type { TreeNode } from "../../types/level-row";
import type { RowPredicate } from "../../pipeline/types";
import {
  inMemoryLevelSource,
  inMemoryReadonlyLevelSource,
  type InMemoryLevelSourceOpts,
} from "./in-memory-level-source";
import type { LevelWrites } from "../types";

const columns: ColumnSchema[] = [
  {
    id: "id",
    name: "Id",
    renderCell: ({ value }) => String(value ?? ""),
  },
  {
    id: "amount",
    name: "Amount",
    renderCell: ({ value }) => String(value ?? ""),
    compare: (a, b) => (Number(a) || 0) - (Number(b) || 0),
  },
  {
    id: "name",
    name: "Name",
    renderCell: ({ value }) => String(value ?? ""),
    compare: (a, b) => String(a ?? "").localeCompare(String(b ?? "")),
  },
];

const fixtureNodes = (): TreeNode[] => [
  {
    rowKey: "a",
    levelName: "items",
    columns: { id: "a", amount: 30, name: "Apple" },
  },
  {
    rowKey: "b",
    levelName: "items",
    columns: { id: "b", amount: 10, name: "Banana" },
  },
  {
    rowKey: "c",
    levelName: "items",
    columns: { id: "c", amount: 20, name: "Cherry" },
  },
];

// A column-keyed predicate map — the simplest test grammar that exercises
// the parametric `F` seam. The host's compiler folds it into a single
// `RowPredicate` for the source to apply.
type TestFilter = Record<string, (value: unknown) => boolean>;

const compileTestFilter = (
  filter: TestFilter | undefined,
): RowPredicate | undefined => {
  if (!filter) return undefined;
  const colIds = Object.keys(filter);
  if (colIds.length === 0) return undefined;
  return (cols) => colIds.every((id) => filter[id](cols[id]));
};

// Creates a row the way the grid does: a draft, then its save. Resolves
// with the saved row.
function createRow(
  src: { write?: LevelWrites },
  node: TreeNode,
  atIndex?: number,
): Promise<TreeNode> {
  src.write!.addDraft(node, atIndex === undefined ? undefined : { atIndex });
  return src.write!.saveDraft(node.rowKey);
}

const baseOpts = (
  extra: Partial<InMemoryLevelSourceOpts<TestFilter>> = {},
): InMemoryLevelSourceOpts<TestFilter> => ({
  initialNodes: fixtureNodes(),
  columns,
  sortMode: "client",
  filterMode: "client",
  paginationMode: "client",
  compileFilter: compileTestFilter,
  ...extra,
});

describe("inMemoryLevelSource (writable)", () => {
  it("keeps query metadata out of every snapshot, but the sort of the rows shown", async () => {
    const src = inMemoryLevelSource(baseOpts());
    expect(src.state().snapshot).toEqual({ nodes: fixtureNodes(), epoch: 1 });
    await src.query!.sort!.set([{ colId: "amount", direction: "asc" }]);
    // The sort of the request that brought the rows, for what describes them.
    expect(src.state().snapshot.sort).toEqual([{ colId: "amount", direction: "asc" }]);
    src.write!.edit([{ rowKey: "a", colId: "amount", value: 99 }]);
    expect("serverManaged" in src.state().snapshot).toBe(false);
    expect("pagination" in src.state().snapshot).toBe(false);
  });

  it("snapshot() returns identity-stable refs across no-op reads", () => {
    const src = inMemoryLevelSource(baseOpts());
    const s1 = src.state().snapshot;
    const s2 = src.state().snapshot;
    expect(s1).toBe(s2);
    expect(s1.nodes).toBe(s2.nodes);
  });

  it("owns immutable structural snapshots for initial, replaced, and created rows", async () => {
    const initial = [
      {
        rowKey: "initial",
        levelName: "items",
        columns: { id: "initial", name: "Initial" },
        children: {
          details: [
            {
              rowKey: "detail",
              levelName: "details",
              columns: { name: "Detail" },
            },
          ],
        },
      },
    ];
    const footerRows = [{ rowKey: "total", columns: { name: "Total" } }];
    const src = inMemoryLevelSource(
      baseOpts({ initialNodes: initial, footerRows }),
    );
    const first = src.state();

    initial[0].rowKey = "mutated";
    initial[0].columns.name = "Mutated";
    initial[0].children.details[0].columns.name = "Mutated detail";
    footerRows[0].columns.name = "Mutated total";

    expect(src.state()).toBe(first);
    expect(first.snapshot.nodes[0].rowKey).toBe("initial");
    expect(first.snapshot.nodes[0].columns.name).toBe("Initial");
    const details = first.snapshot.nodes[0].children?.details;
    expect(Array.isArray(details) ? details[0].columns.name : undefined).toBe(
      "Detail",
    );
    expect(first.snapshot.footerRows?.[0].columns.name).toBe("Total");
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.snapshot)).toBe(true);
    expect(Object.isFrozen(first.snapshot.nodes)).toBe(true);
    expect(Object.isFrozen(first.snapshot.nodes[0].columns)).toBe(true);

    const replacement = [
      {
        rowKey: "replacement",
        levelName: "items",
        columns: { id: "replacement", name: "Replacement" },
      },
    ];
    src.replaceNodes(replacement);
    replacement[0].columns.name = "Mutated replacement";
    expect(src.state().snapshot.nodes[0].columns.name).toBe("Replacement");

    const created = {
      rowKey: "created",
      levelName: "items",
      columns: { id: "created", name: "Created" },
    };
    const result = await createRow(src, created);
    created.columns.name = "Mutated created";
    expect(result.columns.name).toBe("Created");
    expect(src.state().snapshot.nodes[1].columns.name).toBe("Created");
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("query.sort re-sorts, allocates new nodes ref, fires subscribers exactly once", async () => {
    const src = inMemoryLevelSource(baseOpts());
    const before = src.state().snapshot;
    const sub = vi.fn();
    src.subscribe(sub);

    await src.query!.sort!.set([{ colId: "amount", direction: "asc" }]);

    expect(sub).toHaveBeenCalledTimes(1);
    const after = src.state().snapshot;
    expect(after).not.toBe(before);
    expect(after.nodes).not.toBe(before.nodes);
    expect(after.nodes.map((n) => n.columns.id)).toEqual(["b", "c", "a"]);
    expect(src.query!.sort!.current()).toEqual([
      { colId: "amount", direction: "asc" },
    ]);
  });

  it("query.filter applies the predicate, allocates new nodes ref, fires subscribers exactly once", async () => {
    const src = inMemoryLevelSource(baseOpts());
    const before = src.state().snapshot;
    const sub = vi.fn();
    src.subscribe(sub);

    await src.query!.filter!.set({
      amount: (v: unknown) => typeof v === "number" && v >= 20,
    } satisfies TestFilter);

    expect(sub).toHaveBeenCalledTimes(1);
    const after = src.state().snapshot;
    expect(after.nodes).not.toBe(before.nodes);
    expect(after.nodes.map((n) => n.columns.id)).toEqual(["a", "c"]);
  });

  it("windows nodes from private initial pagination state", () => {
    const many: TreeNode[] = Array.from({ length: 25 }, (_, i) => ({
      rowKey: `r${i}`,
      levelName: "items",
      columns: { id: `r${i}`, amount: i, name: `n${i}` },
    }));
    const src = inMemoryLevelSource(
      baseOpts({ initialNodes: many, initialPage: 2, initialPageSize: 10 }),
    );

    const snap = src.state().snapshot;
    expect(snap.nodes).toHaveLength(5);
    expect(snap.nodes[0].columns.id).toBe("r20");
    expect("pagination" in snap).toBe(false);
  });

  it("write.canAppendRow reflects the private pagination boundary", () => {
    const many: TreeNode[] = Array.from({ length: 12 }, (_, i) => ({
      rowKey: `r${i}`,
      levelName: "items",
      columns: { id: `r${i}`, amount: i, name: `n${i}` },
    }));
    const middlePage = inMemoryLevelSource(
      baseOpts({ initialNodes: many, initialPage: 0, initialPageSize: 5 }),
    );
    const lastPage = inMemoryLevelSource(
      baseOpts({ initialNodes: many, initialPage: 2, initialPageSize: 5 }),
    );

    expect(middlePage.write!.canAppendRow()).toBe(false);
    expect(lastPage.write!.canAppendRow()).toBe(true);
  });

  it("rejects non-integer private pagination windows at construction", () => {
    expect(() =>
      inMemoryLevelSource(baseOpts({ initialPage: 1.5, initialPageSize: 10 })),
    ).toThrow(/page must be an integer/);
    expect(() =>
      inMemoryLevelSource(baseOpts({ initialPage: 1, initialPageSize: 0 })),
    ).toThrow(/pageSize must be an integer/);
  });

  it("applyChanges mutates the matching node and allocates a new nodes ref", () => {
    const src = inMemoryLevelSource(baseOpts());
    const before = src.state().snapshot;

    src.write!.edit([{ rowKey: "a", colId: "amount", value: 999 }]);
    const after = src.state().snapshot;

    expect(after.nodes).not.toBe(before.nodes);
    expect(before.nodes[0].columns.amount).toBe(30);
    const a = after.nodes.find((n) => n.columns.id === "a")!;
    expect(a.columns.amount).toBe(999);
  });

  it("does not mutate the original input node objects", () => {
    const initial = fixtureNodes();
    const originalA = initial[0];
    const src = inMemoryLevelSource(baseOpts({ initialNodes: initial }));

    src.write!.edit([{ rowKey: "a", colId: "amount", value: 999 }]);

    // Caller's original reference is untouched — the source clones on edit.
    expect(originalA.columns.amount).toBe(30);
  });

  it("applyChanges applies all changes atomically and fires subscribers exactly once", () => {
    const src = inMemoryLevelSource(baseOpts());
    const sub = vi.fn();
    src.subscribe(sub);

    src.write!.edit([
      { rowKey: "a", colId: "amount", value: 100 },
      { rowKey: "b", colId: "amount", value: 200 },
      { rowKey: "c", colId: "amount", value: 300 },
    ]);

    expect(sub).toHaveBeenCalledTimes(1);
    const snap = src.state().snapshot;
    const byId = new Map(
      snap.nodes.map((n) => [n.columns.id, n.columns.amount]),
    );
    expect(byId.get("a")).toBe(100);
    expect(byId.get("b")).toBe(200);
    expect(byId.get("c")).toBe(300);
  });

  it("an edit of a missing rowKey is refused per cell; the other edits of the call land", () => {
    const src = inMemoryLevelSource(baseOpts());
    const sub = vi.fn();
    src.subscribe(sub);

    expect(() =>
      src.write!.edit([
        { rowKey: "a", colId: "amount", value: 100 },
        { rowKey: "ghost", colId: "amount", value: 999 },
      ]),
    ).not.toThrow();

    expect(sub).toHaveBeenCalledTimes(1);
    const snap = src.state().snapshot;
    expect(snap.nodes.map((n) => [n.rowKey, n.columns.amount])).toEqual([
      ["a", 100],
      ["b", 10],
      ["c", 20],
    ]);
    expect(snap.cellWrites?.get("ghost")?.get("amount")).toEqual({
      kind: "rejected",
      reason: "inMemoryLevelSource: no row with rowKey 'ghost'",
      value: 999,
    });
    expect(snap.cellWrites?.has("a")).toBe(false);
  });

  it("an edit of a missing rowKey does not change the rows", () => {
    const src = inMemoryLevelSource(baseOpts());
    const before = src.state().snapshot;

    src.write!.edit([{ rowKey: "ghost", colId: "amount", value: 1 }]);

    const after = src.state().snapshot;
    expect(after.nodes).toBe(before.nodes);
    expect(after.cellWrites?.get("ghost")?.get("amount")?.kind).toBe(
      "rejected",
    );
  });

  it("a saved draft appends by default and surfaces the new node", async () => {
    const src = inMemoryLevelSource(baseOpts());
    const result = await createRow(src, {
      rowKey: "d",
      levelName: "items",
      columns: { id: "d", amount: 5, name: "Date" },
    });
    expect(result).toEqual({
      rowKey: "d",
      levelName: "items",
      columns: { id: "d", amount: 5, name: "Date" },
    });
    expect(src.state().snapshot.drafts ?? []).toEqual([]);
    const snap = src.state().snapshot;
    expect(snap.nodes).toHaveLength(4);
    expect(snap.nodes[3].columns.id).toBe("d");
  });

  it("a draft saved at an index puts the node in the right base position", async () => {
    const src = inMemoryLevelSource(baseOpts());
    await createRow(
      src,
      {
        rowKey: "z",
        levelName: "items",
        columns: { id: "z", amount: 0, name: "Z" },
      },
      1,
    );
    const snap = src.state().snapshot;
    expect(snap.nodes.map((n) => n.columns.id)).toEqual(["a", "z", "b", "c"]);
  });

  it("refuses a create whose key a row it holds already has, leaving the rows", async () => {
    // Row "b" is filtered out of view, so the draft's key isn't one the
    // level shows, but the source holds it.
    const src = inMemoryLevelSource(
      baseOpts({
        initialFilter: {
          amount: (v: unknown) => typeof v === "number" && v >= 20,
        },
      }),
    );
    const before = src.state().snapshot;

    await expect(
      createRow(src, {
        rowKey: "b",
        levelName: "items",
        columns: { id: "replacement-b" },
      }),
    ).rejects.toThrow('duplicate TreeNode.rowKey "b"');

    const after = src.state().snapshot;
    expect(after.nodes).toBe(before.nodes);
    expect(after.drafts).toEqual([
      {
        rowKey: "b",
        columns: { id: "replacement-b" },
        state: {
          kind: "failed",
          reason: 'inMemoryLevelSource: insert: duplicate TreeNode.rowKey "b"',
        },
      },
    ]);
  });

  it("validates replaceNodes before replacing the current snapshot", () => {
    const src = inMemoryLevelSource(baseOpts());
    const before = src.state().snapshot;
    const subscriber = vi.fn();
    src.subscribe(subscriber);

    expect(() =>
      src.replaceNodes([
        { rowKey: "same", levelName: "items", columns: { id: "one" } },
        { rowKey: "same", levelName: "items", columns: { id: "two" } },
      ]),
    ).toThrow('duplicate TreeNode.rowKey "same"');

    expect(src.state().snapshot).toBe(before);
    expect(subscriber).not.toHaveBeenCalled();
  });

  it("remove drops the node", async () => {
    const src = inMemoryLevelSource(baseOpts());
    src.write!.edit([{ rowKey: "b", colId: "amount", value: 100 }]);
    const removing = src.write!.remove(["b"]);
    const snap = src.state().snapshot;
    expect(snap.nodes.map((n) => n.columns.id)).toEqual(["a", "c"]);
    await expect(removing).resolves.toEqual([
      { rowKey: "b", outcome: "removed" },
    ]);
  });

  it("never publishes a pending write mark", () => {
    const src = inMemoryLevelSource(baseOpts());
    const marks: unknown[] = [];
    src.subscribe(() => marks.push(src.state().snapshot.cellWrites));

    src.write!.edit([{ rowKey: "a", colId: "amount", value: 999 }]);
    src.write!.edit([{ rowKey: "b", colId: "amount", value: 77 }]);

    expect(marks).toHaveLength(2);
    expect(marks.every((m) => m === undefined)).toBe(true);
  });

  it("aggregator runs after filter/sort/window; rollups and footerRows reflect the windowed set", () => {
    const many: TreeNode[] = Array.from({ length: 5 }, (_, i) => ({
      rowKey: `r${i}`,
      levelName: "items",
      columns: { id: `r${i}`, amount: (i + 1) * 10, name: `n${i}` },
    }));
    let lastSeen: readonly TreeNode[] | null = null;
    const src = inMemoryLevelSource(
      baseOpts({
        initialNodes: many,
        initialPage: 0,
        initialPageSize: 2,
        aggregator: (nodes) => {
          lastSeen = nodes;
          let total = 0;
          const perRowRollup = new Map<string, Record<string, unknown>>();
          for (const n of nodes) {
            const v = Number(n.columns.amount);
            total += v;
            perRowRollup.set(String(n.columns.id), { amount: v * 2 });
          }
          return {
            perRowRollup,
            footerRows: [{ rowKey: "total", columns: { amount: total } }],
          };
        },
      }),
    );

    const snap = src.state().snapshot;
    expect(lastSeen!).toHaveLength(2);
    expect(snap.nodes).toHaveLength(2);
    // Rollups merged into the published nodes without mutating originals.
    expect(snap.nodes[0].rollup).toEqual({ amount: 20 });
    expect(snap.nodes[1].rollup).toEqual({ amount: 40 });
    expect(snap.footerRows).toEqual([
      { rowKey: "total", columns: { amount: 30 } },
    ]);
    // Original input is untouched.
    expect(many[0].rollup).toBeUndefined();
  });

  it("snapshot.footerRows ref is preserved across writes that don't change aggregates", () => {
    const aggregator = vi.fn((nodes: readonly TreeNode[]) => ({
      perRowRollup: new Map<string, Record<string, unknown>>(),
      footerRows: [
        {
          rowKey: "total",
          columns: {
            amount: nodes.reduce(
              (s, n) => s + Number(n.columns.amount || 0),
              0,
            ),
          },
        },
      ],
    }));
    const src = inMemoryLevelSource(baseOpts({ aggregator }));
    const before = src.state().snapshot;
    // Same total → the source reuses the prior footerRows reference.
    src.write!.edit([{ rowKey: "a", colId: "name", value: "Apricot" }]);
    const after = src.state().snapshot;
    expect(after.footerRows).toBe(before.footerRows);
    expect(after.nodes).not.toBe(before.nodes);
  });

  it("dispose stops further subscriber fires", () => {
    const src = inMemoryLevelSource(baseOpts());
    const sub = vi.fn();
    src.subscribe(sub);
    src.dispose();
    void src.query!.sort!.set([{ colId: "amount", direction: "asc" }]);
    expect(sub).not.toHaveBeenCalled();
  });

  it("reports throwing subscribers, continues in order, and keeps duplicate registrations independent", () => {
    const observerError = new Error("observer failed");
    const report = vi.fn();
    const calls: string[] = [];
    const duplicate = vi.fn(() => calls.push("duplicate"));
    const src = inMemoryLevelSource(baseOpts({ onObserverError: report }));
    const unsubscribeFirst = src.subscribe(duplicate);
    src.subscribe(() => {
      calls.push("throw");
      throw observerError;
    });
    src.subscribe(duplicate);

    expect(() =>
      src.write!.edit([{ rowKey: "a", colId: "amount", value: 31 }]),
    ).not.toThrow();
    expect(calls).toEqual(["duplicate", "throw", "duplicate"]);
    expect(report).toHaveBeenCalledWith(observerError);

    unsubscribeFirst();
    src.write!.edit([{ rowKey: "a", colId: "amount", value: 32 }]);
    expect(duplicate).toHaveBeenCalledTimes(3);
  });

  it("throws at construction on an initialSort naming a column the level lacks", () => {
    expect(() =>
      inMemoryLevelSource(
        baseOpts({
          label: "items",
          initialSort: [{ colId: "missing", direction: "asc" }],
        }),
      ),
    ).toThrow('items: sort names column "missing"');
  });

  it("query.sort rejects a column the level lacks and keeps the current sort", async () => {
    const sort = [{ colId: "amount" as const, direction: "asc" as const }];
    const src = inMemoryLevelSource(baseOpts({ initialSort: sort }));
    const sub = vi.fn();
    src.subscribe(sub);
    await expect(
      src.query!.sort!.set([{ colId: "missing", direction: "asc" }]),
    ).rejects.toThrow('sort names column "missing"');
    expect(src.query!.sort!.current()).toBe(sort);
    expect(src.state().snapshot.nodes.map((n) => n.columns.id)).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(sub).not.toHaveBeenCalled();
  });

  it("query.sort with the same reference is a no-op (no notification)", async () => {
    const sort = [{ colId: "amount" as const, direction: "asc" as const }];
    const src = inMemoryLevelSource(baseOpts({ initialSort: sort }));
    const sub = vi.fn();
    src.subscribe(sub);
    await src.query!.sort!.set(sort);
    expect(sub).not.toHaveBeenCalled();
  });

  it("with sortMode 'none', no sort capability is exposed", () => {
    const src = inMemoryLevelSource(baseOpts({ sortMode: "none" }));
    const snap = src.state().snapshot;
    expect(src.query?.sort).toBeUndefined();
    expect(snap.nodes.map((n) => n.columns.id)).toEqual(["a", "b", "c"]);
  });

  it("with paginationMode 'none', snapshots stay unpaged and append is allowed", () => {
    const src = inMemoryLevelSource(baseOpts({ paginationMode: "none" }));
    expect("pagination" in src.state().snapshot).toBe(false);
    expect(src.write!.canAppendRow()).toBe(true);
  });
});

describe("inMemoryReadonlyLevelSource", () => {
  it("rejects missing, empty, and duplicate initial row keys", () => {
    const missing = {
      levelName: "items",
      columns: { id: "missing" },
    } as unknown as TreeNode;
    expect(() =>
      inMemoryReadonlyLevelSource(baseOpts({ initialNodes: [missing] })),
    ).toThrow("TreeNode.rowKey is required");
    expect(() =>
      inMemoryReadonlyLevelSource(
        baseOpts({
          initialNodes: [
            { rowKey: "", levelName: "items", columns: { id: "empty" } },
          ],
        }),
      ),
    ).toThrow("TreeNode.rowKey must be non-empty");
    expect(() =>
      inMemoryReadonlyLevelSource(
        baseOpts({
          initialNodes: [
            { rowKey: "same", levelName: "items", columns: { id: "one" } },
            { rowKey: "same", levelName: "items", columns: { id: "two" } },
          ],
        }),
      ),
    ).toThrow('duplicate TreeNode.rowKey "same"');
  });

  it("omits the write capability", () => {
    const src = inMemoryReadonlyLevelSource(baseOpts());
    expect(src.write).toBeUndefined();
  });

  it("edit verbs are absent from the read surface", () => {
    const src = inMemoryReadonlyLevelSource(baseOpts());
    for (const verb of ["edit", "remove", "addDraft", "saveDraft", "discardDraft"]) {
      expect(verb in src).toBe(false);
    }
  });

  it("query sort/filter work and emit identity-stable snapshots", async () => {
    const many: TreeNode[] = Array.from({ length: 25 }, (_, i) => ({
      rowKey: `r${i}`,
      levelName: "items",
      columns: { id: `r${i}`, amount: i, name: `n${i}` },
    }));
    const src = inMemoryReadonlyLevelSource(
      baseOpts({ initialNodes: many, initialPage: 0, initialPageSize: 10 }),
    );

    const s1 = src.state().snapshot;
    expect(src.state().snapshot).toBe(s1);

    await src.query!.sort!.set([{ colId: "amount", direction: "desc" }]);
    const s2 = src.state().snapshot;
    expect(s2).not.toBe(s1);
    expect(s2.nodes[0].columns.id).toBe("r24");

    await src.query!.filter!.set({
      amount: (v: unknown) => typeof v === "number" && v % 2 === 0,
    } satisfies TestFilter);
    const s3 = src.state().snapshot;
    expect(s3).not.toBe(s2);
    expect("pagination" in s3).toBe(false);
    expect(src.state().snapshot).toBe(s3);
  });

  it("refetch on an in-memory readonly source answers the same rows", async () => {
    const src = inMemoryReadonlyLevelSource(baseOpts());
    const before = src.state().snapshot;
    const result = await src.query!.refetch!();
    expect(result.kind).toBe("ready");
    expect(src.state().snapshot.nodes).toBe(before.nodes);
    expect(src.state().snapshot.epoch).toBe(before.epoch);
  });
});

describe("inMemoryLevelSource grouping", () => {
  const base = {
    initialNodes: fixtureNodes(),
    columns,
    sortMode: "client" as const,
    filterMode: "none" as const,
    paginationMode: "none" as const,
  };

  it("exposes a group capability only with groupMode 'client'", () => {
    expect(inMemoryLevelSource(base).query?.group).toBeUndefined();
    const source = inMemoryLevelSource({ ...base, groupMode: "client" });
    expect(source.query?.group?.current()).toBeUndefined();
    expect(source.state().snapshot.grouping).toBeUndefined();
  });

  it("ignores initialGroupBy without groupMode 'client'", () => {
    const source = inMemoryLevelSource({ ...base, initialGroupBy: ["name"] });
    expect(source.state().snapshot.grouping).toBeUndefined();
  });

  it("publishes groups and ungroups with undefined", async () => {
    const source = inMemoryLevelSource({
      ...base,
      groupMode: "client",
      initialGroupBy: ["name"],
    });
    expect(source.state().snapshot.grouping?.groups.map((g) => g.key)).toEqual([
      "Apple",
      "Banana",
      "Cherry",
    ]);
    await source.query!.group!.set(undefined);
    expect(source.state().snapshot.grouping).toBeUndefined();
  });

  it("regroups after an edit moves a row to another group", () => {
    const source = inMemoryLevelSource({
      ...base,
      groupMode: "client",
      initialGroupBy: ["name"],
    });
    source.write!.edit([{ rowKey: "c", colId: "name", value: "Apple" }]);
    const groups = source.state().snapshot.grouping!.groups;
    expect(groups.map((g) => [g.key, g.rowKeys])).toEqual([
      ["Apple", ["a", "c"]],
      ["Banana", ["b"]],
    ]);
    expect(source.state().snapshot.nodes.map((n) => n.rowKey)).toEqual([
      "a",
      "c",
      "b",
    ]);
  });

  it("throws at construction with client pagination, a tree, or a bad initial grouping", () => {
    expect(() =>
      inMemoryLevelSource({
        ...base,
        groupMode: "client",
        paginationMode: "client",
      }),
    ).toThrow(/groups would cover one page only/);
    expect(() =>
      inMemoryLevelSource({
        ...base,
        groupMode: "client",
        tree: { parentKeyField: "id" },
      }),
    ).toThrow(/either a tree or grouped/);
    expect(() =>
      inMemoryLevelSource({
        ...base,
        groupMode: "client",
        initialGroupBy: ["nope"],
      }),
    ).toThrow(/not a column of the level/);
    expect(() =>
      inMemoryLevelSource({
        ...base,
        columns: columns.map((column) =>
          column.id === "name"
            ? { ...column, aggregate: "min" as const, compare: undefined }
            : column,
        ),
        sortMode: "none",
        groupMode: "client",
      }),
    ).toThrow(/aggregate "min" but no compare/);
  });
});
