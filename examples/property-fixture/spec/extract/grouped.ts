// Readers (extract/): the `grouped` cell for the row-grouping rules
// (spec/properties/grouped.ts).
//
// It reads what a user sees on the root level: the rendered rows in order
// (`data-row-kind`, `aria-level`, `aria-expanded`, `aria-rowindex`), each
// group row's label and count (`data-grid-part="group-label"` and
// `"group-count"`), each data row's cell text in the grouped columns, and
// the root's `aria-rowcount` and the grouped column's header `aria-sort`.
// From these it works out, page-side, the rows that break each rule and
// returns short offender lists (at most a few ids each), so the state stays
// small. The only thing taken from the grid's model is the grouping the
// level was asked for (`groupBy`, the input the `group:set` action and the
// fixture's shape set; it names which columns to expect, in which order),
// paired with the root it belongs to by the level's path.
//
// The rules restate only what the documentation promises
// (guides/sorting-and-search, "Row grouping"): a row sits under the groups
// its values name, where a group key is the value and `null`, `undefined`
// and `""` share the blank group (labelled "(Blank)"); a group's count is the
// data rows under it; and groups follow the grouped column's order,
// descending when the level's sort holds the column descending, with the
// blank group last. The column's order is the documented preset compare of
// its keys, restated here by declared kind (`orderKeyOf`, from
// `shared/columns.json`) over the label the screen shows, without calling
// the grid's: select, boolean, date and text keys all order by their text (a
// select's key is its option's value, a date's its ISO day; `false` before
// `true`). So these rules catch a grid that departs from that order, not a
// wrong order the documentation itself states. A label its kind does not know is a reader error, so
// `groupedReaderHealthy` fails rather than the pair going unjudged.
//
// Which rows are known to be next to each other: on a virtualized level the
// grid writes `aria-rowindex` on each mounted row and `aria-rowcount` on the
// root, so two rows are neighbours when their indexes are consecutive. A
// level without `aria-rowcount` is not virtualized (no row window, or cards)
// and has every row in the DOM, so DOM order is the displayed order.
//
// A group's count is checked in full only while the group and every group
// inside it are expanded and every row of it is known to be on screen (its
// rows contiguous, and the row after it known or the level's last row
// reached). Otherwise only the rows on screen under an expanded group are
// counted, and they must not outnumber its count. A grouped column whose
// cells are not mounted (a column window) is not judged for that row, and a
// sibling order is judged only while the grouped column's header is mounted
// (its `aria-sort` gives the direction). Drafts are left out: the count
// covers saved rows.
//
// Never throws: a failure is reported in `errors`, and `null` means the page
// has no bridge or the root level cannot group, so the rules pass.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { SEL, levelRoots, pathOf } from "../lib/dom.ts";
import { parentIndexes } from "../lib/tree-shape.ts";
import { optionValueOfLabel } from "../lib/values.ts";
import { levelRows } from "./core.ts";
import columnsJson from "../../shared/columns.json";

const MAX_LIST = 5;

/** The text the screen shows for the group holding the blank values (`null`, `undefined`, `""`; schema.ts `ColumnGroupBehavior`). A text value spelt this way would be mistaken for it, and the fixture has none. */
const BLANK_LABEL = "(Blank)";

type BridgeLevel = {
  path: string;
  groupBy?: string[] | null;
  parent?: unknown;
};

export type GroupedCell = {
  grouped: boolean;
  groupRows: number;
  /** Data rows whose chain of groups does not name their values. */
  misplaced: string[];
  /** Group rows whose count differs from the rows shown under them. */
  miscounted: string[];
  /** Sibling groups out of their column's order. */
  misordered: string[];
  /** Group rows on a level that is not grouped. */
  stray: string[];
  errors: string[];
  /**
   * How many were judged in this state (for the reach rules): counts compared
   * in full, sibling pairs ordered, sibling pairs ordered with the blank group
   * in them, rows whose labels were compared under two or more groups.
   */
  judged: { counted: number; ordered: number; blank: number; nested: number };
} | null;

type Col = { id: string; name: string; kind: string };
const COLUMNS: Col[] = columnsJson.levels.items.columns;

/** One rendered row, as the screen shows it. */
type Seen = {
  id: string;
  kind: string;
  depth: number;
  expanded: boolean | null;
  /** Place in the displayed order, from 1: `aria-rowindex`, or the DOM position on a level that is not virtualized; -1 when unknown. */
  index: number;
  /** A group row: the label after "<Column name>: " and the count, null when its label cell is not mounted. */
  label: string | null;
  colName: string | null;
  count: number | null;
  /** A data row: the shown text of each grouped column's cell that is mounted. */
  texts: Record<string, string>;
};

