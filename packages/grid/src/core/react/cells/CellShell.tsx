import type { MouseEvent, ReactNode } from "react";
import type { CellSelectionStatus } from "../../types/selection";
import type { ColumnSchema } from "../../types/schema";
import type { CellWriteState } from "../../data-sources/types";
import { gridCellIdentityAttrs } from "../internal/dom-targets";
import { placementAttrs } from "../column-layout/context";
import type { CellPlacement } from "../column-layout/types";

// Wraps cell content with focus/selection chrome.
//
// Renderers do not read status or active-ness — CellShell does. This is
// the boundary: the renderer's output is identical across focus flips,
// so React diff produces zero DOM mutations when focus moves. The only
// cost of a focus move to a cell is one JS function call (the selector
// flip) — no DOM reads or writes.
export function CellShell(props: {
  status: CellSelectionStatus;
  column: ColumnSchema;
  rowHeader?: boolean;
  // The cell can never take a write: its column has no editor, or its row
  // holds output the source computes (`capabilitiesFor(kind).writeTo`).
  readOnly: boolean;
  // The cell's last write, when it is still saving or was refused.
  write?: CellWriteState | null;
  children: ReactNode;
  onMouseDown?: (e: MouseEvent) => void;
  onClick?: (e: MouseEvent) => void;
  onDoubleClick?: (e: MouseEvent) => void;
  /** Track and frozen offset, on levels with a column layout. */
  placement?: CellPlacement;
}) {
  return (
    <div
      {...placementAttrs(props.placement)}
      role={props.rowHeader ? "rowheader" : "gridcell"}
      {...gridCellIdentityAttrs(props.column.id)}
      data-row-header-kind={props.rowHeader ? "column" : undefined}
      data-cell-status={props.status}
      data-cell-write={props.write?.kind}
      aria-invalid={props.write?.kind === "rejected" ? true : undefined}
      // This marks what the schema allows, not the moment: a level whose
      // source cannot write right now still shows its editable cells as
      // editable, so a change in writability re-renders no cell.
      aria-readonly={props.readOnly || undefined}
      title={
        props.write?.kind === "rejected"
          ? `Not saved: ${props.write.reason}`
          : undefined
      }
      onMouseDown={props.onMouseDown}
      onClick={props.onClick}
      onDoubleClick={props.onDoubleClick}
    >
      <div data-grid-part="cell-content" data-align={props.column.align}>
        {props.children}
      </div>
    </div>
  );
}
