// Reader (extract/): the `tree` cell for the tree and nested-table rules
// (spec/properties/tree.ts, and the lazy-tree rules that share them). It runs
// in the page after every action. Per level root it reads every row's tree
// attributes and the child-level wrappers that follow it, from the DOM; with
// the debug bridge it adds each registered level's rows with depth and
// expansion (the grid's own model, kept apart from the DOM lines so a rule
// can tell which it is judging) and the interaction config.
//
// Same size rule as `rows` in core.ts (few JSON values, because each one
// costs speed): per level, one newline-joined
// string, one line per row, fields joined with tabs. `spec/properties/tree.ts`
// parses it (`snapshot()`).
//
// Row line fields, in order (DOM row line):
//   0 id        row id without the shared `<path>#` prefix (whole, with a
//               leading `=`, when it does not start with it)
//   1 depth     `aria-level - 1`, or "" without `aria-level` (footer rows,
//               non-tree levels)
//   2 expanded  `aria-expanded`: "t", "f", or "" when absent (a leaf)
//   3 setSize   `aria-setsize` or ""
//   4 position  `aria-posinset` or ""
//   5 context   "1" when `data-tree-context="true"`, else ""
//   6 chevron   "1" when the row holds a `tree-chevron` button, else ""
//   7 treeCell  the tree cell's `data-expanded` ("t", "f", ""), or "-" when
//               the row has no tree cell
//   8 expand    the expand cell's `data-expanded` ("t", "f", ""), or "-"
//               when the row has no expand cell
//   9 wrappers  the `child-level` wrappers after the row, up to the next row,
//               joined with ",": `R|<path>` (holds a level root), `B|<status>|
//               <path>` (holds only a status band), `_` (neither)
//  10 cursor    "1" when `data-row-interaction-status` is `cursor` or
//               `cursor-selected` (the row cursor), else ""
//  11 treeCol   the `data-col-id` of the cell holding the tree cell, or ""
//
// Bridge line fields: id (same shortening), depth ("" for null), expanded
// ("t", "f", "" for null).
//
// `query.rowList` and `query.expansionKeys` come from the bridge's
// `interactionConfig()` (the config the grid runs with: `mode` is
// "row-list", `activeRow.keyboard.expansion` is "enabled"), `null` without
// the bridge or while nothing is mounted.
//
// Selector rules: rows are `[data-grid-part="row"]`
// owned by the root (`rowsOfLevel`), never `[data-tree-depth]` or
// `[aria-expanded]` alone (both are on inner spans and header buttons); a
// root is `[data-grid-part="root"]`, never `[data-grid-path]` alone.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, levelRoots, pathOf } from "../lib/dom.ts";
import { levelRows } from "./core.ts";
import { callsAnswerAtOnce } from "../../shared/scenario.ts";

function flag(v: string | null): string {
  return v === null ? "" : v === "true" ? "t" : v === "false" ? "f" : "?";
}

function shortId(id: string, prefix: string): string {
  return id.startsWith(prefix) ? id.slice(prefix.length) : "=" + id;
}

function wrapperEntry(w: Element): string {
  const root = w.querySelector(SEL.root);
  if (root) return "R|" + pathOf(root);
  const band = w.querySelector(SEL.levelStatus);
  if (band) return "B|" + (band.getAttribute("data-grid-status") ?? "") + "|" + (band.getAttribute("data-grid-path") ?? "");
  return "_";
}

