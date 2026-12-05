import { describe, expect, it, vi } from "vitest";
import type { LevelDataSource } from "../data-sources/types";
import { makeLevelRowId, makeRowId, rootPath } from "../types/identity";
import type { LevelSchema } from "../types/schema";
import { createMutationRuntime } from "./mutations";

// The write path routes every cell by its row kind's `writeTo`: data rows to
// the source, the new-entry row to its draft, and every other kind nowhere.

const path = rootPath("orders");
const data = makeRowId(path, "1");
const rollup = makeLevelRowId(path, "rollup", "1");
const phantom = makeLevelRowId(path, "phantom", "draft-1");

function setup(options: { writable?: boolean } = {}) {
  const applyChanges = vi.fn();
  const setDraftCells = vi.fn();
  const source = {
    write: { edit: applyChanges },
  } as unknown as LevelDataSource;
  const mutations = createMutationRuntime({
    assertLive: () => {},
    source: () => source,
    locateNode: () => undefined,
    isWritable: () => options.writable ?? true,
    draftHoldsKey: () => false,
    holdsRow: () => true,
    offDisplay: () => undefined,
    savedKeyOf: () => undefined,
    schemaAt: () => ({}) as LevelSchema,
    setDraftCells,
    hasDraft: () => true,
  });
  return { mutations, applyChanges, setDraftCells };
}

describe("writeCells", () => {
  it("sends data cells as one batch and new-entry cells to the draft", () => {
    const { mutations, applyChanges, setDraftCells } = setup();

    mutations.writeCells(path, [
      { coord: { rowId: data, colId: "qty" }, value: 2 },
      { coord: { rowId: phantom, colId: "qty" }, value: 3 },
    ]);

    expect(applyChanges).toHaveBeenCalledWith([
      { rowKey: "1", colId: "qty", value: 2 },
    ]);
    expect(setDraftCells).toHaveBeenCalledWith(path, [
      { rowKey: "draft-1", colId: "qty", value: 3 },
    ]);
    // Nothing is emitted when a write is made: one batch went to the source.
    expect(applyChanges).toHaveBeenCalledTimes(1);
  });

  it("throws on a rollup row with nothing written", () => {
    const { mutations, applyChanges, setDraftCells } = setup();

    expect(() =>
      mutations.writeCells(path, [
        { coord: { rowId: phantom, colId: "qty" }, value: 3 },
        { coord: { rowId: data, colId: "qty" }, value: 2 },
        { coord: { rowId: rollup, colId: "qty" }, value: 1 },
      ]),
    ).toThrow(/rollup, not editable data/);
    expect(applyChanges).not.toHaveBeenCalled();
    expect(setDraftCells).not.toHaveBeenCalled();
  });

  it("writes draft cells without a writable source; a source cell is refused with nothing written", () => {
    const { mutations, applyChanges, setDraftCells } = setup({
      writable: false,
    });

    mutations.writeCells(path, [
      { coord: { rowId: phantom, colId: "qty" }, value: 3 },
    ]);
    expect(setDraftCells).toHaveBeenCalledTimes(1);

    expect(() =>
      mutations.writeCells(path, [
        { coord: { rowId: phantom, colId: "qty" }, value: 4 },
        { coord: { rowId: data, colId: "qty" }, value: 2 },
      ]),
    ).toThrow(/invalid row identity/);
    expect(setDraftCells).toHaveBeenCalledTimes(1);
    expect(applyChanges).not.toHaveBeenCalled();
  });
});

describe("createRow", () => {
  it("refuses a key the level holds through the registry's lookup, before the source", async () => {
    const saveDraft = vi.fn();
    const addDraft = vi.fn();
    const existing = { rowKey: "a", levelName: "orders", columns: {} };
    const mutations = createMutationRuntime({
      assertLive: () => {},
      source: () => ({ write: { saveDraft, addDraft } }) as unknown as LevelDataSource,
      locateNode: (_, rowKey) =>
        rowKey === "a" ? { node: existing, index: 0 } : undefined,
      isWritable: () => true,
      draftHoldsKey: () => false,
      holdsRow: () => true,
      offDisplay: () => undefined,
      savedKeyOf: () => undefined,
      schemaAt: () => ({ name: "orders" }) as LevelSchema,
      setDraftCells: vi.fn(),
      hasDraft: () => false,
    });

    await expect(
      mutations.createRow(path, { ...existing, columns: { qty: 1 } }),
    ).rejects.toThrow('GridRuntime.createRow: duplicate TreeNode.rowKey "a"');
    // The registry's lookup answered: no draft was added, nothing saved.
    expect(addDraft).not.toHaveBeenCalled();
    expect(saveDraft).not.toHaveBeenCalled();
  });
});
