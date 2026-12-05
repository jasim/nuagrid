// Reader for the column-type rules (spec/properties/column-types.ts): one
// cell, `colx`, about the values the grid stores in its choice, boolean and
// date columns, read from the debug bridge's raw values.
//
// Same rules as extract/core.ts: never throws (errors go to the action log
// and the "not ready" value is returned), digests not dumps (offender lists,
// newline-joined strings), page-side state on `window` and idempotent.
//
// The tracked columns are `due` (date), `color` (select), `done` (boolean)
// and, with `columns=extended`, `owner` (foreign key) and `status` (lookup);
// see shared/columns.json and shared/extended-columns.json.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, cellsOfRow, colIdOf, levelRoots, pathOf, rootOf, visibleCentre } from "../lib/dom.ts";
import { levelFull, levelRows } from "./core.ts";
import columnsJson from "../../shared/columns.json";
import extendedJson from "../../shared/extended-columns.json";
import { WIDE_COLUMNS } from "../lib/values.ts";

const KEY = "__nuagridSpecColx";
const MAX_CHANGES = 40;
const MAX_BAD = 10;
const WINDOW_ROWS = 8;
const MAX_TARGETS = 6;

/** Tracked column id -> kind. */
const TRACKED: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const c of columnsJson.levels.items.columns) {
    if (c.kind === "date" || c.kind === "select" || c.kind === "boolean") out[c.id] = c.kind;
  }
  for (const c of extendedJson.columns) out[c.id] = c.kind;
  for (const [id, kind] of WIDE_COLUMNS) {
    if (kind === "date" || kind === "select" || kind === "boolean") out[id] = kind;
  }
  return out;
})();

/** Values each choice column may hold, as JSON text (`null` is always allowed). */
const ALLOWED: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {};
  for (const id of Object.keys(TRACKED)) {
    if (TRACKED[id] === "select") out[id] = columnsJson.selectOptions.map((o) => JSON.stringify(o.value));
  }
  const entries = extendedJson.entries as Record<string, Array<{ value: unknown }>>;
  for (const id of Object.keys(entries)) out[id] = entries[id].map((e) => JSON.stringify(e.value));
  return out;
})();

export type Colx = {
  ready: boolean;
  /** The bridge is present. */
  bridge: boolean;
  /**
   * Stored values that are not a value of their column, "col\tpath\trowId\tvalueJSON":
   * a choice column holding anything but one of its entries' values or null.
   */
  badChoice: string[];
  /** A boolean column holding anything but true, false or null. */
  badBoolean: string[];
  /** A date column holding anything but a real calendar date "YYYY-MM-DD" or null. */
  badDate: string[];
  /**
   * Tracked cells whose raw value changed since the previous state of this
   * document, "path\trowId\tcolId\tbeforeJSON\tafterJSON", newline-joined
   * (capped; `changeCount` is the full count). Rows new to the level (a draft,
   * a row a filter brings back for the first time) are not changes.
   */
  changes: string;
  changeCount: number;
  /**
   * The cursor level's rows from the cursor row down, DOM order (a paste
   * block lands on them): "rowId\tvaluesJSON" per row, newline-joined; the
   * values are the row's tracked raw values.
   */
  win: { path: string; rows: string } | null;
  /** The open combobox editor's highlighted option, if any. */
  combo: { open: boolean; label: string | null; disabled: boolean; options: number } ;
  /**
   * Visible boolean cells for double clicks, "x\ty\tpath\trowId\tcolId\tvalueJSON"
   * (capped): where to click, and the value the cell holds now.
   */
  doneTargets: string[];
  /**
   * `columns=extended`: whether the fixture's owner search has loaded every
   * owner yet (`window.__nuagridFixtureOwnersLoaded`); null without it.
   */
  ownersLoaded: boolean | null;
};

type BridgeRow = { id: string; kind: string; raw: Record<string, unknown> };
type BridgeLevel = { path: string; rows: BridgeRow[] };
type Bridge = { levels(): BridgeLevel[] };

type PageColx = { values: Map<string, string> | null };

function page(window: Window): PageColx {
  const w = window as unknown as Record<string, PageColx | undefined>;
  let s = w[KEY];
  if (!s) {
    s = { values: null };
    w[KEY] = s;
  }
  return s;
}

/** An empty cell with lists and records of its own, so no read shares one with another. */
function emptyColx(): Colx {
  return {
    ready: false, bridge: false, badChoice: [], badBoolean: [], badDate: [], changes: "", changeCount: 0, win: null,
    combo: { open: false, label: null, disabled: false, options: 0 }, doneTargets: [], ownersLoaded: null,
  };
}

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** A real calendar date written as "YYYY-MM-DD". */
export function isCalendarDate(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const max = mo === 2 && !leap ? 28 : DAYS[mo - 1];
  return d <= max;
}

function push(list: string[], line: string): void {
  if (list.length < MAX_BAD) list.push(line);
}

export const colx = extract((state: State): JSON => {
  try {
    return compute(state) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor colx: " + String(e));
    } catch {
      // nothing left to do
    }
    return emptyColx() as unknown as JSON;
  }
});

