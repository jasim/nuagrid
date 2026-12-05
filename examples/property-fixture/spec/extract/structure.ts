// Reader for the basic sanity rules (spec/properties/structure.ts): cursor
// and editor counts, focus, duplicate and incomplete rows, empty and loading
// states. Computed in the page in one cell and returned as counts and short
// offender lists, because every JSON value sent back costs speed.
//
// Scoping rules: a root is
// `[data-grid-part="root"]`, a cell `[data-grid-part="cell"]`; per-level
// queries keep only elements whose closest root is that level's root; the
// status band and the empty state are siblings of their root and are paired
// with it by `data-grid-path`.
//
// Column order. In a tabular level the header and each row mount a window of
// the level's column order (README, "Windowed rules", lib/window.ts). The
// expected order is the one the fixture built the level with, not the grid's
// own report of it: the test page's column plan (`__nuagridFixtureColumns`,
// set by src/schema.ts `buildSchema`, keyed by level name, the last
// dot-separated segment of the level path), which holds the row-selection
// checkbox column under the presets that store row selection. With no column
// window declared the window is the whole order, so the header and every row
// must equal it; with one, one contiguous run plus the pinned columns (the
// bridge's pinned list, lib/pinned.ts, is the one thing still read from the
// bridge here). In cards, which have no header, and on a page without the
// plan, the first row seen (or the first header) is the reference.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, cellsOfRow, colIdOf, levelRoots, ownedBy, pathOf, rootOf } from "../lib/dom.ts";
import { levelRows } from "./core.ts";
import { isFixtureTestId } from "../lib/control-names.ts";
import { pinnedColumnsOf } from "../lib/pinned.ts";
import { windowOffence } from "../lib/window.ts";

type ColumnBridge = {
  columns?(): Record<string, string[]>;
  windowing?(): { rows: boolean; columns: boolean; pinnedColumns?: Record<string, string[]> };
  interaction(): { cellCursor: { path: string; rowId: string; colId: string } | null; rowCursor: { path: string; rowId: string } | null; perLevel: Record<string, unknown> };
};

function bridgeOf(window: Window): ColumnBridge | null {
  return (window as unknown as { __nuagridDebug?: ColumnBridge }).__nuagridDebug ?? null;
}

const MAX_LIST = 10;

export type FocusPlace = "body" | "root" | "editor" | "popup" | "band" | "fixture" | "other";

export type Structure = {
  ready: boolean;
  /** The scenario uses a row-list preset (no cell cursor; Tab is the browser's). */
  rowList: boolean;
  /** Cells with status `focus` / `editing`, page-wide. */
  focusCells: number;
  editingCells: number;
  /** A `focus` cell and an `editing` cell (necessarily different) both exist. */
  focusAndEditing: boolean;
  editorInputs: number;
  /** Paths with `data-active="true"`. */
  activeRoots: string[];
  /** `focus`/`editing` cells whose root is not `data-active="true"`: "path|rowId|colId|status". */
  cursorOutsideActive: string[];
  /** Levels where "a cell is editing" and "an editor input exists" disagree. */
  editorMismatch: string[];
  /** An editor input exists and focus is neither on one nor in a popup. */
  editorWithoutFocus: boolean;
  focus: { place: FocusPlace; path: string | null; tag: string | null; testId: string | null };
  /** Row ids that appear more than once on the page. */
  duplicateRows: string[];
  /**
   * Rows whose cells differ from their level name's reference (the header,
   * else the first row seen): "rowId: got a,b,c, want x,y,z (header|row)".
   */
  incompleteRows: string[];
  incompleteCount: number;
  /** Paths where `level-empty` and rendered rows coexist. */
  emptyWithRows: string[];
  /** Paths where a loading band coexists with an error band or `level-empty`. */
  loadingConflicts: string[];
  /** Rows with `data-row-active="true"`: "path|rowId|rootActive". */
  activeRows: string[];
  activeRowCount: number;
};

const NOT_READY: Structure = {
  ready: false, rowList: false, focusCells: 0, editingCells: 0, focusAndEditing: false, editorInputs: 0,
  activeRoots: [], cursorOutsideActive: [], editorMismatch: [], editorWithoutFocus: false,
  focus: { place: "body", path: null, tag: null, testId: null },
  duplicateRows: [], incompleteRows: [], incompleteCount: 0,
  emptyWithRows: [], loadingConflicts: [], activeRows: [], activeRowCount: 0,
};

/**
 * The grid runs a row-list preset: the bridge's `interactionConfig().mode`,
 * else (no bridge, or nothing mounted) an `interaction` URL parameter naming
 * a `ROW_` preset (the test page's default is a cell grid).
 */
