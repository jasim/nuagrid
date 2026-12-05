// The drafts a level shows. A draft is an insert in the data source's log
// (`../sync`), and the level's snapshot carries it (`LevelSnapshot.drafts`),
// so a new row is never tracked in two places. The runtime keeps only the
// rows it offers for entry: the blank entry row, and a blank child row a
// tree level offers under a row. They belong to the runtime until a value is
// written into them, which makes them drafts in the log; one that goes loses
// nothing.
//
// `get` is a level's drafts, in the order they were made, then its blank
// rows, the entry row last. Writes go to the log through the level's
// `write`: a value written into a blank row makes a draft, a value written
// into a draft edits it, and removing a draft discards it.

import type { LevelSourceState, LevelWrites } from "../data-sources/types";
import { createObserverList, type ObserverList } from "../observer-notification";
import type { ColId, GridPath, RowKey } from "../types/identity";
import { isEmptyCellValue, type PhantomRow } from "../types/level-row";

export type DraftCellWrite = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
};

export type DraftRows = {
  readonly get: (path: GridPath) => readonly PhantomRow[];
  readonly subscribe: (path: GridPath, fn: () => void) => () => void;
  // A blank row the grid offers, just above `before`, or last.
  readonly addBlank: (path: GridPath, row: PhantomRow, before: RowKey | null) => void;
  // A draft the host adds: in the log from the call, blank or not.
  readonly addHosted: (path: GridPath, row: PhantomRow) => void;
  // Writes cells of drafts and blank rows, as one change per level.
  readonly setCells: (path: GridPath, cells: readonly DraftCellWrite[]) => void;
  // Drops a blank row, or discards a draft.
  readonly remove: (path: GridPath, rowKey: RowKey) => void;
  // Whether the row is a blank row the grid holds, not yet in the log.
  readonly isBlankRow: (path: GridPath, rowKey: RowKey) => boolean;
  // Whether the level has a draft or blank row with the key.
  readonly has: (path: GridPath, rowKey: RowKey) => boolean;
  // A draft the user emptied that stays as the entry row: it leaves the log
  // and is a blank row again, last.
  readonly demote: (path: GridPath, rowKey: RowKey) => void;
  // Whether the user edited a refused draft since it was refused, and
  // forgetting that once it is saved again.
  readonly editedSinceRefusal: (path: GridPath, rowKey: RowKey) => boolean;
  readonly saved: (path: GridPath, rowKey: RowKey) => void;
  // The level's source published: its drafts may have changed.
  readonly sourceChanged: (path: GridPath) => void;
  readonly disposePath: (path: GridPath) => void;
  readonly dispose: () => void;
};