function compute(state: State): Colx {
  const { document, window } = state;
  if (!document.body) return emptyColx();
  const p = page(window);
  const out: Colx = emptyColx();
  out.ready = levelRoots(document).length > 0;

  // Raw values, every row of every registered level.
  const bridge = (window as unknown as { __nuagridDebug?: Bridge }).__nuagridDebug;
  const byRow = new Map<string, Record<string, unknown>>();
  if (bridge) {
    out.bridge = true;
    const levels = bridge.levels() || [];
    const values = new Map<string, string>();
    const changes: string[] = [];
    let changeCount = 0;
    for (const level of levels) {
      for (const row of level.rows || []) {
        if (row.kind !== "data" && row.kind !== "phantom") continue;
        const raw = row.raw || {};
        byRow.set(row.id, raw);
        for (const colId of Object.keys(TRACKED)) {
          if (!(colId in raw)) continue;
          const v = raw[colId];
          const json = v === undefined ? "null" : JSON.stringify(v);
          const where = level.path + "\t" + row.id + "\t" + colId;
          values.set(where, json);
          const kind = TRACKED[colId];
          if (v !== null && v !== undefined) {
            if (kind === "boolean" && typeof v !== "boolean") push(out.badBoolean, colId + "\t" + level.path + "\t" + row.id + "\t" + json);
            if (kind === "date" && !isCalendarDate(v)) push(out.badDate, colId + "\t" + level.path + "\t" + row.id + "\t" + json);
            if (ALLOWED[colId] && ALLOWED[colId].indexOf(json) < 0) push(out.badChoice, colId + "\t" + level.path + "\t" + row.id + "\t" + json);
          }
          const was = p.values ? p.values.get(where) : undefined;
          if (was !== undefined && was !== json) {
            changeCount += 1;
            if (changes.length < MAX_CHANGES) changes.push(where + "\t" + was + "\t" + json);
          }
        }
      }
    }
    // Keep the values of rows not registered now (a collapsed child level,
    // rows a filter hides), so they compare against their last value.
    if (p.values) for (const [k, v] of p.values) if (!values.has(k)) values.set(k, v);
    p.values = values;
    out.changes = changes.join("\n");
    out.changeCount = changeCount;
  }

  // The cursor level's rows from the cursor row down. Under a declared row
  // window, the next rows in the displayed order (the bridge's), mounted or
  // not, since the rows after the cursor on screen need not be the next
  // displayed ones (README, "Windowed rules"). Otherwise the DOM's rows,
  // as before; they are the same list when every row is mounted.
  const curCell = document.querySelector(SEL.cursorCell);
  const root = curCell ? rootOf(curCell) : null;
  if (curCell && root) {
    const full = levelFull(window, pathOf(root));
    const ids = full && full.rowsWindowed
      ? full.ids
      : levelRows(window, root).map((r) => r.getAttribute("data-row-id") ?? "");
    const at = ids.indexOf(curCell.closest(SEL.row)?.getAttribute("data-row-id") ?? "");
    if (at >= 0) {
      const lines: string[] = [];
      for (let i = at; i < ids.length && i < at + WINDOW_ROWS; i++) {
        const id = ids[i];
        const raw = byRow.get(id);
        const picked: Record<string, unknown> = {};
        if (raw) for (const colId of Object.keys(TRACKED)) if (colId in raw) picked[colId] = raw[colId] === undefined ? null : raw[colId];
        lines.push(id + "\t" + JSON.stringify(raw ? picked : null));
      }
      out.win = { path: pathOf(root), rows: lines.join("\n") };
    }
  }

  // The open combobox: the option the list highlights.
  const a = document.activeElement;
  if (a && a.getAttribute("role") === "combobox" && a.closest(SEL.editorOverlay)) {
    const options = Array.from(document.querySelectorAll('[role="option"]'));
    const hl = options.find((o) => o.hasAttribute("data-highlighted")) ?? null;
    out.combo = {
      open: true,
      label: hl ? (hl.textContent ?? "").trim() : null,
      disabled: !!hl && (hl.getAttribute("aria-disabled") === "true" || hl.hasAttribute("data-disabled")),
      options: options.length,
    };
  }

  // Visible boolean cells, for double clicks, with their values.
  for (const r of levelRoots(document)) {
    for (const row of levelRows(window, r)) {
      if (out.doneTargets.length >= MAX_TARGETS) break;
      const c = cellsOfRow(row).find((x) => TRACKED[colIdOf(x) ?? ""] === "boolean");
      const pt = c ? visibleCentre(window, c) : null;
      if (!c || !pt) continue;
      const id = row.getAttribute("data-row-id") ?? "";
      const colId = colIdOf(c) ?? "";
      const raw = byRow.get(id);
      const value = raw && raw[colId] !== undefined ? JSON.stringify(raw[colId]) : "null";
      out.doneTargets.push([pt.x, pt.y, pathOf(r), id, colId, value].join("\t"));
    }
  }

  const loaded = (window as unknown as { __nuagridFixtureOwnersLoaded?: () => boolean }).__nuagridFixtureOwnersLoaded;
  out.ownersLoaded = loaded ? loaded() : null;
  return out;
}
