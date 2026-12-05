import {
  createContext,
  memo,
  useCallback,
  useContext,
  useRef,
  type ReactNode,
} from "react";
import type { ColId, GridPath, RowId } from "../../types/identity";
import type { RowInteractionStatus } from "../../types/row-selection";
import type {
  ColumnSchema,
  LevelSchema,
  RowHeaderColumn,
} from "../../types/schema";
import { cardRoleOf } from "../../types/presentation";
import { capabilitiesFor } from "../../types/capabilities";
import { treeFactsOf } from "../../types/level-row";
import { useDisplayedRow, useGridRuntime } from "../GridRuntimeProvider";
import type { GridPresentation } from "../Grid";
import {
  eventIsShellGesture,
  gridRowIdentityAttrs,
} from "../internal/dom-targets";
import { GridDataCell } from "./GridDataCell";
import { EmptyRowHeaderCell } from "./RowHeaderCell";
import { controllerFor } from "../../runtime/runtime-controls";
import { useColumnLayout } from "../column-layout";
import { keepFocusInLevelOnRowUnmount } from "../internal/level-roots";

// A host's row attributes live under `data-app-`, so a host key can never
// replace one of the grid's own attributes. A key is lowercase letters,
// digits and hyphens: React drops other attribute names with only a
// development warning, so a misspelt key would style nothing.

function appRowAttrs(
  attrs: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (!/^[a-z0-9-]+$/.test(key)) {
      throw new Error(
        `LevelSchema.rowAttributes: key "${key}" must use lowercase letters, digits and hyphens`,
      );
    }
    if (value !== undefined) out[`data-app-${key}`] = value;
  }
  return out;
}

export type RowChromeState = {
  active: boolean;
  selected: boolean;
};

export function rowChromeStateFromInteractionStatus(
  status: RowInteractionStatus,
): RowChromeState {
  return {
    active: status === "cursor" || status === "cursor-selected",
    selected: status === "selected" || status === "cursor-selected",
  };
}

// The only `React.memo` in the grid — structurally justified, not a
// hot-path hack.
//
// The parent passes stable identity props; the row data itself arrives through
// `useDisplayedRow`. Selection, focus, and editing flips inside the row hit
// GridDataCell's store subscriptions directly — they never bubble through
// GridRow. Without this memo, a parent's structural re-render would cascade to
// all rows regardless of whether their data changed.
export const GridRow = memo(function GridRow({
  rowId,
  schema,
  rowAttributes,
  path,
  colOrder,
  presentation,
  rowInteractionStatus,
  rowHeaderColumn,
}: {
  rowId: RowId;
  schema: readonly ColumnSchema[];
  rowAttributes: LevelSchema["rowAttributes"];
  path: GridPath;
  colOrder: readonly ColId[];
  presentation: GridPresentation;
  rowInteractionStatus: RowInteractionStatus;
  rowHeaderColumn: RowHeaderColumn;
}) {
  const runtime = useGridRuntime();
  const controller = controllerFor(runtime, path);
  const row = useDisplayedRow(path, rowId);
  // Frozen columns and the column window (null on levels with neither).
  const columnLayout = useColumnLayout();
  // A windowed level re-renders every mounted row when the column window
  // moves. Its cells are memoized so the cells that stay mounted skip that
  // render; only the columns entering the window render. A level without a
  // window keeps the plain cell, so its render counts are as before.
  const Cell = columnLayout?.windowed ? WindowedGridDataCell : GridDataCell;
  const { active, selected } =
    rowChromeStateFromInteractionStatus(rowInteractionStatus);
  const tree = treeFactsOf(row);
  const appAttrs =
    rowAttributes && row.kind === "data"
      ? appRowAttrs(rowAttributes(row))
      : undefined;
  // A row that leaves the page with DOM focus inside it hands focus to its
  // level (internal/level-roots.ts). The ref detaches while the row's DOM is
  // still attached and focused. It detaches on unmount only, so a re-render
  // under a new runtime never moves focus; the cleanup reads the runtime and
  // path of the row's last render. StrictMode's detach and re-attach of a
  // newly mounted row is left alone (dev only).
  const latest = useRef({ runtime, path });
  latest.current = { runtime, path };
  const rowRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    return () => {
      const { runtime, path } = latest.current;
      keepFocusInLevelOnRowUnmount(runtime, path, node);
    };
  }, []);

  return (
    <div
      ref={rowRef}
      {...appAttrs}
      {...gridRowIdentityAttrs(row.id)}
      data-row-kind={row.kind}
      data-row-phantom-state={
        row.kind === "phantom" ? row.source.state.kind : undefined
      }
      data-row-active={active ? "true" : undefined}
      data-row-selected={selected ? "true" : undefined}
      data-row-presentation={presentation}
      data-row-interaction-status={rowInteractionStatus}
      data-row-selectable={String(capabilitiesFor(row.kind).rowSelectable)}
      data-has-row-header={rowHeaderColumn !== "none" ? "true" : undefined}
      data-tree-depth={tree?.depth}
      data-tree-context={tree?.context ? "true" : undefined}
      aria-level={tree ? tree.depth + 1 : undefined}
      aria-expanded={tree && tree.childCount > 0 ? tree.expanded : undefined}
      aria-setsize={tree?.setSize}
      aria-posinset={tree?.positionInSet}
      aria-selected={selected ? true : undefined}
      role="row"
      onMouseDown={(event) => {
        // Without this check, pressing a button in a dialog opened by this row,
        // or a control in the row that handles its own input, moves the row
        // cursor and returns focus to the grid.
        if (!eventIsShellGesture(event.target, event.currentTarget)) return;
        if (
          controller.handleRowPointer(row.id, {
            gesture: "press",
            button: event.button,
            altKey: event.altKey,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            shiftKey: event.shiftKey,
          })
        ) {
          event.preventDefault();
        }
      }}
      onClick={(event) => {
        // Without this check, clicking inside a dialog opened by this row, or
        // a control in the row such as its selection checkbox, also activates
        // the row.
        if (!eventIsShellGesture(event.target, event.currentTarget)) return;
        controller.handleRowPointer(row.id, {
          gesture: "click",
          button: event.button,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        });
      }}
      onDoubleClick={(event) => {
        // Without this check, double-clicking inside a dialog opened by this
        // row, or a control in the row, also runs the row's double-click
        // action.
        if (!eventIsShellGesture(event.target, event.currentTarget)) return;
        controller.handleRowPointer(row.id, {
          gesture: "doubleClick",
          button: event.button,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        });
      }}
    >
      <RowInteractionStatusProvider status={rowInteractionStatus}>
        {rowHeaderColumn === "empty-selectable-cell" ? (
          <EmptyRowHeaderCell
            row={row}
            path={path}
            selected={selected}
            placement={columnLayout?.gutter}
          />
        ) : null}
        {(columnLayout?.mounted ?? schema).map((col) => (
          <RowCellSlot
            key={col.id}
            column={col}
            value={row.columns[col.id]}
            presentation={presentation}
          >
            <Cell
              row={row}
              column={col}
              path={path}
              colOrder={colOrder}
              presentation={presentation}
              rowHeader={
                typeof rowHeaderColumn === "object" &&
                rowHeaderColumn.column === col.id
              }
              placement={columnLayout?.placement.get(col.id)}
            />
          </RowCellSlot>
        ))}
      </RowInteractionStatusProvider>
    </div>
  );
});