function columnByName(name: string): Col | null {
  for (const c of COLUMNS) if (c.name === name) return c;
  return null;
}

function cellText(row: Element, colId: string): string | null {
  for (const cell of Array.from(row.querySelectorAll(SEL.cell))) {
    if (cell.getAttribute("data-col-id") !== colId || cell.closest(SEL.row) !== row) continue;
    const marked = cell.querySelector("[data-value]");
    // Not trimmed: a group label keeps the key's spaces, so the cell's
    // text is compared with it as shown.
    return marked ? marked.getAttribute("data-value") : (cell.textContent ?? "");
  }
  return null;
}

function seeRow(row: Element, position: number, virtualized: boolean, groupBy: string[]): Seen {
  const kind = row.getAttribute("data-row-kind") ?? "";
  const level = row.getAttribute("aria-level");
  const expanded = row.getAttribute("aria-expanded");
  const index = row.getAttribute("aria-rowindex");
  const seen: Seen = {
    id: row.getAttribute("data-row-id") ?? "",
    kind,
    depth: level === null ? -1 : Number(level) - 1,
    expanded: expanded === null ? null : expanded === "true",
    index: virtualized ? (index === null ? -1 : Number(index)) : position + 1,
    label: null,
    colName: null,
    count: null,
    texts: {},
  };
  if (kind === "group") {
    const label = row.querySelector('[data-grid-part="group-label"]');
    const count = row.querySelector('[data-grid-part="group-count"]');
    if (label) {
      // Not trimmed: the label is "<Column name>: " and the key's text as
      // stored, so a value with leading or trailing spaces keeps them.
      const text = label.textContent ?? "";
      const cut = text.indexOf(": ");
      if (cut >= 0) {
        seen.colName = text.slice(0, cut).trim();
        seen.label = text.slice(cut + 2);
      }
    }
    if (count) seen.count = Number((count.textContent ?? "").trim());
  } else if (kind === "data") {
    for (const colId of groupBy) {
      const t = cellText(row, colId);
      if (t !== null) seen.texts[colId] = t;
    }
  }
  return seen;
}

