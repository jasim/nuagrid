// Helper (lib/; page-side, no extractor cells): which rows and columns a row
// or column window may keep mounted outside its contiguous run (lib/window.ts),
// worked out from the bridge's interaction and levels. Rows: the cursor,
// editing, selection anchor and head rows, page-declared pins, tree ancestors,
// parent rows of levels holding a pin, and the row and level holding DOM focus
// (`focusHoldOf`). Columns: the cursor, editing, anchor and head columns, the
// row-selection column, and declared ones. Used as the allowed-outside list by
// extract/debug.ts, extract/core.ts, extract/structure.ts and
// extract/virtualization.ts.
//
// Consistency check, not a correctness check, for what it EXCUSES. The strict
// claims are the documented ones (README "Virtualization": the cursor, editing and anchor
// rows and columns are always mounted); `pinnedRowsMounted` and
// `pinnedColumnsMounted` demand exactly those, from their own list in
// extract/virtualization.ts. The lists built here only excuse rows and columns
// from the "one unbroken run" rules, and they follow what the grid's
// virtualizer keeps mounted beyond that set (the selection head, the row that
// holds DOM focus, the parent rows a pinned row's child levels need, and the
// stale-focus rule that a focusout with no related target does not unpin,
// row-virtualizer.ts and pinned-cells.ts). A shared mistake in that policy
// therefore passes: for example a stale focus row kept mounted after focus
// went to `<body>`. No independent oracle for it is practical: whether the
// grid should keep such a row is a policy of the virtualizer, not a documented
// guarantee, and restating only the documented pins would fail runs on
// behaviour the grid chose on purpose. Logged as closed, not fixed.
import columnsJson from "../../shared/columns.json";

const ROW_SELECTION_COLUMN = columnsJson.rowSelectionColumn;

/** The parts of a bridge level (`levels()`) the pinned rows need. */
export type PinLevel = {
  path: string;
  rows: Array<{ id: string; parentId: string | null }>;
  [extra: string]: unknown;
};

type Coord = { rowId: string; colId: string };
type PerLevel = {
  editing?: Coord | null;
  cellSelection?: { anchor: Coord; head: Coord } | null;
};

export type InteractionLike = {
  cellCursor: { path: string; rowId: string; colId: string } | null;
  rowCursor: { path: string; rowId: string } | null;
  perLevel: Record<string, unknown>;
} | null;
export type Declared = { pinnedRows?: Record<string, string[]>; pinnedColumns?: Record<string, string[]> };

/**
 * Per level path, the columns a column window must keep mounted
 * (lib/window.ts): the cursor, editing and selection anchor and head
 * columns, the row-selection column, and what the page declares. Exported
 * for extractors that check cells page-side (extract/structure.ts).
 */
export function pinnedColumnsOf(interaction: InteractionLike, columns: Record<string, string[]>, declared: Declared): Record<string, string[]> {
  const cols = new Map<string, Set<string>>();
  const pinCol = (path: string, id: string | null | undefined) => {
    if (!id) return;
    let set = cols.get(path);
    if (!set) cols.set(path, (set = new Set()));
    set.add(id);
  };
  const c = interaction?.cellCursor;
  if (c) pinCol(c.path, c.colId);
  for (const [path, raw] of Object.entries(interaction?.perLevel ?? {})) {
    const per = raw as PerLevel;
    for (const coord of [per.editing, per.cellSelection?.anchor, per.cellSelection?.head]) if (coord) pinCol(path, coord.colId);
  }
  for (const [path, ids] of Object.entries(declared.pinnedColumns ?? {})) for (const id of ids) pinCol(path, id);
  for (const [path, ids] of Object.entries(columns)) if (ids.indexOf(ROW_SELECTION_COLUMN) >= 0) pinCol(path, ROW_SELECTION_COLUMN);
  const out: Record<string, string[]> = {};
  for (const [path, set] of cols) out[path] = Array.from(set);
  return out;
}

