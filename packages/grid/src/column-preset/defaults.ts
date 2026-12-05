import type { ComponentType, ReactNode } from "react";
import type {
  CellEditBehavior,
  CellEditGesture,
  CellEditorProps,
  CellTextContext,
  ParseResult,
  CellRenderProps,
} from "../core/types/schema";
import type { ColumnAlign, ColumnPresetKind, ColumnWidth } from "./types";
import type { ColumnPreset } from "./preset";
import type { ColumnPresetRuntime } from "./runtime";
import {
  formatCurrency,
  formatDate,
  formatNumber,
  formatPercentage,
  formatText,
  formatTimestamp,
} from "./format";
import { finiteNumericValue } from "./numeric";
import {
  parseBoolean,
  parseDate,
  parseNumericInput,
  parseText,
  parseTimestamp,
} from "./parse";
import { TextEditor } from "./editors/TextEditor";
import { NumericEditor } from "./editors/NumericEditor";
import { DateEditor } from "./editors/DateEditor";
import { TimestampEditor } from "./editors/TimestampEditor";
import { BooleanEditor } from "./editors/BooleanEditor";
import { SelectEditor } from "./editors/SelectEditor";
import { LookupValueEditor } from "./editors/LookupValueEditor";
import { renderWithPresetRuntime } from "./render";
import { displayTimeZone } from "./display-zone";

export type KindDefaults = {
  align: ColumnAlign;
  width: ColumnWidth;
  edit?: (preset: ColumnPreset) => CellEditBehavior;
  sortable: boolean;
  groupable: boolean;
  format: (value: unknown) => string;
  parse: (value: string, context: CellTextContext) => ParseResult;
  compare: (a: unknown, b: unknown) => number;
  renderer: (
    column: ColumnPresetRuntime<unknown>,
  ) => (props: CellRenderProps) => ReactNode;
  editor?: (preset: ColumnPreset) => ComponentType<CellEditorProps>;
};

const textCompare = (a: unknown, b: unknown) =>
  formatText(a).localeCompare(formatText(b));

const numberCompare = (a: unknown, b: unknown) => {
  const an = finiteNumericValue(a);
  const bn = finiteNumericValue(b);
  if (an !== null && bn !== null) return an - bn;
  return textCompare(a, b);
};

export function defaultsFor(kind: ColumnPresetKind): KindDefaults {
  switch (kind) {
    case "identifier":
      return base({
        align: "left",
        width: "compact",
        edit: undefined,
        groupable: false,
      });
    case "number":
      return base({
        align: "right",
        width: "numeric",
        groupable: false,
        format: formatNumber,
        parse: parseNumericInput,
        compare: numberCompare,
        editor: () => NumericEditor,
      });
    case "currency":
      return base({
        align: "right",
        width: "numeric",
        groupable: false,
        format: formatCurrency,
        parse: parseNumericInput,
        compare: numberCompare,
        editor: () => NumericEditor,
      });
    case "percentage":
      return base({
        align: "right",
        width: "numeric",
        groupable: false,
        format: formatPercentage,
        parse: parseNumericInput,
        compare: numberCompare,
        editor: () => NumericEditor,
      });
    case "date":
      return base({
        align: "left",
        width: "date",
        format: (value) => formatDate(value, displayTimeZone()),
        parse: parseDate,
        editor: () => DateEditor,
      });
    case "timestamp":
      // No date-picker editor: `<input type="date">` has nowhere to put the
      // time component, so offering one would quietly drop it on commit.
      return base({
        align: "left",
        width: "timestamp",
        format: (value) => formatTimestamp(value, displayTimeZone()),
        parse: (value) => parseTimestamp(value, displayTimeZone()),
        editor: () => TimestampEditor,
      });
    case "boolean":
      return base({
        align: "center",
        width: "compact",
        parse: parseBoolean,
        editor: () => BooleanEditor,
      });
    case "select":
      return base({
        align: "left",
        width: "enum",
        editor: () => SelectEditor,
      });
    case "foreignKey":
    case "lookupValue":
      return base({
        align: "left",
        width: "foreignKey",
        editor: () => LookupValueEditor,
      });
    case "text":
      return base({});
    default:
      return base({ width: "content" });
  }
}

function base(overrides: Partial<KindDefaults>): KindDefaults {
  return {
    align: "left",
    width: "fill",
    sortable: true,
    groupable: true,
    edit: (preset) => ({
      editor: (overrides.editor ?? (() => TextEditor))(preset),
      startsOn: DEFAULT_PRESET_EDIT_GESTURES,
    }),
    format: formatText,
    parse: parseText,
    compare: textCompare,
    renderer: renderWithPresetRuntime,
    editor: () => TextEditor,
    ...overrides,
  };
}

export const DEFAULT_PRESET_EDIT_GESTURES: readonly CellEditGesture[] = [
  "enter",
  "type",
  "doubleClick",
];