/** Two rows are neighbours in the displayed order. */
function follows(a: Seen, b: Seen): boolean {
  return a.index >= 0 && a.index + 1 === b.index;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The comparison key of a (non-blank) group label in a column, by the
 * column's declared kind; null for a label the kind does not know.
 */
function orderKeyOf(kind: string, label: string): string | null {
  if (kind === "select") {
    const value = optionValueOfLabel(label);
    return value === undefined ? null : String(value);
  }
  if (kind === "boolean") return label === "false" ? "0" : label === "true" ? "1" : null;
  if (kind === "date") return ISO_DAY.test(label) ? label : null;
  if (kind === "text") return label;
  return null;
}

export const grouped = extract((state: State): JSON => {
  try {
    const { document, window } = state;
    const bridge = (window as unknown as {
      __nuagridDebug?: { levels(): BridgeLevel[] };
    }).__nuagridDebug;
    if (!bridge) return null;
    const model = bridge.levels().find((level) => !level.parent);
    if (!model || model.groupBy === undefined) return null;
    const groupBy = model.groupBy ?? [];
    const root = levelRoots(document).find((r) => pathOf(r) === model.path && !r.closest(SEL.childLevel));
    const misplaced: string[] = [];
    const miscounted: string[] = [];
    const misordered: string[] = [];
    const stray: string[] = [];
    const errors: string[] = [];
    const push = (list: string[], id: string) => {
      if (list.length < MAX_LIST) list.push(id);
    };
    const judged = { counted: 0, ordered: 0, blank: 0, nested: 0 };
    if (!root) {
      return { grouped: groupBy.length > 0, groupRows: 0, misplaced, miscounted, misordered, stray, errors, judged };
    }
    const rowCountAttr = root.getAttribute("aria-rowcount");
    const virtualized = rowCountAttr !== null;
    const elements = levelRows(window, root);
    const rows: Seen[] = elements.map((r, i) => seeRow(r, i, virtualized, groupBy));
    const rowCount = virtualized ? Number(rowCountAttr) : rows.length;
    let groupRows = 0;

    // The groups above each row, from the screen: the nearest shallower row
    // above (lib/tree-shape.ts), repeatedly. A parent before a break in the
    // displayed order (a row window left rows out) is not known.
    const parents = parentIndexes(rows.map((r) => r.depth));
    const runStart: number[] = [];
    for (let i = 0; i < rows.length; i++) runStart.push(i > 0 && follows(rows[i - 1], rows[i]) ? runStart[i - 1] : i);
    const chainOf = (i: number): Seen[] => {
      const chain: Seen[] = [];
      for (let p = parents[i]; p >= 0 && p >= runStart[i]; p = parents[p]) chain.push(rows[p]);
      chain.reverse();
      return chain;
    };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.kind === "group") {
        groupRows += 1;
        if (groupBy.length === 0) push(stray, row.id);
        if (row.expanded !== true || row.count === null) continue;
        // Count: the data rows shown under the group. Exactly its count when
        // nothing inside it is collapsed and every row of it is known to be
        // on screen; otherwise the rows on screen under it cannot outnumber
        // its count.
        let members = 0;
        let complete = row.index >= 0;
        let last = i;
        for (let j = i + 1; j < rows.length; j++) {
          const inner = rows[j];
          if (inner.depth < 0 || inner.depth <= row.depth) break;
          if (!follows(rows[j - 1], inner)) {
            complete = false;
            break;
          }
          if (inner.kind === "group" && inner.expanded !== true) complete = false;
          if (inner.kind === "data") members += 1;
          last = j;
        }
        if (complete) {
          const after = rows[last + 1];
          complete = after ? follows(rows[last], after) : rows[last].index === rowCount;
        }
        if (complete) {
          judged.counted += 1;
          if (row.count !== members) push(miscounted, row.id);
        } else if (members > row.count) {
          push(miscounted, row.id);
        }
        continue;
      }
      if (row.kind !== "data" || groupBy.length === 0) continue;
      // The row sits one level below the innermost group, and each group
      // above it that is known names, in its label, the row's value in the
      // column that level groups by. A label or cell that is not mounted is
      // not judged.
      let named = row.depth === groupBy.length;
      let compared = 0;
      const chain = chainOf(i);
      for (let k = 0; named && k < chain.length; k++) {
        const g = chain[k];
        const colId = groupBy[g.depth];
        const col = columnByName(g.colName ?? "");
        if (g.kind !== "group" || (g.colName !== null && (!col || col.id !== colId))) {
          named = false;
        } else if (g.label !== null && row.texts[colId] !== undefined) {
          const text = row.texts[colId];
          if (g.label !== (text === "" ? BLANK_LABEL : text)) named = false;
          compared += 1;
        }
      }
      if (compared >= 2) judged.nested += 1;
      if (!named) push(misplaced, row.id);
    }

    // Order: each pair of groups under one parent, in screen order, follows
    // its column's order.
    const siblings: Record<string, Seen[]> = {};
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.kind !== "group" || row.label === null) continue;
      const chain = chainOf(i);
      // A group below the top whose parent is not known has no known siblings.
      if (row.depth > 0 && (chain.length === 0 || chain[chain.length - 1].depth !== row.depth - 1)) continue;
      const parent = chain.length > 0 ? chain[chain.length - 1].id : "";
      (siblings[parent] ??= []).push(row);
    }
    for (const parent of Object.keys(siblings)) {
      const list = siblings[parent];
      for (let k = 1; k < list.length; k++) {
        const a = list[k - 1];
        const b = list[k];
        const col = columnByName(a.colName ?? "");
        if (!col || a.colName !== b.colName) continue;
        const header = Array.from(root.querySelectorAll(SEL.headerCell)).find((h) => h.getAttribute("data-col-id") === col.id);
        if (!header) continue;
        const desc = header.getAttribute("aria-sort") === "descending";
        let ok: boolean;
        if (a.label === BLANK_LABEL) ok = false;
        else if (b.label === BLANK_LABEL) ok = true;
        else {
          const ka = orderKeyOf(col.kind, a.label ?? "");
          const kb = orderKeyOf(col.kind, b.label ?? "");
          if (ka === null || kb === null) {
            if (errors.length < MAX_LIST) errors.push("grouped: no order stated for label " + JSON.stringify(ka === null ? a.label : b.label) + " of " + col.kind + " column " + col.id);
            continue;
          }
          const cmp = ka.localeCompare(kb);
          ok = desc ? cmp >= 0 : cmp <= 0;
        }
        judged.ordered += 1;
        if (a.label === BLANK_LABEL || b.label === BLANK_LABEL) judged.blank += 1;
        if (!ok) push(misordered, list[k].id);
      }
    }

    return { grouped: groupBy.length > 0, groupRows, misplaced, miscounted, misordered, stray, errors, judged };
  } catch (e) {
    return { grouped: false, groupRows: 0, misplaced: [], miscounted: [], misordered: [], stray: [], errors: ["grouped: " + String(e)], judged: { counted: 0, ordered: 0, blank: 0, nested: 0 } };
  }
});
