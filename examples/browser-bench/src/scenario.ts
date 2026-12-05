// The bench's datasets and schemas. The `flat`, `tree-mixed` and `nested`
// rows are the property fixture's seeded datasets (same seed, same rows). The
// wide datasets, the expand dataset and the per-level wide schema are the
// bench's own.

import {
  withRowExpansionColumn,
  withTreeColumn,
  type ColumnSchema,
  type GridSchema,
  type LevelSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  boolean,
  currency,
  date,
  identifier,
  number,
  rowSelectionColumn,
  select,
  text,
  type ColumnPresetOptions,
  type PresetCellRenderProps,
} from "@nuagrid/grid/column-preset";
import columnsJson from "../../property-fixture/shared/columns.json";
import words from "../../property-fixture/shared/words.json";
import { buildDataset } from "../../property-fixture/src/dataset";
import { intBelow, mulberry32 } from "../../property-fixture/src/random";
import type { BenchParams } from "./params";

export const ROOT_LEVEL = "items";
const PARENT_KEY_FIELD = "parent_id";
const ROW_SELECTION_COLUMN = columnsJson.rowSelectionColumn;
const WORDS: readonly string[] = words.words;

/** Cells in one default row: the checkbox column and the seven data columns. */
export const DEFAULT_CELLS_PER_ROW = 8;

type ColumnSpec = { id: string; name: string; kind: string; editable: boolean };

export type BuiltScenario = {
  readonly schema: GridSchema;
  readonly nodes: readonly TreeNode[];
  /** Root row count, for the report. */
  readonly rootRows: number;
  /** All nodes in the dataset, every level. */
  readonly totalNodes: number;
  /** The row id the expand scenario expands (`expand` only). */
  readonly expandRowKey: string | null;
};

// ---------- columns ----------

function cellRenderer(plain: boolean) {
  // `plain=1`: the cell is its value as text, with no preset chrome around it.
  // Otherwise the preset's own content, untouched.
  return plain
    ? (props: PresetCellRenderProps) => {
        const value = props.value;
        return value === null || value === undefined ? "" : String(value);
      }
    : undefined;
}

function presetColumn(spec: ColumnSpec, plain: boolean, width?: "content"): ColumnSchema {
  const renderCell = cellRenderer(plain);
  const options: ColumnPresetOptions = {
    id: spec.id,
    name: spec.name,
    edit: spec.editable ? "default" : "none",
    ...(renderCell ? { renderCell } : {}),
    ...(width ? { width } : {}),
  };
  switch (spec.kind) {
    case "identifier":
      return identifier(options);
    case "text":
      return text(options);
    case "number":
      return number(options);
    case "currency":
      return currency(options);
    case "date":
      return date(options);
    case "boolean":
      return boolean(options);
    case "select":
      return select({ ...options, options: columnsJson.selectOptions });
    default:
      throw new Error(`bench: unknown column kind ${spec.kind}`);
  }
}

/**
 * The wide column cycle: half content-sized (text set to `content`, select is
 * `enum`, boolean is `compact`, all ending in `max-content`), half fixed
 * (`numeric` and `date` tracks).
 */
const WIDE_KINDS = [
  { kind: "text", content: true },
  { kind: "number", content: false },
  { kind: "select", content: false },
  { kind: "date", content: false },
  { kind: "boolean", content: false },
  { kind: "currency", content: false },
  { kind: "text", content: true },
  { kind: "number", content: false },
] as const;

export function wideColumnSpecs(cols: number): (ColumnSpec & { content: boolean })[] {
  return Array.from({ length: cols }, (_, i) => {
    const k = WIDE_KINDS[i % WIDE_KINDS.length]!;
    return { id: `c${i}`, name: `C${i}`, kind: k.kind, editable: true, content: k.content };
  });
}

