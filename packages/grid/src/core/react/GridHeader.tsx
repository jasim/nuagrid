import type { ColumnSchema, RowHeaderColumn } from "../types/schema";
import { placementAttrs, useColumnLayout } from "./column-layout";

// Minimal header: column name only. Sort / filter / rename header UI and
// presentation details are the consumer's job.
//
// On a level with a column layout, the header mounts the same columns as the
// body, in the same tracks, so the two stay in line.
export function GridHeader({
  schema,
  rowHeaderColumn,
}: {
  schema: readonly ColumnSchema[];
  rowHeaderColumn: RowHeaderColumn;
}) {
  const layout = useColumnLayout();
  return (
    <div data-grid-part="header" role="rowgroup">
      <div data-grid-part="header-row" role="row">
        {rowHeaderColumn === "empty-selectable-cell" ? (
          <div
            {...placementAttrs(layout?.gutter)}
            role="columnheader"
            data-grid-part="row-header-header-cell"
          />
        ) : null}
        {(layout?.mounted ?? schema).map((col) => (
          <div
            key={col.id}
            {...placementAttrs(layout?.placement.get(col.id))}
            role="columnheader"
            data-grid-part="header-cell"
            data-col-id={col.id}
          >
            <div data-grid-part="cell-content" data-align={col.align}>
              <span data-grid-part="header-label">{col.name}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