export function createDraftRows(args: {
  readonly sourceState: (path: GridPath) => LevelSourceState | undefined;
  readonly writes: (path: GridPath) => LevelWrites | undefined;
  readonly levelName: (path: GridPath) => string;
  // Puts an input on the runtime's queue (`Mailbox.post`).
  readonly post: (input: () => void) => void;
  readonly onObserverError?: (error: unknown) => void;
}): DraftRows {
  const blanks = new Map<GridPath, readonly PhantomRow[]>();
  const listeners = new Map<GridPath, ObserverList<[]>>();
  const edited = new Set<string>();
  const editKey = (path: GridPath, rowKey: RowKey) => JSON.stringify([path, rowKey]);
  const cached = new Map<
    GridPath,
    { logged: readonly PhantomRow[] | undefined; local: readonly PhantomRow[] | undefined; rows: readonly PhantomRow[] }
  >();
  let disposed = false;

  const EMPTY: readonly PhantomRow[] = Object.freeze([]);

  function logged(path: GridPath): readonly PhantomRow[] | undefined {
    return args.sourceState(path)?.snapshot.drafts;
  }

  function get(path: GridPath): readonly PhantomRow[] {
    const l = logged(path);
    const local = blanks.get(path);
    const c = cached.get(path);
    if (c && c.logged === l && c.local === local) return c.rows;
    const lk = new Set((l ?? []).map((r) => r.rowKey));
    // A blank row whose key the log now holds was written into.
    const rest = (local ?? []).filter((r) => !lk.has(r.rowKey));
    const rows = !l?.length && !rest.length ? EMPTY : Object.freeze([...(l ?? []), ...rest]);
    cached.set(path, { logged: l, local, rows });
    return rows;
  }

  function notify(path: GridPath): void {
    if (disposed) return;
    listeners.get(path)?.notify();
  }

  function setBlanks(path: GridPath, rows: readonly PhantomRow[]): void {
    if (rows.length === 0) blanks.delete(path);
    else blanks.set(path, Object.freeze(rows));
    notify(path);
  }

  function requireWrites(path: GridPath): LevelWrites {
    const w = args.writes(path);
    if (!w) throw new Error(`GridRuntime: drafts are unavailable for readonly path "${path}".`);
    return w;
  }

  function isLogged(path: GridPath, rowKey: RowKey): boolean {
    return (logged(path) ?? []).some((r) => r.rowKey === rowKey);
  }

  return {
    get,
    subscribe(path, fn) {
      let list = listeners.get(path);
      if (!list) listeners.set(path, (list = createObserverList<[]>(args.onObserverError)));
      return list.subscribe(fn);
    },
    addBlank(path, row, before) {
      const rows = [...(blanks.get(path) ?? [])];
      const at = before === null ? -1 : rows.findIndex((r) => r.rowKey === before);
      if (before !== null && at < 0 && !isLogged(path, before))
        throw new Error(`GridRuntime: no draft keyed "${before}" at path "${path}".`);
      rows.splice(at < 0 ? (before === null ? rows.length : 0) : at, 0, Object.freeze<PhantomRow>({ ...row, state: { kind: "editing" } }));
      setBlanks(path, rows);
    },
    addHosted(path, row) {
      requireWrites(path).addDraft(
        { rowKey: row.rowKey, levelName: args.levelName(path), columns: Object.freeze({ ...row.columns }) },
        { hostAdded: true },
      );
    },
    setCells(path, cells) {
      const local = blanks.get(path) ?? [];
      const toLog: DraftCellWrite[] = [];
      let nextLocal: PhantomRow[] | null = null;
      const made: PhantomRow[] = [];
      for (const cell of cells) {
        const at = (nextLocal ?? local).findIndex((r) => r.rowKey === cell.rowKey);
        if (at < 0) {
          toLog.push(cell);
          continue;
        }
        nextLocal ??= [...local];
        const row = nextLocal[at];
        const columns = Object.freeze({ ...row.columns, [cell.colId]: cell.value });
        if (isEmptyCellValue(cell.value) && Object.values(columns).every(isEmptyCellValue)) {
          nextLocal[at] = Object.freeze({ ...row, columns });
          continue;
        }
        // A value written into a blank row makes it a draft in the log.
        nextLocal.splice(at, 1);
        made.push(Object.freeze({ ...row, columns }));
      }
      const w = made.length || toLog.length ? requireWrites(path) : undefined;
      for (const c of toLog)
        if ((logged(path) ?? []).some((r) => r.rowKey === c.rowKey && r.state.kind === "failed"))
          edited.add(editKey(path, c.rowKey));
      for (const row of made)
        w!.addDraft({ rowKey: row.rowKey, levelName: args.levelName(path), columns: row.columns });
      // A later cell of a row made in this change is an edit of its draft.
      if (toLog.length) w!.edit(toLog.map((c) => ({ rowKey: c.rowKey, colId: c.colId, value: c.value })));
      if (!nextLocal) return;
      // A blank row written into leaves once the log shows its draft, so the
      // level shows the row throughout (`get` shows the log's draft over it).
      const rows = nextLocal;
      if (made.length) args.post(() => setBlanks(path, rows));
      else setBlanks(path, rows);
    },
    remove(path, rowKey) {
      const local = blanks.get(path) ?? [];
      if (local.some((r) => r.rowKey === rowKey)) {
        setBlanks(
          path,
          local.filter((r) => r.rowKey !== rowKey),
        );
        return;
      }
      if (!isLogged(path, rowKey))
        throw new Error(`GridRuntime: no draft with rowKey "${rowKey}" at path "${path}".`);
      requireWrites(path).discardDraft(rowKey);
    },
    isBlankRow(path, rowKey) {
      return (blanks.get(path) ?? []).some((r) => r.rowKey === rowKey) && !isLogged(path, rowKey);
    },
    has(path, rowKey) {
      return get(path).some((r) => r.rowKey === rowKey);
    },
    demote(path, rowKey) {
      const row = (logged(path) ?? []).find((r) => r.rowKey === rowKey);
      if (!row) return;
      requireWrites(path).discardDraft(rowKey);
      setBlanks(path, [...(blanks.get(path) ?? []), Object.freeze<PhantomRow>({ rowKey, columns: row.columns, state: { kind: "editing" } })]);
    },
    editedSinceRefusal(path, rowKey) {
      return edited.has(editKey(path, rowKey));
    },
    saved(path, rowKey) {
      edited.delete(editKey(path, rowKey));
    },
    sourceChanged(path) {
      const before = cached.get(path)?.rows;
      if (get(path) !== before) notify(path);
    },
    disposePath(path) {
      blanks.delete(path);
      cached.delete(path);
      listeners.get(path)?.clear();
      listeners.delete(path);
    },
    dispose() {
      disposed = true;
      blanks.clear();
      cached.clear();
      for (const l of listeners.values()) l.clear();
      listeners.clear();
    },
  };
}