const WindowedGridDataCell = memo(GridDataCell);

function RowCellSlot({
  column,
  value,
  presentation,
  children,
}: {
  column: ColumnSchema;
  value: unknown;
  presentation: GridPresentation;
  children: ReactNode;
}) {
  if (presentation === "tabular") return children;
  const displayType = displayTypeOf(column);
  const cardRole = cardRoleOf(column);
  // The title is the card's heading — no label.
  const labelled = cardRole !== "title";
  // Emptiness is marked only for columns that opted in via meta, because only
  // the schema author knows whether an empty stored value still renders
  // content (client columns and custom cell renderers do). The title is the
  // record's identity and never marks itself empty.
  const fieldEmpty =
    labelled &&
    cardHideWhenEmptyOf(column) &&
    (value === null || value === undefined || value === "");
  return (
    <div
      data-grid-part="row-field"
      data-col-id={column.id}
      data-col-name={column.name}
      data-display-type={displayType}
      data-card-role={cardRole}
      data-field-empty={fieldEmpty ? "true" : undefined}
    >
      {labelled ? (
        <div data-grid-part="row-field-label">{column.name}</div>
      ) : null}
      <div data-grid-part="row-field-cell">{children}</div>
    </div>
  );
}

function displayTypeOf(column: ColumnSchema): string | undefined {
  if (!isRecord(column.meta)) return undefined;
  const value = column.meta.displayType;
  return typeof value === "string" ? value : undefined;
}

function cardHideWhenEmptyOf(column: ColumnSchema): boolean {
  if (!isRecord(column.meta)) return false;
  return column.meta.cardHideWhenEmpty === true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const CurrentRowInteractionStatusContext =
  createContext<RowInteractionStatus>("idle");

function RowInteractionStatusProvider({
  status,
  children,
}: {
  status: RowInteractionStatus;
  children: ReactNode;
}) {
  return (
    <CurrentRowInteractionStatusContext.Provider value={status}>
      {children}
    </CurrentRowInteractionStatusContext.Provider>
  );
}

export function useCurrentRowInteractionStatus(): RowInteractionStatus {
  return useContext(CurrentRowInteractionStatusContext);
}
