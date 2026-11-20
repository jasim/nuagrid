import { Check, X } from "lucide-react";
import type { CellRenderProps } from "../../core/types/schema";
import type { BooleanPreset } from "../preset";
import type { ColumnPresetCellRenderRuntime } from "../runtime";
import parts from "../parts.module.css";

export function BooleanCell({
  value,
}: Omit<CellRenderProps, "value"> & {
  value: boolean;
  runtime: ColumnPresetCellRenderRuntime;
  preset: BooleanPreset;
}) {
  return (
    <span className={parts.booleanCell}>
      {value === true ? (
        <Check
          aria-label="true"
          className={parts.booleanIcon}
          data-value="true"
        />
      ) : (
        <X
          aria-label="false"
          className={parts.booleanIcon}
          data-value="false"
        />
      )}
    </span>
  );
}