function isRowList(window: Window): boolean {
  try {
    const bridge = (window as unknown as { __nuagridDebug?: { interactionConfig?(): unknown } }).__nuagridDebug;
    const config = bridge?.interactionConfig ? (bridge.interactionConfig() as { mode?: unknown } | null) : null;
    if (config && typeof config.mode === "string") return config.mode === "row-list";
    return (new URLSearchParams(window.location.search).get("interaction") ?? "").indexOf("ROW_") === 0;
  } catch {
    return false;
  }
}

/**
 * The column ids the test page built the level at `path` with
 * (`__nuagridFixtureColumns`, src/schema.ts), or null on a page or level the
 * plan does not cover. The fixture's own input, not the grid's report.
 */
export function fixtureColumnsOf(window: Window, path: string): string[] | null {
  const plan = (window as unknown as { __nuagridFixtureColumns?: Record<string, readonly string[]> }).__nuagridFixtureColumns;
  const ids = plan ? plan[levelName(path)] : undefined;
  return ids ? ids.slice() : null;
}

function levelName(path: string): string {
  const i = path.lastIndexOf(".");
  return i < 0 ? path : path.slice(i + 1);
}

function push(list: string[], value: string) {
  if (list.length < MAX_LIST) list.push(value);
}

function focusOf(document: Document): Structure["focus"] {
  const a = document.activeElement;
  if (!a || a === document.body || a === document.documentElement) return { place: "body", path: null, tag: null, testId: null };
  const tag = a.tagName.toLowerCase();
  const root = rootOf(a);
  const path = root ? pathOf(root) : (a.closest("[data-grid-path]")?.getAttribute("data-grid-path") ?? null);
  const testId = a.closest("[data-testid]")?.getAttribute("data-testid") ?? null;
  let place: FocusPlace = "other";
  if (a.closest(SEL.editorOverlay)) place = "editor";
  else if (root) place = "root";
  else if (a.closest(SEL.popover)) place = "popup";
  else if (a.closest(SEL.levelStatus)) place = "band";
  else if (isFixtureTestId(testId)) place = "fixture";
  return { place, path, tag, testId };
}