/**
 * Per level path, the rows a row window must keep mounted (lib/window.ts):
 * the cursor, editing and selection anchor and head rows, what the page
 * declares, every tree ancestor of a pinned row, and the parent row of
 * every level that holds a pinned row.
 *
 * With `focus` (from `focusHoldOf`), also the row that holds DOM focus and
 * the parent rows of the level that holds it: the grid keeps both mounted
 * so a scroll does not drop focus to the page (r2-combine, C-4).
 */
export function pinnedRowsOf(bridgeLevels: PinLevel[], interaction: InteractionLike, declared: Declared, focus: FocusHold | null = null): Record<string, string[]> {
  const rows = new Map<string, Set<string>>();
  const pinRow = (path: string, id: string | null | undefined) => {
    if (!id) return;
    let set = rows.get(path);
    if (!set) rows.set(path, (set = new Set()));
    set.add(id);
  };
  // Levels whose parent rows are pinned although they may hold no pinned
  // row of their own (focus on a nested level's header).
  const holders = new Set<string>();
  if (focus?.rowPath && focus.rowId) pinRow(focus.rowPath, focus.rowId);
  if (focus?.levelPath) holders.add(focus.levelPath);
  const c = interaction?.cellCursor;
  if (c) pinRow(c.path, c.rowId);
  const r = interaction?.rowCursor;
  if (r) pinRow(r.path, r.rowId);
  for (const [path, raw] of Object.entries(interaction?.perLevel ?? {})) {
    const per = raw as PerLevel;
    for (const coord of [per.editing, per.cellSelection?.anchor, per.cellSelection?.head]) if (coord) pinRow(path, coord.rowId);
  }
  for (const [path, ids] of Object.entries(declared.pinnedRows ?? {})) for (const id of ids) pinRow(path, id);
  // Deepest levels first, so a child level's parent row is pinned before
  // the parent level's own tree ancestors are walked.
  const byPath = new Map(bridgeLevels.map((l) => [l.path, l]));
  const order = bridgeLevels.slice().sort((a, b) => b.path.length - a.path.length);
  for (const level of order) {
    const set = rows.get(level.path);
    if ((!set || set.size === 0) && !holders.has(level.path)) continue;
    const parentOf = new Map<string, string | null>();
    for (const row of level.rows ?? []) parentOf.set(row.id, row.parentId);
    for (const id of Array.from(set ?? [])) {
      let p = parentOf.get(id) ?? null;
      for (let guard = 0; p && guard < 1000; guard++) {
        set!.add(p);
        p = parentOf.get(p) ?? null;
      }
    }
    const parent = level.parent as { path: string; rowId: string } | null | undefined;
    if (parent && byPath.has(parent.path)) pinRow(parent.path, parent.rowId);
  }
  const out: Record<string, string[]> = {};
  for (const [path, set] of rows) out[path] = Array.from(set);
  return out;
}

/**
 * Where DOM focus is held inside a grid, as the grid tracks it: the level
 * (the nearest `data-grid-path`) and the row (the nearest row and its
 * level). Focus that moves to the page body keeps the last place (the grid
 * keeps it pinned: a focusout with no related target does not unpin);
 * focus anywhere else outside a grid clears it.
 */
export type FocusHold = { levelPath: string | null; rowPath: string | null; rowId: string | null };

const FOCUS_KEY = "__nuagridSpecFocusHold";

/** Page-side only: reads `document.activeElement` and remembers the last place per document. */
export function focusHoldOf(window: Window): FocusHold | null {
  const w = window as unknown as Record<string, FocusHold | null | undefined>;
  const doc = window.document;
  const a = doc.activeElement;
  if (!a || a === doc.body || a === doc.documentElement) return w[FOCUS_KEY] ?? null;
  const level = a.closest("[data-grid-path]");
  if (!level) {
    w[FOCUS_KEY] = null;
    return null;
  }
  const row = a.closest('[data-grid-part="row"]');
  const rowRoot = row ? row.closest("[data-grid-path]") : null;
  const hold: FocusHold = {
    levelPath: level.getAttribute("data-grid-path"),
    rowPath: rowRoot ? rowRoot.getAttribute("data-grid-path") : null,
    rowId: row && rowRoot ? row.getAttribute("data-row-id") : null,
  };
  w[FOCUS_KEY] = hold;
  return hold;
}

