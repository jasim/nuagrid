import { useCallback, useSyncExternalStore } from "react";
import type { MouseEvent, ReactNode } from "react";
import type { GridPath } from "../../types/identity";
import type { ColumnSchema, LevelSchema } from "../../types/schema";
import type { GridPresentation } from "../../types/presentation";
import { treeFactsOf, type LevelRow } from "../../types/level-row";
import { capabilitiesFor } from "../../types/capabilities";
import type { GridLevelRuntime } from "../../runtime/grid-level-runtime";
import type { ColId } from "../../types/identity";
import { CellShell } from "./CellShell";
import { TreeCellFrame } from "./TreeCellFrame";
import type { CellPlacement } from "../column-layout";
import { useGridRuntime } from "../GridRuntimeProvider";
import { eventIsShellGesture } from "../internal/dom-targets";
import { cellStatusOf, levelCellStateFor } from "./cell-state";

// Per-cell view. Two narrow subscriptions, both through the level's shared
// cell state (`cell-state.ts`), which wakes a cell only when its row's facts
// change:
//
//   - `status` (from the controller — transient channel — and the level's
//     displayed row order): one of "none" | "in-selection" | "focus" |
//     "editing". Derived from the controller's `liveCellFocus` (focus
//     indicator), `editing`, and `cellSelection` (remembered range, resolved
//     against the current row order). A focus-only move flips the old and
//     new focus cells; a non-extending user move may also clear selected
//     cells; a reorder under a range moves the marks with it.
//   - `write` (from the level's source): the cell's write state.
//
// Active/ghost is level-scoped and reaches the DOM via `Grid`'s container
// `data-active` attribute, consumed by CSS — not by a per-cell
// subscription. CellShell composes only `status` into a class; the cell
// renderer sees neither status nor active-ness.
export function GridDataCell({
  row,
  column,
  path,
  colOrder,
  presentation,
  rowHeader = false,
  placement,
}: {
  row: LevelRow;
  column: ColumnSchema;
  path: GridPath;
  colOrder: readonly ColId[];
  presentation: GridPresentation;
  rowHeader?: boolean;
  /** Track and frozen offset, on levels with a column layout. */
  placement?: CellPlacement;
}) {
  const runtime = useGridRuntime();
  const cells = levelCellStateFor(runtime, path);
  const { level, controller } = cells;

  // The status reads the displayed order as well as the controller: whether
  // a cell is inside a range depends on where its row sits between the
  // range's anchor and head rows. A sort, filter or insert changes that
  // order without touching the controller, and rows whose content did not
  // change do not re-render, so the row's facts follow the row sequence too.
  // The status is a string, so a wake that leaves it unchanged renders
  // nothing.
  const rowId = row.id;
  const subscribeStatus = useCallback(
    (onChange: () => void) => cells.subscribeRowFacts(rowId, onChange),
    [cells, rowId],
  );
  const status = useSyncExternalStore(subscribeStatus, () =>
    cellStatusOf(cells.rowFacts(rowId), column.id, colOrder),
  );

  // Pointer interaction has two ordered phases. Mouse down establishes the
  // cursor and selection before click or double-click asks the controller to
  // activate or edit cell content. Preventing the browser default keeps DOM
  // focus from moving into arbitrary rendered content, so the press takes
  // focus for the grid instead; this path's EffectRunner focuses the grid
  // root after React commits.
  function onMouseDown(e: MouseEvent) {
    // Without this check, pressing a button in a dialog opened by this cell,
    // or a control in the cell that handles its own input, moves the grid
    // cursor here and takes focus away from it.
    if (!eventIsShellGesture(e.target, e.currentTarget)) return;
    if (
      controller.handleCellPointer(
        { rowId: row.id, colId: column.id },
        {
          gesture: "press",
          button: e.button,
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
        },
        presentation,
      )
    ) {
      e.preventDefault();
    }
  }

  function onClick(event: MouseEvent) {
    // Without this check, clicking inside a dialog opened by this cell, or a
    // control in the cell, also activates the cell.
    if (!eventIsShellGesture(event.target, event.currentTarget)) return;
    const coord = { rowId: row.id, colId: column.id };
    if (
      controller.handleCellPointer(
        coord,
        {
          gesture: "click",
          button: event.button,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        },
        presentation,
      )
    ) {
      event.stopPropagation();
    }
  }

  function onDoubleClick(event: MouseEvent) {
    // Without this check, double-clicking inside a dialog opened by this cell,
    // or a control in the cell such as an expand chevron, can start editing
    // the cell.
    if (!eventIsShellGesture(event.target, event.currentTarget)) return;
    const coord = { rowId: row.id, colId: column.id };
    if (
      controller.handleCellPointer(
        coord,
        {
          gesture: "doubleClick",
          button: event.button,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        },
        presentation,
      )
    ) {
      event.stopPropagation();
    }
  }

  // Only data rows are saved through the source; drafts and summary rows
  // never have a write state.
  const rowKey = row.kind === "data" ? row.source.rowKey : null;
  const subscribeWrite = useCallback(
    (onChange: () => void) =>
      rowKey === null
        ? subscribeToNothing()
        : cells.subscribeRowWrites(rowKey, onChange),
    [cells, rowKey],
  );
  const write = useSyncExternalStore(subscribeWrite, () =>
    rowKey === null
      ? null
      : (cells.rowWrites(rowKey)?.get(column.id) ?? null),
  );

  const value = row.columns[column.id];
  const coord = { rowId: row.id, colId: column.id };
  const renderOwnContent = () =>
    column.renderCell({
      value,
      row,
      column,
      path,
      rowHeader,
      activation: level.cellActivation(coord),
    });
  const content = groupedLevelCell(level, row, column, renderOwnContent);

  return (
    <CellShell
      status={status}
      column={column}
      rowHeader={rowHeader}
      readOnly={
        column.edit === undefined || capabilitiesFor(row.kind).writeTo === null
      }
      placement={placement}
      write={write}
      onMouseDown={onMouseDown}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      {content}
    </CellShell>
  );
}

