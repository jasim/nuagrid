// The grid schema for each shape and interaction preset: the levels, the
// columns, and the tree or expansion column where the shape needs one.
// Columns come from ../shared/columns.json, so specs that import
// that file see the same ids and kinds. The order each level was built with
// (checkbox, extended and wide columns included) is published as the column
// plan, `window.__nuagridFixtureColumns`, which specs read as the expected
// order.

import {
  withRowExpansionColumn,
  withTreeColumn,
  type ColumnSchema,
  type GridInteractionConfig,
  type GridSchema,
  type LevelSchema,
  type RowHeaderColumn,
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
import columnsJson from "../shared/columns.json";
import { PARENT_KEY_FIELD, ROOT_LEVEL } from "./dataset";
import type { DebugRecorders } from "../../../packages/grid/testing";
import type { Scenario } from "./params";
import type { ExtendedColumns } from "./extended";
import { buildWideColumns } from "./wide";
import { GRID_HAS_FROZEN_COLUMNS } from "./virtualization";

type ColumnSpec = {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly editable: boolean;
};

const ROW_SELECTION_COLUMN = columnsJson.rowSelectionColumn;

declare global {
  interface Window {
    /**
     * Test-only view of the column plan the last `buildSchema` call built:
     * per level name, the column ids in the order the level was given them
     * (the row-selection checkbox column first under presets that store row
     * selection, then shared/columns.json, the `columns=extended` lookups and
     * the `wide=N` columns). Specs read it as the expected column order
     * (`completeRows`) and as "this level stores row selection"
     * (`escapeClears`). The grid never sees it.
     */
    __nuagridFixtureColumns?: Readonly<Record<string, readonly string[]>>;
  }
}

/**
 * `clickActivation=1`: the column whose cells get a cell activation that
 * starts on a click, on every level. `id` is never a tree or expansion
 * column (those carry their own activation) and is not editable, so a click
 * there opens no editor either way. The activation does nothing: it exists
 * so a click on the cell is the cell's own action (the controller's
 * `activateCell` path, interaction/controller.ts), not a row activation.
 */
const CLICK_ACTIVATION_COLUMN = "id";

const CLICK_ACTIVATION = {
  startsOn: ["click"],
  describe: "Fixture click action",
  run: () => {},
} as const satisfies NonNullable<ColumnPresetOptions["activation"]>;

/**
 * Whether the preset stores row selection independently of the cursor. Same
 * rule as the grid's internal `storedRowSelectionMode(...) !== null`, which is
 * not exported.
 */
export function hasStoredRowSelection(interaction: GridInteractionConfig): boolean {
  const selectedRows = interaction.selectedRows;
  return selectedRows.kind === "enabled" && selectedRows.sync.kind === "independent";
}

/** The render counters the schema calls (the bridge's page-level recorders). */
export type RenderRecorders = Pick<DebugRecorders, "recordRowRender" | "recordCellRender">;

function presetColumn(spec: ColumnSpec, state: RenderRecorders, clickActivation: boolean): ColumnSchema {
  const options: ColumnPresetOptions<{ cardRole?: string }> = {
    id: spec.id,
    name: spec.name,
    edit: spec.editable ? "default" : "none",
    ...(clickActivation && spec.id === CLICK_ACTIVATION_COLUMN ? { activation: CLICK_ACTIVATION } : {}),
    // Counts each cell render and changes nothing on screen.
    renderCell: (props: PresetCellRenderProps) => {
      state.recordCellRender(props.row.id, props.column.id);
      return props.defaultContent;
    },
    ...(spec.id === columnsJson.cardTitle ? { meta: { cardRole: "title" } } : {}),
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
      throw new Error(`fixture: unknown column kind ${spec.kind}`);
  }
}

export function buildSchema(
  scenario: Scenario,
  state: RenderRecorders,
  extended: ExtendedColumns | null = null,
): GridSchema {
  const shape = columnsJson.shapes[scenario.shape] as {
    levels: string[];
    treeColumn?: string;
    expansionColumn?: string;
    parentKeyField?: string;
    childLevels?: Record<string, string[]>;
    aggregates?: Record<string, ColumnSchema["aggregate"]>;
  };
  const withCheckbox = hasStoredRowSelection(scenario.interaction);
  // A row header is declared only under presets that store row selection
  // independently (the checkbox column is then the left-most column). Every
  // other preset gets "none": a cell-grid preset without stored selection
  // throws at createGridRuntime on any row header, and the row-list presets
  // that follow the active row have no checkbox column to carry one.
  const rowHeaderColumn: RowHeaderColumn = withCheckbox
    ? { column: ROW_SELECTION_COLUMN }
    : "none";

  const levels: Record<string, LevelSchema> = {};
  for (const levelName of shape.levels) {
    const specs = (columnsJson.levels as Record<string, { columns: ColumnSpec[] }>)[
      levelName
    ]!.columns;
    const childLevels = shape.childLevels?.[levelName] ?? [];
    const columns = specs.map((spec) => {
      const aggregate = shape.aggregates?.[spec.id];
      const preset = presetColumn(spec, state, scenario.clickActivation);
      const column = aggregate ? { ...preset, aggregate } : preset;
      if (spec.id === shape.treeColumn) return withTreeColumn(column);
      if (spec.id === shape.expansionColumn && childLevels.length > 0) {
        return withRowExpansionColumn(column);
      }
      return column;
    });
    // `columns=extended`: the lookup columns after the default ones.
    if (extended) columns.push(...extended.columns);
    // `wide=N`: generated columns after those (src/wide.ts).
    if (scenario.wide > 0) columns.push(...buildWideColumns(scenario.wide, state));
    levels[levelName] = {
      name: levelName,
      rowHeaderColumn,
      columns: withCheckbox
        ? [rowSelectionColumn({ id: ROW_SELECTION_COLUMN, header: "checkbox" }), ...columns]
        : columns,
      options: { allowPhantoms: scenario.drafts },
      childLevels,
      ...(shape.parentKeyField ? { tree: { parentKeyField: PARENT_KEY_FIELD } } : {}),
      // `frozen=N`: the grid's own frozen columns (src/virtualization.tsx).
      ...(GRID_HAS_FROZEN_COLUMNS && scenario.frozen > 0 ? { frozenColumns: scenario.frozen } : {}),
      // Counts data-row renders; adds no attribute.
      rowAttributes: (row) => {
        state.recordRowRender(row.id);
        return {};
      },
    };
  }
  // Rewritten by every build, so a remount or a rebuilt schema replaces it.
  if (typeof window !== "undefined") {
    const plan: Record<string, readonly string[]> = {};
    for (const [name, level] of Object.entries(levels)) plan[name] = Object.freeze(level.columns.map((c) => String(c.id)));
    window.__nuagridFixtureColumns = Object.freeze(plan);
  }
  return { rootLevel: ROOT_LEVEL, levels };
}
