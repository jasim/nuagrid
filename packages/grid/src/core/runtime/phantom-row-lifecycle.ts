import type {
  CellCursor,
  ColId,
  GridPath,
  RowId,
  RowKey,
} from "../types/identity";
import {
  makeLevelRowId,
  makeRowId,
  phantomKeyFromDisplayedRowId,
} from "../types/identity";
import type { LevelDataSource } from "../data-sources/types";
import type { LevelSchema } from "../types/schema";
import type { GridEvents } from "./emitter";
import { isEmptyCellValue } from "../types/level-row";
import type { DraftCellWrite, DraftRows } from "./draft-rows";
import { defaultRowKey } from "./row-keys";
import type {
  PhantomRow,
  PhantomRowsConfig,
  TreeNode,
} from "../types/level-row";
import { treeParentKey } from "../types/tree";

export type PhantomRowLifecycle = {
  // Empty writable levels should still offer a place to add the first row.
  readonly ensureBlankForEmptyPath: (path: GridPath) => PhantomRow | null;
  // A blank add-row belongs only where a new row can be appended right now.
  readonly reconcileBlankAppendPhantoms: (path: GridPath) => void;
  // A level that just registered: its first blank row, and its blank rows
  // checked against its first rows. A source ready at once publishes no
  // change to run them.
  readonly levelRegistered: (path: GridPath) => void;
  // A draft the grid has not sent never shares a key with a loaded row. Run
  // on every snapshot that can bring new keys: a blank row or an unsent
  // draft whose key a loaded row holds moves to a fresh key. A key collision
  // comes only from a `makeRowKey` that breaks the keys-are-unique
  // obligation.
  readonly reconcileDraftKeysWithLoadedRows: (path: GridPath) => void;
  // Whether a draft or a blank row holds `rowKey` at the level.
  readonly draftHoldsKey: (path: GridPath, rowKey: RowKey) => boolean;
  // Moving past the final cell should land on a reusable add-row when
  // allowed. `colId` is the landing column, already resolved by the caller.
  readonly boundaryCellTarget: (
    path: GridPath,
    colId: ColId,
  ) => CellCursor | null;
  // Row-list navigation gets the same add-row behavior without a column.
  readonly boundaryRowTarget: (
    path: GridPath,
  ) => { path: GridPath; rowId: RowId } | null;
  // Leaving a filled add-row saves it as an application row; the cell cursor
  // and the row cursor leave a draft alike. Runs after the runtime saved any
  // edit the cursor leaves, so the blank check sees the value that was being
  // typed.
  readonly leaveDraft: (
    previous: { path: GridPath; rowId: RowId } | null,
    next: { path: GridPath; rowId: RowId } | null,
  ) => void;
  // Writes draft cells as one change: every draft write (typing, paste, a
  // host `drafts.setCell`) comes here. Throws, writing nothing, when the
  // level has no draft with one of the keys. Every draft takes edits: one
  // whose insert is out takes them as sets queued behind it. A draft this
  // change empties is judged once the whole change is written, as leaving it
  // would be, unless the cursor is on it.
  readonly setPhantomCells: (
    path: GridPath,
    cells: readonly DraftCellWrite[],
  ) => boolean;
  // Whether a draft at `path` holds nothing. Apps decide what "blank" means
  // for their own columns (`PhantomRowsConfig.isBlank`); in a tree level the
  // parent-key field is ignored, so a child draft nobody typed into is still
  // blank.
  readonly isBlankDraft: (
    path: GridPath,
    columns: Readonly<Record<ColId, unknown>>,
  ) => boolean;
  // A key for a new draft at `path`: the host's `makeRowKey`, checked only
  // when the draft is added, or the grid's default key (runtime README,
  // "Writes and drafts").
  readonly nextDraftRowKey: (path: GridPath) => RowKey;
  // Adds a draft the host asked for. The blank entry row stays the last row
  // of its level (owner ruling 29), so moving past the end always moves
  // down: the draft goes just above it. Throws, adding nothing, when the key
  // is taken (`addPhantom`).
  readonly addDraft: (path: GridPath, phantom: PhantomRow) => void;
};

