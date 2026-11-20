import type { CellRenderProps } from "../../core/types/schema";
import type { CurrencyPreset, NumberPreset, PercentagePreset } from "../preset";
import type { ColumnPresetCellRenderRuntime } from "../runtime";
import { cn } from "../../core/react/internal/class-names";
import parts from "../parts.module.css";

export function NumericCell({
  value,
  text,
  preset,
}: Omit<CellRenderProps, "value"> & {
  value: number | null;
  text: string;
  runtime: ColumnPresetCellRenderRuntime;
  preset: NumberPreset | CurrencyPreset | PercentagePreset;
}) {
  const display =
    preset.kind === "number"
      ? preset.number
      : preset.kind === "currency"
        ? preset.currency
        : preset.percentage;
  const isEmpty = value === null || value === 0;

  let tone: NumericTone;
  if (text === "·") {
    tone = "placeholder";
  } else if (isEmpty) {
    tone = "empty";
  } else if (display.strong) {
    tone = "strong";
  } else if (display.colorRule === "positive") {
    tone = "positive";
  } else if (display.colorRule === "negative") {
    tone = "negative";
  } else if (display.colorRule === "signed") {
    tone = value > 0 ? "positive" : value < 0 ? "negative" : "empty";
  } else {
    tone = "plain";
  }

  return (
    <span className={cn(parts.mono, parts.numericCell)} data-tone={tone}>
      {text}
    </span>
  );
}

/**
 * How a numeric cell's text is colored and weighted: `placeholder` for the
 * dot a column shows for zero, `empty` for null and zero, `plain` for any other
 * value, `strong` for a column that emphasizes every value, and `positive`
 * or `negative` for a value the column's color rule marks.
 */
type NumericTone =
  "placeholder" | "empty" | "plain" | "strong" | "positive" | "negative";
