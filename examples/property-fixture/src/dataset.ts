// The seeded dataset: the rows of every shape, generated from the seed.
//
// One flat list of typed records comes from one seeded generator. Each shape
// takes records from it in order and turns them into `TreeNode`s. Row keys
// follow the bench scheme: a root row is `r-<index>`, a child is
// `<parentKey>-<index among its siblings>`.
//
// Generated text is ASCII and lower case and currency values are integers, so
// formatting and sort order do not depend on the browser's locale.
//
// Node counts each shape derives from `rows` (N):
//
// | shape      | level(s)                | nodes                                                      |
// | ---------- | ----------------------- | ---------------------------------------------------------- |
// | flat       | items                   | N                                                          |
// | grouped    | items (grouped by color) | N, the same rows as flat                                  |
// | empty      | items                   | 0                                                          |
// | single     | items                   | 1 (N ignored)                                              |
// | ledger     | items                   | N data rows in min(4, N) groups, plus 1 opening, one        |
// |            |                         | subtotal per group and 1 closing row; 1 footer row         |
// | tree-deep  | items (tree)            | N; min(3, N) roots; under each root, chains of up to 10    |
// |            |                         | rows (each row the only child of the one before), a new    |
// |            |                         | chain starting under the root when one reaches depth 10    |
// | tree-wide  | items (tree)            | N; ceil(N / 5) roots, each with up to 4 children (depth 2) |
// | tree-mixed | items (tree)            | N; the first row and about 1 in 12 later rows are roots;   |
// |            |                         | every other row picks a parent uniformly among the rows    |
// |            |                         | before it with depth < 7, so subtree sizes and leaf        |
// |            |                         | depths are uneven (leaves at every depth up to 7)          |
// | nested     | items > lines > notes   | max(1, round(N / 10)) items; each item 0 to 4 lines, each  |
// |            |                         | line 0 to 2 notes (seeded); roughly N nodes in all         |
//
// Every shape draws records from the same stream, so `seed` and `rows` fix
// every value.
//
// `withRollups` (the `rollups=1` parameter) gives every fourth root data row
// a rollup row, shown after it, whose name, qty and price are derived from
// the row's own values. It draws nothing from the streams, so the data rows
// are the same with or without it.

import type { FooterRow, TreeNode } from "@nuagrid/grid";
import words from "../shared/words.json";
import columnsJson from "../shared/columns.json";
import { intBelow, mulberry32 } from "./random";
import type { Shape } from "../shared/scenario";

export const ROOT_LEVEL = "items";
export const PARENT_KEY_FIELD = "parent_id";

export type FixtureRecord = {
  readonly name: string;
  readonly qty: number;
  readonly price: number;
  readonly due: string;
  readonly color: number;
  readonly done: boolean;
};

export type Dataset = {
  /** Root-level nodes; nested shapes carry their child levels in `children`. */
  readonly nodes: readonly TreeNode[];
  /** Root-level footer rows (ledger only). */
  readonly footerRows?: readonly FooterRow[];
};

