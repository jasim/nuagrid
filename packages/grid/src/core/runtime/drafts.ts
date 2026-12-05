// Explicit draft commands for one runtime.
//
// A draft is an insert in the data source's log, and saving one is the
// user's save of it (`LevelWrites.saveDraft`): its insert goes out with the
// values on screen, and the promise settles when the insert is answered, or
// a fetch shows its key, or when its save is refused or in doubt. A save of
// a draft whose insert is already out waits on that insert. Automatic
// append-draft behavior lives in phantom-row-lifecycle.ts, and the drafts
// a level shows in draft-rows.ts.

import type { LevelDataSource } from "../data-sources/types";
import type { ColId, GridPath, RowKey } from "../types/identity";
import type { PhantomRow, TreeNode } from "../types/level-row";
import type { LevelSchema } from "../types/schema";
import type { DraftRows } from "./draft-rows";

// A saved draft: the row under its saved key.
export type SavedRow = { readonly node: TreeNode };

export function createDraftRuntime(args: {
  readonly drafts: DraftRows;
  readonly source: (path: GridPath) => LevelDataSource | undefined;
  readonly schemaAt: (path: GridPath) => LevelSchema;
  readonly assertLevelLive: (path: GridPath) => void;
  readonly runOperation: <T>(operation: () => Promise<T>) => Promise<T>;
  // The lifecycle's draft write (`setPhantomCells`), which typing reaches too.
  readonly setDraftCells: (
    path: GridPath,
    cells: readonly {
      readonly rowKey: RowKey;
      readonly colId: ColId;
      readonly value: unknown;
    }[],
  ) => boolean;
  readonly isBlank: (
    path: GridPath,
    columns: Readonly<Record<ColId, unknown>>,
  ) => boolean;
  // Adds a draft where the lifecycle places it (owner ruling 29).
  readonly addDraft: (path: GridPath, phantom: PhantomRow) => void;
  // Commits an editor open on the draft, with the value it last reported.
  readonly commitOpenEdit: (path: GridPath, rowKey: RowKey) => void;
  // Runs `run` behind the inputs queued so far (`Mailbox.behindQueued`).
  readonly behindQueued: <T>(run: () => T) => T;
}) {
  function writesOf(path: GridPath) {
    const source = args.source(path)!;
    if (!source.write) {
      throw new Error(
        `GridRuntime: drafts are unavailable for readonly path "${path}".`,
      );
    }
    return source.write;
  }

  function commit(path: GridPath, rowKey: RowKey): Promise<SavedRow> {
    try {
      args.assertLevelLive(path);
      const write = writesOf(path);
      // A draft is saved with what is on screen: an editor open on it is
      // committed first, so its value is part of the insert, and the save
      // reads the draft behind that commit's publish.
      args.commitOpenEdit(path, rowKey);
      return args.behindQueued(() => save(path, rowKey, write));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  function save(
    path: GridPath,
    rowKey: RowKey,
    write: ReturnType<typeof writesOf>,
  ): Promise<SavedRow> {
    try {
      const phantom = args.drafts.get(path).find((item) => item.rowKey === rowKey);
      if (!phantom) {
        throw new Error(
          `GridRuntime.commitPhantomRow: no phantom with rowKey "${rowKey}" at path "${path}".`,
        );
      }
      if (args.drafts.isBlankRow(path, rowKey) || args.isBlank(path, phantom.columns)) {
        throw new Error(
          `GridRuntime.commitPhantomRow: phantom with rowKey "${rowKey}" at path "${path}" is blank.`,
        );
      }
      args.drafts.saved(path, rowKey);
      return args.runOperation(async () => ({ node: await write.saveDraft(rowKey) }));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  // Drafts exist only on a level that displays them: a draft on a level
  // without `allowPhantoms` would be invisible.
  function add(
    path: GridPath,
    rowKey: RowKey,
    columns: Readonly<Record<ColId, unknown>> = {},
  ): void {
    args.assertLevelLive(path);
    writesOf(path);
    if (args.schemaAt(path).options.allowPhantoms !== true) {
      throw new Error(
        `GridRuntime: drafts are unavailable at path "${path}": its level does not set allowPhantoms.`,
      );
    }
    args.addDraft(path, {
      rowKey,
      columns: Object.freeze({ ...columns }),
      state: { kind: "editing" },
    });
  }

  // Writes as typing does, through the same lifecycle write.
  function setCell(
    path: GridPath,
    rowKey: RowKey,
    colId: ColId,
    value: unknown,
  ): boolean {
    args.assertLevelLive(path);
    return args.setDraftCells(path, [{ rowKey, colId, value }]);
  }

  // Discards a draft, sending nothing. Throws when the level has no draft
  // with the key.
  function remove(path: GridPath, rowKey: RowKey): void {
    if (!args.drafts.has(path, rowKey)) {
      throw new Error(
        `GridRuntime: no draft with rowKey "${rowKey}" at path "${path}".`,
      );
    }
    args.drafts.remove(path, rowKey);
  }

  return {
    get: (path: GridPath): readonly PhantomRow[] => args.drafts.get(path),
    subscribe: (path: GridPath, listener: () => void) =>
      args.drafts.subscribe(path, listener),
    add,
    remove,
    setCell,
    commit,
  };
}