export type { DraftCellWrite };

export type PhantomRowLifecycleDeps = {
  readonly config: PhantomRowsConfig | undefined;
  readonly getSource: (path: GridPath) => LevelDataSource | undefined;
  readonly schemaAt: (path: GridPath) => LevelSchema;
  readonly drafts: DraftRows;
  // The source registry's lookup of a loaded row by key.
  readonly locateNode: (
    path: GridPath,
    rowKey: RowKey,
  ) => { readonly node: TreeNode; readonly index: number } | undefined;
  readonly commitPhantomRow: (path: GridPath, rowKey: RowKey) => void;
  // What the draft holds on screen: its columns, with the value an editor
  // open on it last reported in that editor's cell.
  readonly shownColumns: (
    path: GridPath,
    row: PhantomRow,
  ) => Readonly<Record<ColId, unknown>>;
  // Whether the cell or row cursor is on the draft.
  readonly isCursorOn: (path: GridPath, rowKey: RowKey) => boolean;
  // Runs `run` behind the inputs queued so far (`Mailbox.behindQueued`): a
  // step that reads what its own write did waits for the write's publish.
  readonly behindQueued: <T>(run: () => T) => T;
  // Commits an editor open on the draft, with the value it last reported.
  readonly commitOpenEdit: (path: GridPath, rowKey: RowKey) => void;
  // Moves a cell or row cursor on the draft to the displayed row `rowId`;
  // does nothing when the cursor is elsewhere or `rowId` is not displayed.
  readonly moveCursorOffDraft: (
    path: GridPath,
    draftKey: RowKey,
    rowId: RowId,
  ) => void;
  readonly emit: <E extends keyof GridEvents>(
    event: E,
    payload: GridEvents[E],
  ) => void;
};

// Drafts of a tree level that name a parent are children added under a row.
// They are not the level's append row: blank-row reuse and append eligibility
// ignore them, and leaving one blank removes it.
function treeParentKeyOf(
  schema: LevelSchema,
  columns: Readonly<Record<ColId, unknown>>,
): RowKey | null {
  return schema.tree
    ? treeParentKey(columns[schema.tree.parentKeyField])
    : null;
}

