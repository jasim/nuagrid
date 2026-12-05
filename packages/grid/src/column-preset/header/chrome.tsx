import type { CSSProperties } from "react";
import { defaultGridLevelChrome, type GridLevelChrome } from "../../core/react";
import { cn } from "../../core/react/internal/class-names";
import type { PresetChromeOptions } from "../types";
import { templateColumns } from "../width";
import {
  loadColumnSizingOverrides,
  resolveColumnSizing,
} from "../column-sizing";
import styles from "../column-preset.module.css";
import { PresetEmptyLevel, PresetLevelStatusBand } from "../LevelStateChrome";
import { ColumnPresetHeader } from "./ColumnPresetHeader";
import { ColumnPresetSelectionSummary } from "../SelectionSummary";
import { geometryColumnsFor } from "../geometry-columns";
import { fillFloors, headerFloorPx } from "../header-floor";


export function chrome<TMeta = unknown, TFilter = unknown>(
  options: PresetChromeOptions<TMeta, TFilter> = {},
): GridLevelChrome {
  return {
    ...defaultGridLevelChrome,
    renderStatus: ({ path, retry }) => (
      <PresetLevelStatusBand path={path} retry={retry} />
    ),
    renderEmpty: ({ path }) => <PresetEmptyLevel path={path} />,
    renderSelectionSummary: (context) => (
      <ColumnPresetSelectionSummary {...context} />
    ),
    renderHeader: ({
      path,
      levelName,
      presentation,
      schema,
      rowHeaderColumn,
      headerWidth,
    }) =>
      presentation === "tabular" ? (
        <ColumnPresetHeader
          path={path}
          levelName={levelName}
          schema={schema}
          rowHeaderColumn={rowHeaderColumn}
          options={options}
          headerWidth={headerWidth}
        />
      ) : null,
    levelContainerClassName: (context) =>
      cn(
        styles.presetGrid,
        typeof options.levelClassName === "function"
          ? options.levelClassName(context)
          : options.levelClassName,
      ),
    levelColumnWidths: (context) => {
      const sizing = resolveColumnSizing(options.columnSizing, context);
      const overrides = loadColumnSizingOverrides(sizing, context.schema);
      const input = geometryColumnsFor(context.schema, {
        overrides,
        minWidths: sizing.minWidths,
        minPx: sizing.minPx,
        rowHeaderGutter: context.rowHeaderGutter ?? undefined,
        frozenCount:
          (context.rowHeaderGutter ? 1 : 0) + context.frozenDataColumns,
        cellPaddingPx: context.cellPaddingPx,
      });
      // A content-sized column is at least as wide as its header: the label
      // in the header's own font, its padding, the sort indicator and, when
      // the column has one, the menu button.
      const byId = new Map(context.schema.map((c) => [c.id, c]));
      return {
        ...input,
        columns: input.columns.map((entry) => {
          if (entry.width.kind === "px") return entry;
          const column = byId.get(entry.colId);
          if (!column) return entry;
          const header = headerFloorPx(column, options, context.headerWidth);
          // A `fill` column shares the viewport's leftover width. A wide level
          // has none, and a floor of 0 would draw the column 0 px wide; its
          // header width is the floor (the CSS track list below uses the
          // same floor when the level is not virtualized).
          if (entry.width.kind === "fill") {
            return {
              ...entry,
              width: {
                kind: "fill" as const,
                minPx: Math.max(entry.width.minPx, header),
              },
            };
          }
          const rule = entry.width.rule;
          return {
            ...entry,
            width: {
              kind: "content" as const,
              rule: {
                ...rule,
                headerText: undefined,
                minPx: Math.max(rule.minPx, header),
              },
            },
          };
        }),
      };
    },
    levelContainerStyle: ({ path, levelName, schema, headerWidth }) => {
      const sizing = resolveColumnSizing(options.columnSizing, {
        path,
        levelName,
        schema,
      });
      const overrides = loadColumnSizingOverrides(sizing, schema);
      return {
        "--nua-grid-template-columns": templateColumns(
          schema,
          overrides,
          sizing.minWidths,
          headerWidth && fillFloors(schema, options, headerWidth),
        ),
      } as CSSProperties;
    },
  };
}
