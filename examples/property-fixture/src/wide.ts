// `wide=N`: generated columns appended to every level, so the level has N
// columns in all (the 7 default ones first). Test-only, for the
// virtualization properties and the browser bench.
//
// The generated columns cycle through kinds that size differently, so a
// column window meets both kinds of track:
//
//   text      content-sized (width `content`: a bare `max-content` track)
//   number    fixed (`minmax(80px, 112px)`)
//   date      fixed (`minmax(112px, 128px)`)
//   select    content-sized with a floor (`enum`)
//   currency  fixed
//   boolean   fixed
//
// Ids are `w<index>` (index from 7, zero-padded to 3 digits), in order.
// Values come from a hash of the row key and the column id: no draw from the
// record stream, so the default columns hold the same values with or without
// `wide`. Text values are one to four words, so content-sized widths vary
// from row to row, which is what makes a column window's widths unstable.

import type { ColumnSchema, TreeNode } from "@nuagrid/grid";
import {
  boolean,
  currency,
  date,
  number,
  select,
  text,
  type PresetCellRenderProps,
} from "@nuagrid/grid/column-preset";
import columnsJson from "../shared/columns.json";
import words from "../shared/words.json";
import wideJson from "../shared/wide.json";
import type { Dataset } from "./dataset";
import type { RenderRecorders } from "./schema";

const BASE_COLUMNS = wideJson.baseColumns;
type WideKind = "text" | "number" | "date" | "select" | "currency" | "boolean";
const KINDS = wideJson.kinds as WideKind[];

export type WideColumnSpec = { readonly id: string; readonly kind: WideKind };

/** The generated column specs for `wide=N`, in order (empty for N <= 7). */
export function wideColumnSpecs(wide: number): WideColumnSpec[] {
  const out: WideColumnSpec[] = [];
  for (let i = BASE_COLUMNS; i < wide; i++) {
    out.push({ id: "w" + String(i).padStart(3, "0"), kind: KINDS[(i - BASE_COLUMNS) % KINDS.length]! });
  }
  return out;
}

export function buildWideColumns(wide: number, state: RenderRecorders): ColumnSchema[] {
  const renderCell = (props: PresetCellRenderProps) => {
    state.recordCellRender(props.row.id, props.column.id);
    return props.defaultContent;
  };
  return wideColumnSpecs(wide).map((spec) => {
    const options = { id: spec.id, name: spec.id.toUpperCase(), edit: "default" as const, renderCell };
    switch (spec.kind) {
      case "text":
        // `content`, not the text preset's default `fill`: a `fill` track
        // gets no width once the level is wider than its container.
        return text({ ...options, width: "content" });
      case "number":
        return number(options);
      case "date":
        return date(options);
      case "select":
        return select({ ...options, options: columnsJson.selectOptions });
      case "currency":
        return currency(options);
      case "boolean":
        return boolean(options);
    }
  });
}

function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const WORDS: readonly string[] = words.words;

function value(kind: WideKind, key: string): unknown {
  const h = hash(key);
  switch (kind) {
    case "text": {
      const n = 1 + (h % 4);
      const out: string[] = [];
      for (let i = 0; i < n; i++) out.push(WORDS[hash(key + ":" + i) % WORDS.length]!);
      return out.join(" ");
    }
    case "number":
      return h % 1000;
    case "date": {
      const day = 1 + (h % 28);
      const month = 1 + ((h >>> 8) % 12);
      return `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
    case "select":
      return columnsJson.selectOptions[h % columnsJson.selectOptions.length]!.value;
    case "currency":
      return h % 100000;
    case "boolean":
      return h % 2 === 0;
  }
}

function widenNode(node: TreeNode, specs: readonly WideColumnSpec[]): TreeNode {
  const children = node.children
    ? Object.fromEntries(
        Object.entries(node.children).map(([name, v]) => [
          name,
          Array.isArray(v) ? v.map((n) => widenNode(n, specs)) : widenNode(v as TreeNode, specs),
        ]),
      )
    : undefined;
  // Opening, subtotal and closing rows keep only their own columns.
  if (node.kind !== undefined) return children ? { ...node, children } : node;
  const extra: Record<string, unknown> = {};
  for (const spec of specs) extra[spec.id] = value(spec.kind, spec.id + ":" + node.rowKey);
  return { ...node, columns: { ...node.columns, ...extra }, ...(children ? { children } : {}) };
}

export function withWideValues(dataset: Dataset, wide: number): Dataset {
  const specs = wideColumnSpecs(wide);
  if (specs.length === 0) return dataset;
  return { ...dataset, nodes: dataset.nodes.map((n) => widenNode(n, specs)) };
}