function wideValue(kind: string, rng: () => number): unknown {
  switch (kind) {
    case "text":
      return `${WORDS[intBelow(rng, WORDS.length)]} ${WORDS[intBelow(rng, WORDS.length)]}`;
    case "number":
      return intBelow(rng, 100000);
    case "currency":
      return intBelow(rng, 10000000);
    case "select":
      return 1 + intBelow(rng, columnsJson.selectOptions.length);
    case "date": {
      const day = 1 + intBelow(rng, 28);
      const month = 1 + intBelow(rng, 12);
      return `2026-${month < 10 ? "0" : ""}${month}-${day < 10 ? "0" : ""}${day}`;
    }
    case "boolean":
      return rng() < 0.5;
    default:
      return null;
  }
}

function wideColumnsFor(
  specs: readonly (ColumnSpec & { content: boolean })[],
  rng: () => number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const spec of specs) out[spec.id] = wideValue(spec.kind, rng);
  return out;
}

function asList(value: TreeNode | readonly TreeNode[] | undefined): readonly TreeNode[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value as TreeNode];
}

// ---------- levels ----------

function defaultSpecs(levelName: string): ColumnSpec[] {
  return (columnsJson.levels as Record<string, { columns: ColumnSpec[] }>)[levelName]!.columns;
}

/** `noRowHeader=1` drops the checkbox column (set once per page). */
let withRowHeader = true;

function level(
  name: string,
  columns: ColumnSchema[],
  extra: Pick<Partial<LevelSchema>, "childLevels" | "tree" | "defaultExpanded"> = {},
): LevelSchema {
  return {
    name,
    // The default interaction preset stores row selection, so every level
    // gets the checkbox column as its row header, as on the property fixture.
    rowHeaderColumn: withRowHeader ? { column: ROW_SELECTION_COLUMN } : "none",
    columns: withRowHeader
      ? [rowSelectionColumn({ id: ROW_SELECTION_COLUMN, header: "checkbox" }), ...columns]
      : columns,
    childLevels: [],
    options: {},
    ...extra,
  };
}

// ---------- scenarios ----------