export function computeStructure(document: Document, window: Window): Structure {
  if (!document.body) return NOT_READY;
  const out: Structure = JSON.parse(JSON.stringify(NOT_READY));
  out.ready = levelRoots(document).length > 0;
  out.rowList = isRowList(window);

  // Cursor and editor.
  const focusCells = Array.from(document.querySelectorAll(SEL.cell + '[data-cell-status="focus"]'));
  const editingCells = Array.from(document.querySelectorAll(SEL.cell + '[data-cell-status="editing"]'));
  out.focusCells = focusCells.length;
  out.editingCells = editingCells.length;
  out.focusAndEditing = focusCells.length > 0 && editingCells.length > 0;
  const inputs = Array.from(document.querySelectorAll(SEL.editorInput));
  out.editorInputs = inputs.length;

  const roots = levelRoots(document);
  for (const root of roots) if (root.getAttribute("data-active") === "true") out.activeRoots.push(pathOf(root));
  for (const c of focusCells.concat(editingCells)) {
    const root = rootOf(c);
    if (!root || root.getAttribute("data-active") !== "true") {
      push(out.cursorOutsideActive, [root ? pathOf(root) : "", c.closest(SEL.row)?.getAttribute("data-row-id") ?? "", colIdOf(c) ?? "", c.getAttribute("data-cell-status") ?? ""].join("|"));
    }
  }
  for (const root of roots) {
    // A boolean cell edits with no input (its editor commits on mount), so
    // it shows `editing` without one for a moment; the rule's window absorbs
    // that, and an editing cell stuck without an input still fails.
    const editing = ownedBy(root, SEL.cell + '[data-cell-status="editing"]');
    const own = inputs.filter((i) => rootOf(i) === root);
    if ((editing.length > 0) !== (own.length > 0)) {
      push(out.editorMismatch, pathOf(root) + ": editing " + editing.map((c) => (c.closest(SEL.row)?.getAttribute("data-row-id") ?? "") + "/" + colIdOf(c)).join(",") + ", inputs " + own.length);
    }
  }

  // Focus.
  out.focus = focusOf(document);
  if (inputs.length > 0) {
    const a = document.activeElement;
    const onInput = !!a && inputs.some((i) => i === a || i.contains(a));
    out.editorWithoutFocus = !onInput && out.focus.place !== "popup";
  }

  // Rows.
  const seen = new Set<string>();
  for (const r of Array.from(document.querySelectorAll(SEL.row))) {
    const id = r.getAttribute("data-row-id") ?? "";
    if (seen.has(id)) push(out.duplicateRows, id);
    seen.add(id);
  }
  // Columns. Tabular levels: the header and every row mount a window of the
  // fixture's column plan for the level (lib/window.ts), which with no column
  // window declared is the whole order; without the plan, the reference is
  // the first header of that level name. Cards have no header and are never
  // windowed: every row has the first row's columns, in its order.
  const bridge = bridgeOf(window);
  // The bridge's column order feeds only the pinned-column lookup (lib/pinned.ts).
  const schemaCols: Record<string, string[]> = bridge?.columns ? bridge.columns() : {};
  const declared = bridge?.windowing ? bridge.windowing() : { rows: false, columns: false };
  const colsWindowed = declared.columns === true;
  const pinnedCols = bridge ? pinnedColumnsOf(bridge.interaction(), schemaCols, declared) : {};
  const reference = new Map<string, { want: string[]; from: string }>();
  for (const root of roots) {
    const name = levelName(pathOf(root));
    if (reference.has(name)) continue;
    const header = ownedBy(root, SEL.headerCell).map((h) => colIdOf(h) ?? "?");
    if (header.length > 0) reference.set(name, { want: header, from: "header" });
  }
  const offend = (what: string, got: string[], want: string[], from: string, pinned: string[], windowed: boolean) => {
    const why = windowOffence(got, want, pinned, windowed);
    if (why === null) return;
    out.incompleteCount += 1;
    push(out.incompleteRows, what + ": got " + got.join(",") + ", want " + want.join(",") + " (" + from + "): " + why);
  };
  for (const root of roots) {
    const path = pathOf(root);
    const name = levelName(path);
    const header = ownedBy(root, SEL.headerCell).map((h) => colIdOf(h) ?? "?");
    const tabular = header.length > 0 || (reference.get(name)?.from === "header");
    const schema = tabular ? fixtureColumnsOf(window, path) : null;
    const pinned = pinnedCols[path] ?? [];
    if (schema && header.length > 0) offend("header " + path, header, schema, "fixture", pinned, colsWindowed);
    for (const row of levelRows(window, root)) {
      const got = cellsOfRow(row).map((c) => colIdOf(c) ?? "?");
      const id = row.getAttribute("data-row-id") ?? "";
      if (schema) {
        offend(id, got, schema, "fixture", pinned, colsWindowed);
        continue;
      }
      let ref = reference.get(name);
      if (!ref) reference.set(name, (ref = { want: got, from: "row " + id }));
      offend(id, got, ref.want, ref.from, [], false);
    }
  }

  // Empty state and status band, paired with roots by `data-grid-path`.
  const rootByPath = new Map<string, Element>();
  for (const root of roots) rootByPath.set(pathOf(root), root);
  const emptyPaths = new Set<string>();
  for (const e of Array.from(document.querySelectorAll(SEL.levelEmpty))) {
    const path = e.getAttribute("data-grid-path") ?? "";
    emptyPaths.add(path);
    const root = rootByPath.get(path);
    if (root && levelRows(window, root).length > 0) push(out.emptyWithRows, path);
  }
  const bands = Array.from(document.querySelectorAll(SEL.levelStatus));
  const errorPaths = new Set<string>();
  for (const b of bands) if (b.getAttribute("data-grid-status") === "error") errorPaths.add(b.getAttribute("data-grid-path") ?? "");
  for (const b of bands) {
    if (b.getAttribute("data-grid-status") !== "loading") continue;
    const path = b.getAttribute("data-grid-path") ?? "";
    if (errorPaths.has(path) || emptyPaths.has(path)) push(out.loadingConflicts, path);
  }

  // Active rows (row-list presets, and cell-grid presets with an active row).
  const active = Array.from(document.querySelectorAll(SEL.row + '[data-row-active="true"]'));
  out.activeRowCount = active.length;
  for (const r of active) {
    const root = rootOf(r);
    push(out.activeRows, [root ? pathOf(root) : "", r.getAttribute("data-row-id") ?? "", root?.getAttribute("data-active") ?? ""].join("|"));
  }
  return out;
}

/** The structural snapshot. Never throws. */
export const structure = extract((state: State): JSON => {
  try {
    return computeStructure(state.document, state.window) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor structure: " + String(e));
    } catch {
      // nothing left to do
    }
    return NOT_READY as unknown as JSON;
  }
});