export function createPhantomRowLifecycle(
  deps: PhantomRowLifecycleDeps,
): PhantomRowLifecycle {
  const config = deps.config;
  const lifecycleEnabled = config !== undefined && config !== false;
  const isBlank =
    config === false || config === undefined
      ? defaultIsBlank
      : (config.isBlank ?? defaultIsBlank);
  const getPhantoms = (path: GridPath) => deps.drafts.get(path);

  // Whether a blank add-row belongs in the level now: it is ready and a row
  // can be appended to the loaded rows. Append eligibility is a source/write
  // decision. A table source can answer from one-based page and total-count
  // state, while a local source can answer from its private window. The
  // lifecycle only needs the boolean.
  function appendsNow(path: GridPath): boolean {
    const source = deps.getSource(path);
    if (!source?.write) return false;
    if (source.state().status !== "ready") return false;
    return source.write.canAppendRow?.() === true;
  }

  // Whether blank append drafts may stay in the level. With the lifecycle
  // configured they belong only where a row can be appended now; without it,
  // or before the level has a source, nothing removes them for that reason.
  function blankAppendDraftsMayStay(path: GridPath): boolean {
    if (!lifecycleEnabled) return true;
    if (!deps.getSource(path)) return true;
    return appendsNow(path);
  }

  function eligible(path: GridPath): boolean {
    if (!lifecycleEnabled) return false;
    if (!appendsNow(path)) return false;
    return deps.schemaAt(path).options.allowPhantoms === true;
  }

  function isBlankDraft(
    path: GridPath,
    columns: Readonly<Record<ColId, unknown>>,
  ): boolean {
    const tree = deps.schemaAt(path).tree;
    if (!tree || !(tree.parentKeyField in columns)) return isBlank(columns);
    const rest = { ...columns };
    delete rest[tree.parentKeyField];
    return isBlank(rest);
  }

  function isAppendDraft(path: GridPath, row: PhantomRow): boolean {
    return treeParentKeyOf(deps.schemaAt(path), row.columns) === null;
  }

  // The grid's own add-row: an append draft in editing state that nobody
  // has typed into.
  function isBlankAppendDraft(path: GridPath, row: PhantomRow): boolean {
    return (
      row.state.kind === "editing" &&
      isAppendDraft(path, row) &&
      isBlankDraft(path, row.columns)
    );
  }

  // The entry row's place: the level's last append draft (owner ruling 29).
  function lastAppendDraft(path: GridPath): PhantomRow | null {
    const rows = getPhantoms(path);
    for (let i = rows.length - 1; i >= 0; i--) {
      if (isAppendDraft(path, rows[i])) return rows[i];
    }
    return null;
  }

  // The level's blank entry row: its last append draft, when that is blank.
  // A blank draft above other drafts (one emptied by hand, or one the host
  // added) is not reused: moving past the end must not move the cursor up to
  // it.
  function trailingBlankAppendDraft(path: GridPath): PhantomRow | null {
    const last = lastAppendDraft(path);
    return last && isBlankAppendDraft(path, last) ? last : null;
  }

  // The level's keys a draft or a blank row holds.
  function draftHoldsKey(path: GridPath, rowKey: RowKey): boolean {
    return deps.drafts.has(path, rowKey);
  }

  // A key is taken at a level when a draft (`draftHoldsKey`) or a loaded row
  // holds it. A row the level has not loaded is not known here; one that
  // loads later is met by `reconcileDraftKeysWithLoadedRows`.
  function isTaken(path: GridPath, rowKey: RowKey): boolean {
    return (
      draftHoldsKey(path, rowKey) || deps.locateNode(path, rowKey) !== undefined
    );
  }

  // Every blank row and draft the runtime makes joins the level here, and
  // never under a taken key: the level would show a draft beside a row of
  // its key, or two drafts of one key.
  function assertFree(path: GridPath, rowKey: RowKey): void {
    if (isTaken(path, rowKey)) {
      throw new Error(
        `GridRuntime: draft rowKey "${rowKey}" at path "${path}" is taken: a loaded row or a draft holds it.`,
      );
    }
  }

  function addPhantom(
    path: GridPath,
    phantom: PhantomRow,
    before: RowKey | null,
  ): void {
    assertFree(path, phantom.rowKey);
    deps.drafts.addBlank(path, phantom, before);
  }

  // A draft the host adds is in the log from the call. It shows after the
  // level's drafts, just above the entry row (owner ruling 29).
  function addDraft(path: GridPath, phantom: PhantomRow): void {
    assertFree(path, phantom.rowKey);
    deps.drafts.addHosted(path, phantom);
  }

  // A key collision: a loaded row holds the key of a blank row, shown, or of
  // a draft the grid has not sent, hidden under it (`PhantomRow.keyTaken`).
  function collides(path: GridPath, draft: PhantomRow): boolean {
    if (draft.state.kind !== "editing") return false;
    return (
      draft.keyTaken === true ||
      deps.locateNode(path, draft.rowKey) !== undefined
    );
  }

  // The one place a draft or a blank row changes key, when a loaded row holds
  // its key: it goes, with its values, to a fresh key just above `before`, as
  // a blank row; a cursor on it follows, the old key leaves (a draft is
  // discarded), and the host is told (`phantomRowKeyMoved`). A draft's values
  // on screen, an open editor's text among them, are written into the moved
  // row, which makes it a draft in the log again.
  function moveDraftToFreshKey(
    path: GridPath,
    draft: PhantomRow,
    before: RowKey | null,
  ): void {
    const freshKey = makeRowKey(path);
    const isDraft = !deps.drafts.isBlankRow(path, draft.rowKey);
    const columns = isDraft ? deps.shownColumns(path, draft) : draft.columns;
    addPhantom(path, { rowKey: freshKey, columns, state: draft.state }, before);
    deps.moveCursorOffDraft(
      path,
      draft.rowKey,
      makeLevelRowId(path, "phantom", freshKey),
    );
    deps.drafts.remove(path, draft.rowKey);
    if (isDraft) {
      deps.drafts.setCells(
        path,
        Object.entries(columns).map(([colId, value]) => ({
          rowKey: freshKey,
          colId,
          value,
        })),
      );
    }
    deps.emit("phantomRowKeyMoved", { path, from: draft.rowKey, to: freshKey });
  }

  function ensureBlankPhantom(path: GridPath): PhantomRow | null {
    reconcileBlankAppendPhantoms(path);
    if (!eligible(path)) return null;
    const existing = trailingBlankAppendDraft(path);
    if (existing) return existing;
    const rowKey = makeRowKey(path);
    const phantom: PhantomRow = {
      rowKey,
      columns: {},
      state: { kind: "editing" },
    };
    addPhantom(path, phantom, null);
    return phantom;
  }

  // The host's `makeRowKey` when configured, told which keys are taken
  // (`isTaken`). Otherwise a UUIDv7, unique across clients (the adapter's
  // keys-are-unique obligation).
  function makeRowKey(path: GridPath): RowKey {
    if (config !== false && config !== undefined && config.makeRowKey) {
      return config.makeRowKey({
        path,
        existing: getPhantoms(path),
        isTaken: (rowKey) => isTaken(path, rowKey),
      });
    }
    let key = defaultRowKey(path);
    while (isTaken(path, key)) key = defaultRowKey(path);
    return key;
  }

  function levelRegistered(path: GridPath): void {
    ensureBlankForEmptyPath(path);
    reconcileDraftKeysWithLoadedRows(path);
  }

  function ensureBlankForEmptyPath(path: GridPath): PhantomRow | null {
    const source = deps.getSource(path);
    if (!source) return null;
    const state = source.state();
    reconcileBlankAppendPhantoms(path);
    if (state.status !== "ready") return null;
    if (state.snapshot.nodes.length !== 0) return null;
    return ensureBlankPhantom(path);
  }

  function reconcileBlankAppendPhantoms(path: GridPath): void {
    if (blankAppendDraftsMayStay(path)) return;
    // Only remove blank editing rows. A filled row is user input and should be
    // saved or failed through the normal leave-and-commit path, not deleted
    // because the surrounding source moved out of append position. Text typed
    // into an editor open on the draft is user input too: the draft, the edit
    // and the cursor on it stay, as through a refresh a sort starts.
    for (const phantom of getPhantoms(path)) {
      if (
        deps.drafts.isBlankRow(path, phantom.rowKey) &&
        isBlankAppendDraft(path, phantom) &&
        isBlankDraft(path, deps.shownColumns(path, phantom))
      ) {
        deps.drafts.remove(path, phantom.rowKey);
      }
    }
  }

  // A snapshot can bring a key a blank row or an unsent draft holds. They
  // never share a key with a loaded row, so the row moves to a fresh key with
  // its values (`moveDraftToFreshKey`).
  function reconcileDraftKeysWithLoadedRows(path: GridPath): void {
    for (const draft of getPhantoms(path)) {
      const rowKey = draft.rowKey;
      if (!collides(path, draft)) continue;
      const drafts = getPhantoms(path);
      const index = drafts.findIndex((row) => row.rowKey === rowKey);
      if (index < 0) continue;
      moveDraftToFreshKey(path, drafts[index], drafts[index + 1]?.rowKey ?? null);
    }
  }

  // Whether a blank draft the cursor has left (or that a write emptied while
  // the cursor was elsewhere) stays. Only the level's blank entry row does
  // (owner ruling 29): the last append draft, while blank append drafts may
  // stay. An untouched child draft was an abandoned "add child"; it goes.
  function keepsBlankDraft(path: GridPath, row: PhantomRow): boolean {
    if (!isAppendDraft(path, row)) return false;
    if (!blankAppendDraftsMayStay(path)) return false;
    return lastAppendDraft(path)?.rowKey === row.rowKey;
  }

  function boundaryCellTarget(path: GridPath, colId: ColId): CellCursor | null {
    const phantom = ensureBlankPhantom(path);
    if (!phantom) return null;
    return {
      path,
      rowId: makeLevelRowId(path, "phantom", phantom.rowKey),
      colId,
    };
  }

  function boundaryRowTarget(
    path: GridPath,
  ): { path: GridPath; rowId: RowId } | null {
    const phantom = ensureBlankPhantom(path);
    if (!phantom) return null;
    return {
      path,
      rowId: makeLevelRowId(path, "phantom", phantom.rowKey),
    };
  }

  function leaveDraft(
    previous: { path: GridPath; rowId: RowId } | null,
    next: { path: GridPath; rowId: RowId } | null,
  ): void {
    if (!previous) return;
    if (next?.path === previous.path && next.rowId === previous.rowId) return;
    const phantomKey = phantomKeyFromDisplayedRowId(previous.rowId);
    if (!phantomKey) return;
    const current = getPhantoms(previous.path).find(
      (row) => row.rowKey === phantomKey,
    );
    if (!current) return;
    // A draft whose insert is out, or in doubt, is saved only by an explicit
    // save. A refused one is saved again once the user edited it.
    if (current.state.kind === "failed") {
      if (deps.drafts.editedSinceRefusal(previous.path, phantomKey))
        deps.commitPhantomRow(previous.path, phantomKey);
      return;
    }
    if (current.state.kind !== "editing") return;
    // A loaded row holds the draft's key: it is moving to a fresh key
    // (`moveDraftToFreshKey`), and the cursor leaves it for the moved row.
    if (collides(previous.path, current)) return;
    if (isBlankDraft(previous.path, current.columns)) {
      if (!keepsBlankDraft(previous.path, current)) {
        deps.drafts.remove(previous.path, phantomKey);
      } else if (!deps.drafts.isBlankRow(previous.path, phantomKey)) {
        // A draft the user emptied that stays as the entry row leaves the
        // log, and is the grid's blank row again.
        deps.drafts.demote(previous.path, phantomKey);
      }
      return;
    }
    deps.commitPhantomRow(previous.path, phantomKey);
  }

  function setPhantomCells(
    path: GridPath,
    cells: readonly DraftCellWrite[],
  ): boolean {
    // Every key is checked before anything is written.
    const before = new Map<RowKey, PhantomRow>();
    for (const cell of cells) {
      const row = getPhantoms(path).find((item) => item.rowKey === cell.rowKey);
      if (!row) {
        throw new Error(
          `GridRuntime: no draft with rowKey "${cell.rowKey}" at path "${path}".`,
        );
      }
      before.set(cell.rowKey, row);
    }
    deps.drafts.setCells(path, cells);

    // A draft this change emptied, with the cursor elsewhere, is judged now,
    // as leaving it would be, against the drafts the write left; one under
    // the cursor is judged when the cursor leaves.
    deps.behindQueued(() => dropDraftsEmptied(path, before));
    return true;
  }

  function dropDraftsEmptied(
    path: GridPath,
    before: ReadonlyMap<RowKey, PhantomRow>,
  ): void {
    for (const [rowKey, prior] of before) {
      const row = getPhantoms(path).find((item) => item.rowKey === rowKey);
      if (!row || row.state.kind !== "editing") continue;
      if (isBlankDraft(path, deps.shownColumns(path, prior))) continue;
      if (!isBlankDraft(path, deps.shownColumns(path, row))) continue;
      if (deps.isCursorOn(path, rowKey)) continue;
      if (keepsBlankDraft(path, row)) {
        if (!deps.drafts.isBlankRow(path, rowKey)) deps.drafts.demote(path, rowKey);
        continue;
      }
      deps.drafts.remove(path, rowKey);
    }
  }

  return {
    ensureBlankForEmptyPath,
    reconcileBlankAppendPhantoms,
    levelRegistered,
    reconcileDraftKeysWithLoadedRows,
    draftHoldsKey,
    boundaryCellTarget,
    boundaryRowTarget,
    leaveDraft,
    setPhantomCells,
    isBlankDraft,
    nextDraftRowKey: makeRowKey,
    addDraft,
  };
}

export function defaultIsBlank(
  columns: Readonly<Record<ColId, unknown>>,
): boolean {
  return Object.values(columns).every(isEmptyCellValue);
}