function rowLine(row: Element, prefix: string): string {
  const level = row.getAttribute("aria-level");
  const treeCell = row.querySelector('[data-grid-part="tree-cell"]');
  const expandCell = row.querySelector('[data-grid-part="expand-cell"]');
  const wrappers: string[] = [];
  for (let el = row.nextElementSibling; el; el = el.nextElementSibling) {
    if (el.matches(SEL.row)) break;
    if (el.matches(SEL.childLevel)) wrappers.push(wrapperEntry(el));
  }
  const treeColCell = treeCell ? treeCell.closest(SEL.cell) : null;
  return [
    shortId(row.getAttribute("data-row-id") ?? "", prefix),
    level === null ? "" : String(Number(level) - 1),
    flag(row.getAttribute("aria-expanded")),
    row.getAttribute("aria-setsize") ?? "",
    row.getAttribute("aria-posinset") ?? "",
    row.getAttribute("data-tree-context") === "true" ? "1" : "",
    row.querySelector(SEL.treeChevron) ? "1" : "",
    treeCell ? flag(treeCell.getAttribute("data-expanded")) : "-",
    expandCell ? flag(expandCell.getAttribute("data-expanded")) : "-",
    wrappers.join(","),
    row.matches(SEL.cursorRow) ? "1" : "",
    treeColCell ? treeColCell.getAttribute("data-col-id") ?? "" : "",
  ].join("\t");
}

type BridgeRow = { id: string; depth: number | null; expanded: boolean | null };
type BridgeLevel = {
  path: string;
  status: string;
  rows: BridgeRow[];
  parent?: { path: string; rowId: string } | null;
  shown?: boolean;
};

function bridgeLevels(window: Window): JSON {
  const bridge = (window as unknown as { __nuagridDebug?: { levels(): BridgeLevel[] } }).__nuagridDebug;
  if (!bridge) return null;
  return bridge.levels().map((level) => {
    const prefix = level.path + "#";
    const lines = (level.rows ?? []).map((r) =>
      [
        shortId(r.id, prefix),
        r.depth === null ? "" : String(r.depth),
        r.expanded === null ? "" : r.expanded ? "t" : "f",
      ].join("\t"),
    );
    return {
      path: level.path,
      status: level.status,
      shown: level.shown === undefined ? null : level.shown,
      parent: level.parent ? { path: level.parent.path, rowId: level.parent.rowId } : null,
      rows: lines.join("\n"),
    };
  });
}

type Config = { mode?: unknown; activeRow?: { keyboard?: { expansion?: unknown } } };

/** `rowList` and `expansionKeys` from the bridge's `interactionConfig()`, or nulls. */
function configFacts(window: Window): { rowList: boolean | null; expansionKeys: boolean | null } {
  const bridge = (window as unknown as { __nuagridDebug?: { interactionConfig?(): unknown } }).__nuagridDebug;
  const config = bridge?.interactionConfig ? (bridge.interactionConfig() as Config | null) : null;
  if (!config || typeof config.mode !== "string") return { rowList: null, expansionKeys: null };
  return { rowList: config.mode === "row-list", expansionKeys: config.activeRow?.keyboard?.expansion === "enabled" };
}

const EMPTY = {
  query: { interaction: "", source: "", latency: 0, answersAtOnce: true, presentation: "", shape: "", rowList: null, expansionKeys: null },
  levels: [],
  bridge: null,
};

export const tree = extract((state: State): JSON => {
  try {
    const { document, window } = state;
    const params = new URLSearchParams(window.location.search);
    const query = {
      interaction: params.get("interaction") ?? "",
      source: params.get("source") ?? "memory",
      latency: Number(params.get("latency") ?? "0") || 0,
      answersAtOnce: callsAnswerAtOnce(params),
      presentation: params.get("presentation") ?? "tabular",
      shape: params.get("shape") ?? "flat",
      rowList: null as boolean | null,
      expansionKeys: null as boolean | null,
    };
    const levels = levelRoots(document).map((root) => {
      const path = pathOf(root);
      const prefix = path + "#";
      return {
        path,
        role: root.getAttribute("role") ?? "",
        rows: levelRows(window, root).map((r) => rowLine(r, prefix)).join("\n"),
      };
    });
    let bridge: JSON = null;
    try {
      Object.assign(query, configFacts(window));
      bridge = bridgeLevels(window);
    } catch (e) {
      pageActionLog(window).errors.push("extractor tree (bridge): " + String(e));
    }
    return { query, levels, bridge };
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor tree: " + String(e));
    } catch {
      // nothing left to do
    }
    return EMPTY;
  }
});