// In a grouped level the grid draws the group rows. The label column (the
// first column after the row header) shows each group row's caret, its
// indentation by depth, `{Column name}: {label}` and the count, and indents
// every other row one step past its group. A group row's other cells show the
// value the source gave the group for the column (its aggregate) with the
// column's own renderer, or nothing.
function groupedLevelCell(
  level: GridLevelRuntime,
  row: LevelRow,
  column: ColumnSchema,
  renderOwnContent: () => ReactNode,
): ReactNode {
  const tree = treeFactsOf(row);
  const labelColumn =
    tree !== undefined &&
    level.schema.tree === undefined &&
    column.id === groupLabelColumnId(level.schema);
  if (row.kind !== "group") {
    if (!labelColumn) return renderOwnContent();
    return (
      <TreeCellFrame activation={null} row={row}>
        {renderOwnContent()}
      </TreeCellFrame>
    );
  }
  if (!labelColumn) {
    return Object.hasOwn(row.columns, column.id) ? renderOwnContent() : null;
  }
  const groupedBy = level.schema.columns.find(
    (candidate) => candidate.id === row.group.colId,
  );
  const groups = level.groups;
  return (
    <TreeCellFrame
      activation={
        groups && {
          label: row.tree.expanded ? "Collapse group" : "Expand group",
          availability: { kind: "enabled" },
          run: () => groups.toggle(row.id),
        }
      }
      row={row}
    >
      <span data-grid-part="group-label">
        {groupedBy ? `${groupedBy.name}: ` : ""}
        {row.group.label}
      </span>
      <span data-grid-part="group-count">{row.group.count}</span>
    </TreeCellFrame>
  );
}

// The column a group row writes its label in, and in which rows inside groups
// are indented: the level's first column that is not its row-header column.
function groupLabelColumnId(schema: LevelSchema): ColId | undefined {
  const header = schema.rowHeaderColumn;
  const headerId = typeof header === "object" ? header.column : undefined;
  return (
    schema.columns.find((column) => column.id !== headerId)?.id ??
    schema.columns[0]?.id
  );
}

function subscribeToNothing(): () => void {
  return () => {};
}
