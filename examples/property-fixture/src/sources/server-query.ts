// The fake REST server's own query shaping: filter, tree filter and sort,
// written from the grid's documented contract and sharing no code with it, so
// the paging and sort rules compare the grid's screen with a second reading
// of that contract:
// - a sort is stable (rows that compare equal keep their stored order, in
//   both directions) and goes by column kind: number, currency and percentage
//   columns by value where both values read as finite numbers, every other
//   pair and kind by locale order of the value's text, null as "" (the grid's
//   column-preset/compare.test.ts);
// - a filtered tree keeps each match, its descendants, and its ancestors;
//   ancestors kept only for a match below them are context rows (grid README,
//   "A filtered tree must stay connected").
import type { TreeNode } from "@nuagrid/grid";
import columnsJson from "../../shared/columns.json";
import extendedJson from "../../shared/extended-columns.json";
import { wideColumnSpecs } from "../../shared/wide-columns";

type Predicate = (columns: Readonly<Record<string, unknown>>) => boolean;
type Sort = ReadonlyArray<{ readonly colId: unknown; readonly direction: string }>;

const NUMERIC = ["number", "currency", "percentage"];

function kindOf(levelName: string, colId: string): string {
  const levels = columnsJson.levels as Record<string, { columns: Array<{ id: string; kind: string }> }>;
  const declared = [...levels[levelName]!.columns, ...extendedJson.columns].find((c) => c.id === colId);
  if (declared) return declared.kind;
  const index = /^w(\d+)$/.exec(colId)?.[1];
  const wide = index === undefined ? undefined : wideColumnSpecs(Number(index) + 1).find((c) => c.id === colId);
  if (!wide) throw new Error(`fixture server: level ${levelName} has no column ${colId} to sort by`);
  return wide.kind;
}

function finite(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function compare(kind: string, a: unknown, b: unknown): number {
  if (NUMERIC.includes(kind)) {
    const x = finite(a);
    const y = finite(b);
    if (x !== null && y !== null) return x - y;
  }
  return String(a ?? "").localeCompare(String(b ?? ""));
}

export function sortRows(nodes: readonly TreeNode[], sort: Sort | undefined, levelName: string): readonly TreeNode[] {
  const keys = (sort ?? []).map((s) => ({ colId: String(s.colId), kind: kindOf(levelName, String(s.colId)), sign: s.direction === "desc" ? -1 : 1 }));
  // `Array.prototype.sort` is stable.
  return [...nodes].sort((a, b) => {
    for (const { colId, kind, sign } of keys) {
      const order = compare(kind, (a.columns as Record<string, unknown>)[colId], (b.columns as Record<string, unknown>)[colId]);
      if (order !== 0) return sign * order;
    }
    return 0;
  });
}

export function filterRows(nodes: readonly TreeNode[], predicate: Predicate | undefined): readonly TreeNode[] {
  return predicate ? nodes.filter((node) => predicate(node.columns)) : nodes;
}

export function filterTree(nodes: readonly TreeNode[], predicate: Predicate, parentKeyField: string) {
  const byKey = new Map(nodes.map((node) => [String(node.rowKey), node]));
  const parentOf = (node: TreeNode) => {
    const key = (node.columns as Record<string, unknown>)[parentKeyField];
    return key === null || key === undefined || key === "" ? undefined : byKey.get(String(key));
  };
  // The row and the rows above it; a parent loop ends the walk.
  const lineOf = (node: TreeNode) => {
    const line = new Set<TreeNode>();
    for (let at: TreeNode | undefined = node; at && !line.has(at); at = parentOf(at)) line.add(at);
    return [...line];
  };
  const matches = new Set(nodes.filter((node) => predicate(node.columns)));
  const underMatch = new Set(nodes.filter((node) => lineOf(node).some((above) => matches.has(above))));
  const aboveMatch = new Set([...matches].flatMap(lineOf));
  return {
    nodes: nodes.filter((node) => underMatch.has(node) || aboveMatch.has(node)),
    contextRowKeys: nodes.filter((node) => aboveMatch.has(node) && !underMatch.has(node)).map((node) => node.rowKey),
  };
}
