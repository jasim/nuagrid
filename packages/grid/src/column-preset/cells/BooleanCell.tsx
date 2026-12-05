import { Check, X } from "lucide-react";
import type { CellRenderProps } from "../../core/types/schema";
import { isEmptyCellValue } from "../../core/types/level-row";
import type { BooleanPreset } from "../preset";
import type { ColumnPresetCellRenderRuntime } from "../runtime";
import parts from "../parts.module.css";

export function BooleanCell({
  value,
  runtime,
}: CellRenderProps & {
  runtime: ColumnPresetCellRenderRuntime;
  preset: BooleanPreset;
}) {
  if (value === true) {
    return (
      <span className={parts.booleanCell}>
        <Check
          aria-label="true"
          className={parts.booleanIcon}
          data-value="true"
        />
      </span>
    );
  }
  if (value === false) {
    return (
      <span className={parts.booleanCell}>
        <X
          aria-label="false"
          className={parts.booleanIcon}
          data-value="false"
        />
      </span>
    );
  }
  if (isEmptyCellValue(value)) return null;
  // A value that is not a boolean (`1`, `"t"` from a database) is shown as
  // its text, muted, as the other kinds show a value they cannot read.
  return (
    <span className={parts.mutedText}>{runtime.valueCodec.format(value)}</span>
  );
}