export function buildScenario(params: BenchParams): BuiltScenario {
  const { plain } = params;
  withRowHeader = !params.noRowHeader;
  switch (params.dataset) {
    case "flat":
    case "cells": {
      const rows =
        params.dataset === "cells"
          ? Math.max(1, Math.round(params.cells / (DEFAULT_CELLS_PER_ROW - (params.noRowHeader ? 1 : 0))))
          : params.rows;
      const { nodes } = buildDataset("flat", rows, params.seed);
      const columns = defaultSpecs(ROOT_LEVEL).map((s) => presetColumn(s, plain));
      return {
        schema: { rootLevel: ROOT_LEVEL, levels: { [ROOT_LEVEL]: level(ROOT_LEVEL, columns) } },
        nodes,
        rootRows: nodes.length,
        totalNodes: nodes.length,
        expandRowKey: null,
      };
    }
    case "tree-mixed": {
      const { nodes } = buildDataset("tree-mixed", params.rows, params.seed);
      const columns = defaultSpecs(ROOT_LEVEL).map((s) => {
        const column = presetColumn(s, plain);
        return s.id === "name" ? withTreeColumn(column) : column;
      });
      return {
        schema: {
          rootLevel: ROOT_LEVEL,
          levels: {
            // Tree levels start expanded by default: every row is displayed.
            [ROOT_LEVEL]: level(ROOT_LEVEL, columns, {
              tree: { parentKeyField: PARENT_KEY_FIELD },
              defaultExpanded: true,
            }),
          },
        },
        nodes,
        rootRows: nodes.filter((n) => n.columns[PARENT_KEY_FIELD] === null).length,
        totalNodes: nodes.length,
        expandRowKey: null,
      };
    }
    case "nested":
    case "nested-wide": {
      const { nodes: baseNodes } = buildDataset("nested", params.rows, params.seed);
      const wide = params.dataset === "nested-wide";
      const lineSpecs = wide ? wideColumnSpecs(params.cols) : null;
      const rng = mulberry32((params.seed ^ 0x2545f491) >>> 0);
      const nodes: TreeNode[] = wide
        ? baseNodes.map((item) => ({
            ...item,
            children: {
              lines: asList(item.children?.lines).map((line) => ({
                ...line,
                columns: { id: line.columns.id, ...wideColumnsFor(lineSpecs!, rng) },
              })),
            },
          }))
        : (baseNodes as TreeNode[]);
      const expandable = (levelName: string) =>
        defaultSpecs(levelName).map((s) => {
          const column = presetColumn(s, plain);
          return s.id === "name" && levelName !== "notes" ? withRowExpansionColumn(column) : column;
        });
      const lineColumns = lineSpecs
        ? [
            presetColumn({ id: "id", name: "Id", kind: "identifier", editable: false }, plain),
            ...lineSpecs.map((s) => presetColumn(s, plain, s.content ? "content" : undefined)),
          ]
        : expandable("lines");
      // Every level starts expanded, so every node is displayed.
      const levels: Record<string, LevelSchema> = {
        items: level("items", expandable("items"), {
          childLevels: ["lines"],
          defaultExpanded: true,
        }),
        lines: level("lines", lineColumns, {
          childLevels: wide ? [] : ["notes"],
          defaultExpanded: !wide,
        }),
      };
      if (!wide) levels.notes = level("notes", expandable("notes"));
      let total = 0;
      const count = (list: readonly TreeNode[]) => {
        for (const n of list) {
          total++;
          for (const children of Object.values(n.children ?? {})) count(asList(children));
        }
      };
      count(nodes);
      return {
        schema: { rootLevel: ROOT_LEVEL, levels },
        nodes,
        rootRows: nodes.length,
        totalNodes: total,
        expandRowKey: null,
      };
    }
    case "wide": {
      const specs = wideColumnSpecs(params.cols);
      const rng = mulberry32(params.seed >>> 0);
      const nodes: TreeNode[] = Array.from({ length: params.rows }, (_, i) => ({
        rowKey: `r-${i}`,
        levelName: ROOT_LEVEL,
        columns: { id: `r-${i}`, ...wideColumnsFor(specs, rng) },
      }));
      const columns = [
        presetColumn({ id: "id", name: "Id", kind: "identifier", editable: false }, plain),
        ...specs.map((s) => presetColumn(s, plain, s.content ? "content" : undefined)),
      ];
      return {
        schema: { rootLevel: ROOT_LEVEL, levels: { [ROOT_LEVEL]: level(ROOT_LEVEL, columns) } },
        nodes,
        rootRows: nodes.length,
        totalNodes: nodes.length,
        expandRowKey: null,
      };
    }
    case "expand": {
      // `rows` collapsed roots; the first has `children` leaf children. The
      // level starts collapsed, so the bench measures one expand.
      const { nodes: flat } = buildDataset("flat", params.rows + params.children, params.seed);
      const nodes: TreeNode[] = [];
      for (let i = 0; i < params.rows; i++) {
        const src = flat[i]!;
        nodes.push({
          rowKey: `r-${i}`,
          levelName: ROOT_LEVEL,
          columns: { ...src.columns, id: `r-${i}`, [PARENT_KEY_FIELD]: null },
        });
      }
      for (let c = 0; c < params.children; c++) {
        const src = flat[params.rows + c]!;
        const key = `r-0-${c}`;
        nodes.push({
          rowKey: key,
          levelName: ROOT_LEVEL,
          columns: { ...src.columns, id: key, [PARENT_KEY_FIELD]: "r-0" },
        });
      }
      const columns = defaultSpecs(ROOT_LEVEL).map((s) => {
        const column = presetColumn(s, plain);
        return s.id === "name" ? withTreeColumn(column) : column;
      });
      return {
        schema: {
          rootLevel: ROOT_LEVEL,
          levels: {
            [ROOT_LEVEL]: level(ROOT_LEVEL, columns, {
              tree: { parentKeyField: PARENT_KEY_FIELD },
              defaultExpanded: false,
            }),
          },
        },
        nodes,
        rootRows: params.rows,
        totalNodes: nodes.length,
        expandRowKey: "r-0",
      };
    }
  }
}