const WORDS: readonly string[] = words.words;
const COLOR_VALUES: readonly number[] = columnsJson.selectOptions.map(
  (option) => option.value,
);
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function dayOfYear2026(day: number): string {
  let month = 0;
  let rest = day;
  while (rest >= MONTH_DAYS[month]!) {
    rest -= MONTH_DAYS[month]!;
    month++;
  }
  return `2026-${pad2(month + 1)}-${pad2(rest + 1)}`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function recordStream(seed: number): () => FixtureRecord {
  const rng = mulberry32(seed);
  return () => ({
    name: `${WORDS[intBelow(rng, WORDS.length)]} ${WORDS[intBelow(rng, WORDS.length)]}`,
    qty: intBelow(rng, 1000),
    price: intBelow(rng, 100000),
    due: dayOfYear2026(intBelow(rng, 365)),
    color: COLOR_VALUES[intBelow(rng, COLOR_VALUES.length)]!,
    done: rng() < 0.5,
  });
}

function dataNode(
  levelName: string,
  rowKey: string,
  record: FixtureRecord,
  extra: Readonly<Record<string, unknown>> = {},
): TreeNode {
  return {
    rowKey,
    levelName,
    columns: { id: rowKey, ...record, ...extra },
  };
}

export function buildDataset(shape: Shape, rows: number, seed: number): Dataset {
  const next = recordStream(seed);
  // A second stream for structure (tree parents, child counts), so changing
  // the structure rules does not shift the record values.
  const structure = mulberry32((seed ^ 0x5bd1e995) >>> 0);

  switch (shape) {
    case "flat":
    case "grouped":
      return { nodes: range(rows).map((i) => dataNode(ROOT_LEVEL, `r-${i}`, next())) };
    case "empty":
      return { nodes: [] };
    case "single":
      return { nodes: [dataNode(ROOT_LEVEL, "r-0", next())] };
    case "ledger":
      return ledger(rows, next);
    case "tree-deep":
      return { nodes: treeDeep(rows, next) };
    case "tree-wide":
      return { nodes: treeWide(rows, next) };
    case "tree-mixed":
      return { nodes: treeMixed(rows, next, structure) };
    case "nested":
      return { nodes: nested(rows, next, structure) };
  }
}

/** Every fourth root data row (by position among them) gets a rollup. */
export function withRollups(dataset: Dataset): Dataset {
  let dataIndex = 0;
  const nodes = dataset.nodes.map((node) => {
    if (node.kind !== undefined) return node;
    const index = dataIndex++;
    if (index % 4 !== 0) return node;
    const qty = Number(node.columns.qty) || 0;
    const price = Number(node.columns.price) || 0;
    return {
      ...node,
      rollup: { name: `${String(node.columns.name ?? "")} rollup`, qty: qty * 2, price: price * 2 },
    };
  });
  return { ...dataset, nodes };
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

// One flat level: opening, groups of data rows each closed by a subtotal,
// closing; one footer row with the totals.
function ledger(rows: number, next: () => FixtureRecord): Dataset {
  const groups = Math.min(4, rows);
  const nodes: TreeNode[] = [
    {
      rowKey: "opening",
      levelName: ROOT_LEVEL,
      kind: "opening",
      columns: { id: "opening", name: "opening balance", qty: 0, price: 0 },
    },
  ];
  let index = 0;
  let totalQty = 0;
  let totalPrice = 0;
  for (let g = 0; g < groups; g++) {
    const size = Math.floor(rows / groups) + (g < rows % groups ? 1 : 0);
    let qty = 0;
    let price = 0;
    for (let k = 0; k < size; k++) {
      const record = next();
      qty += record.qty;
      price += record.price;
      nodes.push(dataNode(ROOT_LEVEL, `r-${index}`, record));
      index++;
    }
    totalQty += qty;
    totalPrice += price;
    nodes.push({
      rowKey: `subtotal-${g}`,
      levelName: ROOT_LEVEL,
      kind: "subtotal",
      columns: { id: `subtotal-${g}`, name: `subtotal ${g + 1}`, qty, price },
    });
  }
  nodes.push({
    rowKey: "closing",
    levelName: ROOT_LEVEL,
    kind: "closing",
    columns: { id: "closing", name: "closing balance", qty: totalQty, price: totalPrice },
  });
  return {
    nodes,
    footerRows: [
      { rowKey: "total", columns: { name: "total", qty: totalQty, price: totalPrice } },
    ],
  };
}

const DEEP_CHAIN = 10;

function treeDeep(rows: number, next: () => FixtureRecord): TreeNode[] {
  const nodes: TreeNode[] = [];
  const roots = Math.min(3, rows);
  const childCount = new Map<string, number>();
  const childKey = (parent: string): string => {
    const n = childCount.get(parent) ?? 0;
    childCount.set(parent, n + 1);
    return `${parent}-${n}`;
  };
  const tails: { key: string; depth: number }[] = [];
  for (let r = 0; r < roots; r++) {
    const key = `r-${r}`;
    nodes.push(dataNode(ROOT_LEVEL, key, next(), { [PARENT_KEY_FIELD]: null }));
    tails.push({ key, depth: 0 });
  }
  for (let i = roots; i < rows; i++) {
    const r = (i - roots) % roots;
    const tail = tails[r]!;
    const rootKey = `r-${r}`;
    const parent = tail.depth >= DEEP_CHAIN ? { key: rootKey, depth: 0 } : tail;
    const key = childKey(parent.key);
    nodes.push(dataNode(ROOT_LEVEL, key, next(), { [PARENT_KEY_FIELD]: parent.key }));
    tails[r] = { key, depth: parent.depth + 1 };
  }
  return nodes;
}

function treeWide(rows: number, next: () => FixtureRecord): TreeNode[] {
  const nodes: TreeNode[] = [];
  const roots = Math.ceil(rows / 5);
  let made = 0;
  for (let r = 0; r < roots && made < rows; r++) {
    const key = `r-${r}`;
    nodes.push(dataNode(ROOT_LEVEL, key, next(), { [PARENT_KEY_FIELD]: null }));
    made++;
    for (let c = 0; c < 4 && made < rows; c++) {
      nodes.push(
        dataNode(ROOT_LEVEL, `${key}-${c}`, next(), { [PARENT_KEY_FIELD]: key }),
      );
      made++;
    }
  }
  return nodes;
}

const MIXED_MAX_DEPTH = 7;

function treeMixed(
  rows: number,
  next: () => FixtureRecord,
  structure: () => number,
): TreeNode[] {
  const nodes: TreeNode[] = [];
  const placed: { key: string; depth: number }[] = [];
  const childCount = new Map<string, number>();
  let rootCount = 0;
  for (let i = 0; i < rows; i++) {
    const candidates = placed.filter((p) => p.depth < MIXED_MAX_DEPTH);
    const newRoot = i === 0 || candidates.length === 0 || structure() < 1 / 12;
    if (newRoot) {
      const key = `r-${rootCount++}`;
      nodes.push(dataNode(ROOT_LEVEL, key, next(), { [PARENT_KEY_FIELD]: null }));
      placed.push({ key, depth: 0 });
      continue;
    }
    const parent = candidates[intBelow(structure, candidates.length)]!;
    const n = childCount.get(parent.key) ?? 0;
    childCount.set(parent.key, n + 1);
    const key = `${parent.key}-${n}`;
    nodes.push(dataNode(ROOT_LEVEL, key, next(), { [PARENT_KEY_FIELD]: parent.key }));
    placed.push({ key, depth: parent.depth + 1 });
  }
  return nodes;
}

function nested(
  rows: number,
  next: () => FixtureRecord,
  structure: () => number,
): TreeNode[] {
  const items = Math.max(1, Math.round(rows / 10));
  return range(items).map((i) => {
    const itemKey = `r-${i}`;
    const lines = range(intBelow(structure, 5)).map((l) => {
      const lineKey = `${itemKey}-${l}`;
      const notes = range(intBelow(structure, 3)).map((n) =>
        dataNode("notes", `${lineKey}-${n}`, next()),
      );
      return { ...dataNode("lines", lineKey, next()), children: { notes } };
    });
    return { ...dataNode(ROOT_LEVEL, itemKey, next()), children: { lines } };
  });
}
