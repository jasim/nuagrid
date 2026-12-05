import type {
  CellChange,
  LevelDataSource,
  LevelWrites,
} from "../data-sources/types";
import type { GridPath, RowId, RowKey, Coord } from "../types/identity";
import {
  kindOfRowId,
  phantomKeyFromDisplayedRowId,
  rowKeyOfRowId,
} from "../types/identity";
import { capabilitiesFor } from "../types/capabilities";
import type { TreeNode } from "../types/level-row";
import type { LevelSchema } from "../types/schema";
import { duplicateRowKeyError, rowKeyOfTreeNode } from "../row-identity";
import type { SavedRow } from "./drafts";

export function createMutationRuntime(args: {
  readonly assertLive: () => void;
  readonly source: (path: GridPath) => LevelDataSource | undefined;
  /** The node of a row in the level's source snapshot, and its position. */
  readonly locateNode: (
    path: GridPath,
    rowKey: RowKey,
  ) => { readonly node: TreeNode; readonly index: number } | undefined;
  readonly isWritable: (path: GridPath) => boolean;
  // Whether a draft or blank row of the level holds the key.
  readonly draftHoldsKey: (path: GridPath, rowKey: RowKey) => boolean;
  /** Whether the level holds the row, displayed or hidden by a collapse. */
  readonly holdsRow: (path: GridPath, rowId: RowId) => boolean;
  // An edit being committed for a row that left the view (`editFate`): the
  // row's last shown values, for the set's context.
  readonly offDisplay: (path: GridPath, rowId: RowId) => Readonly<Record<string, unknown>> | undefined;
  // The data row a saved draft became, when the draft's key left.
  readonly savedKeyOf: (path: GridPath, draftKey: RowKey) => RowKey | undefined;
  readonly schemaAt: (path: GridPath) => LevelSchema;
  // The lifecycle's draft write (`setPhantomCells`).
  readonly setDraftCells: (
    path: GridPath,
    cells: readonly {
      readonly rowKey: RowKey;
      readonly colId: Coord["colId"];
      readonly value: unknown;
    }[],
  ) => boolean;
  // Whether the level has a draft with the key.
  readonly hasDraft: (path: GridPath, rowKey: RowKey) => boolean;
}) {
  /** Resolves one current source and proves that its row identity is writable. */
  function requireWritable(path: GridPath): {
    source: LevelDataSource;
    write: LevelWrites;
  } {
    args.assertLive();
    const source = args.source(path);
    if (!source) {
      throw new Error(
        `GridRuntime: no source has been resolved for path "${path}". Expand the parent row first.`,
      );
    }
    if (!source.write) {
      throw new Error(
        `GridRuntime: source for path "${path}" is readonly — writeCell/applyChanges/createRow/removeRow are not available.`,
      );
    }
    if (!args.isWritable(path)) {
      throw new Error(
        `GridRuntime: source for path "${path}" has invalid row identity and cannot be mutated.`,
      );
    }
    return { source, write: source.write };
  }

  /**
   * Where a write to a cell of `rowId` goes, read from the row kind's
   * `writeTo`. Throws when the level does not hold the row, or when the row
   * has nowhere to write (a rollup, opening, closing, subtotal or footer row).
   */
  function routeWrite(
    operation: string,
    path: GridPath,
    rowId: RowId,
  ):
    | { readonly to: "source"; readonly rowKey: RowKey; readonly row?: Readonly<Record<string, unknown>> }
    | { readonly to: "draft"; readonly rowKey: RowKey } {
    let row: Readonly<Record<string, unknown>> | undefined;
    if (!args.holdsRow(path, rowId)) {
      row = args.offDisplay(path, rowId);
      if (!row) throw new Error(`${operation}: no row "${rowId}" at path "${path}".`);
    }
    const kind = kindOfRowId(rowId);
    const writeTo = capabilitiesFor(kind).writeTo;
    switch (writeTo) {
      case "source":
        return { to: "source", rowKey: rowKeyOfRowId(rowId), ...(row ? { row } : {}) };
      case "draft": {
        const rowKey = phantomKeyFromDisplayedRowId(rowId);
        if (!rowKey) {
          throw new Error(`${operation}: malformed phantom row id "${rowId}".`);
        }
        // A draft whose insert was answered is a data row now: the edit is a
        // set on the saved row.
        if (!args.hasDraft(path, rowKey)) {
          // Under its saved key, or its own when the server kept it.
          const saved =
            args.savedKeyOf(path, rowKey) ??
            (args.locateNode(path, rowKey) ? rowKey : undefined);
          if (saved !== undefined) return { to: "source", rowKey: saved, ...(row ? { row } : {}) };
        }
        return { to: "draft", rowKey };
      }
      case null:
        throw new Error(
          `${operation}: row "${rowId}" is ${kind}, not editable data.`,
        );
    }
  }

  /**
   * Writes one cell of a row the level holds: a displayed row, or one hidden
   * under a collapsed tree row. A data row's cell is a set in the source's
   * log; a draft's goes through `setPhantomCells`, and a draft whose insert
   * was answered is its saved row, so the edit is a set on that row. Returns
   * true. Writing a draft does not need a writable source, only saving it
   * does.
   */
  function writeCell(path: GridPath, coord: Coord, value: unknown): boolean {
    const route = routeWrite("GridRuntime.writeCell", path, coord.rowId);
    if (route.to === "draft") {
      return args.setDraftCells(path, [
        { rowKey: route.rowKey, colId: coord.colId, value },
      ]);
    }
    const { write } = requireWritable(path);
    write.edit([
      {
        rowKey: route.rowKey,
        colId: coord.colId,
        value,
        ...(route.row ? { row: route.row } : {}),
      },
    ]);
    return true;
  }

  /**
   * Writes several cells of rows the level holds. Every cell is routed before
   * any is written, so a cell with nowhere to write throws with nothing
   * changed. Source cells go to the log as one input (`applyChanges`); draft
   * cells go to the drafts as one change (`setPhantomCells`). A source that
   * is not writable is refused before anything is written when any cell goes
   * to it, or when there are no cells at all.
   */
  function writeCells(
    path: GridPath,
    cells: readonly { readonly coord: Coord; readonly value: unknown }[],
  ): void {
    const draftCells: { rowKey: RowKey; colId: Coord["colId"]; value: unknown }[] =
      [];
    const changes: CellChange[] = [];
    for (const { coord, value } of cells) {
      const route = routeWrite("GridRuntime.writeCells", path, coord.rowId);
      const cell = { rowKey: route.rowKey, colId: coord.colId, value };
      if (route.to === "draft") draftCells.push(cell);
      else changes.push(cell);
    }
    if (changes.length > 0 || cells.length === 0) requireWritable(path);
    if (draftCells.length > 0) args.setDraftCells(path, draftCells);
    if (changes.length > 0) applyChanges(path, changes);
  }

  // Sets cells of rows the level shows, as one input: each a set, queued at
  // the back.
  function applyChanges(path: GridPath, changes: readonly CellChange[]): void {
    const { write } = requireWritable(path);
    write.edit(changes);
  }

  // A host's new row is the user's action of the same kind: a draft the
  // host adds, saved at once. Resolves once its insert is answered.
  async function createRow(path: GridPath, node: TreeNode): Promise<SavedRow> {
    const { write } = requireWritable(path);
    assertCreateNode(path, node, "GridRuntime.createRow");
    write.addDraft(node, { hostAdded: true });
    return { node: await write.saveDraft(node.rowKey) };
  }

  // A new data row's key is free at its level: no loaded row holds it, and
  // no draft (a draft and a data row never share a key; runtime README,
  // "Writes and drafts"), save the draft whose save it is.
  function assertCreateNode(
    path: GridPath,
    node: TreeNode,
    operation: string,
  ): void {
    const schema = args.schemaAt(path);
    if (node.levelName !== schema.name) {
      throw new Error(
        `${operation}: node levelName "${node.levelName}" does not match level "${schema.name}".`,
      );
    }
    // Both callers checked that the level is writable, so the registry's
    // membership is the snapshot's and answers whether the key is taken.
    const rowKey = rowKeyOfTreeNode(node, operation);
    if (args.locateNode(path, rowKey)) {
      throw duplicateRowKeyError(operation, rowKey);
    }
    if (args.draftHoldsKey(path, rowKey)) {
      throw new Error(
        `${operation}: rowKey "${rowKey}" at path "${path}" is a draft's key.`,
      );
    }
  }

  return {
    requireWritable,
    writeCell,
    writeCells,
    applyChanges,
    createRow,
  };
}

// Source write boundary.
//
// Application writes pass through this module so row identity, row kind, and
// source capabilities are checked in one place. A write to a data row is a
// set in the data source's log, shown at once; a write to a draft changes the
// draft. The host hears of a write once it is saved or needs the user
// (`saved`, `failed`), not when it is made.
