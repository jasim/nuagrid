import {
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronUp, EllipsisVertical } from "lucide-react";
import type { ColumnSchema, RowHeaderColumn } from "../../core/types/schema";
import type { ColId, GridPath } from "../../core/types/identity";
import type { Px } from "../../core/geometry";
import { fillFloors } from "../header-floor";
import { decomposePath } from "../../core/types/identity";
import { cycleSort } from "../../core/sort";
import { isGroupable } from "../../core/types/group";
import {
  useGridRuntime,
  useLevelSnapshot,
} from "../../core/react/GridRuntimeProvider";
import { cn } from "../../core/react/internal/class-names";
import {
  placementAttrs,
  useColumnLayout,
  useLevelColumnLayout,
  type CellPlacement,
} from "../../core/react/column-layout";
import { Popover, PopoverContent, PopoverTrigger } from "../primitives/popover";
import { meta, preset, presetRuntime } from "../preset";
import {
  clampColumnPixelWidth,
  columnSizingTemplateColumns,
  loadColumnSizingOverrides,
  resolveColumnSizing,
  saveColumnSizingOverrides,
  type ColumnSizingOptions,
  type ColumnSizingOverrides,
  type ResolvedColumnSizing,
} from "../column-sizing";
import styles from "../column-preset.module.css";
import primitiveStyles from "../primitives/primitives.module.css";
import type {
  ColumnHeaderMenuProps,
  GridLevelCommands,
  HeaderColumn,
  HeaderLevelState,
  PresetChromeOptions,
} from "../types";

export function ColumnPresetHeader<TMeta = unknown, TFilter = unknown>({
  path,
  levelName,
  schema,
  rowHeaderColumn,
  options,
  headerWidth,
}: {
  path: GridPath;
  levelName: string;
  schema: readonly ColumnSchema[];
  rowHeaderColumn: RowHeaderColumn;
  options: PresetChromeOptions<TMeta, TFilter>;
  /** The grid's header measure, when the level is not virtualized. */
  headerWidth?: (text: string) => Px;
}) {
  const runtime = useGridRuntime();
  const level = runtime.level(path);
  const snapshot = useLevelSnapshot(path);
  const source = level.data;
  const levelState: HeaderLevelState<TFilter> = {
    path,
    levelName,
    schema,
    snapshot,
    sort: source.query?.sort?.current(),
    filter: source.query?.filter?.current() as TFilter | undefined,
    groupBy: source.query?.group?.current(),
    canWrite: source.canWrite,
  };
  const defaultCommands: GridLevelCommands<TFilter> = {
    setSort: source.query?.sort?.set,
    setFilter: source.query?.filter?.set as
      GridLevelCommands<TFilter>["setFilter"] | undefined,
    setGroupBy: source.query?.group?.set,
    refetch: source.query?.refetch,
    createRow: level.createRow,
    removeRow: level.removeRow,
    writeCell: level.writeCell,
    commitPhantomRow: level.drafts.commit,
  };
  const commands: GridLevelCommands<TFilter> = {
    ...defaultCommands,
    ...options.commandOverrides?.(levelState),
  };
  // Frozen columns and the column window: the header mounts the body's columns.
  const layout = useColumnLayout();
  // A resize drag without virtualization rewrites the CSS track list; it
  // keeps the `fill` floors the chrome's container style gave it.
  const floors = headerWidth && fillFloors(schema, options, headerWidth);
  const columnIndexById = new Map(schema.map((c, i) => [c.id, i]));
  // Child levels get a compact label row above their column headers.
  const levelLabel =
    decomposePath(path).edges.length === 0
      ? null
      : (options.levelLabel?.({ path, levelName }) ??
        defaultLevelLabel(levelName));

  return (
    <div data-grid-part="header" role="rowgroup">
      {levelLabel ? (
        <LevelLabelRow
          label={levelLabel}
          title={levelName}
          action={options.renderLevelLabelAction?.({ path, levelName })}
          colCount={layout?.windowed ? layout.colCount : null}
        />
      ) : null}
      <div data-grid-part="header-row" role="row">
        {rowHeaderColumn === "empty-selectable-cell" ? (
          <div
            {...placementAttrs(layout?.gutter)}
            role="columnheader"
            data-grid-part="row-header-header-cell"
          />
        ) : null}
        {(layout?.mounted ?? schema).map((column) => (
          <HeaderCell
            key={column.id}
            level={levelState}
            placement={layout?.placement.get(column.id)}
            column={{
              column,
              columnIndex: columnIndexById.get(column.id) ?? 0,
              preset: preset(column),
              meta: meta<TMeta>(column),
            }}
            commands={commands}
            renderColumnHeaderMenu={options.renderColumnHeaderMenu}
            columnSizing={options.columnSizing}
            fillFloors={floors}
          />
        ))}
      </div>
    </div>
  );
}

function HeaderCell<TMeta = unknown, TFilter = unknown>({
  level,
  placement,
  column,
  commands,
  renderColumnHeaderMenu,
  columnSizing,
  fillFloors,
}: {
  level: HeaderLevelState<TFilter>;
  placement?: CellPlacement;
  column: HeaderColumn<TMeta>;
  commands: GridLevelCommands<TFilter>;
  renderColumnHeaderMenu?: PresetChromeOptions<
    TMeta,
    TFilter
  >["renderColumnHeaderMenu"];
  columnSizing?: ColumnSizingOptions;
  fillFloors?: Readonly<Record<ColId, Px>>;
}) {
  const [open, setOpen] = useState(false);
  const resizeDrag = useRef<ResizeDragState | null>(null);
  const columnLayout = useLevelColumnLayout();
  const runtime = presetRuntime<TMeta>(column.column);
  const customHeader = runtime?.headerBehavior.renderColumnHeader?.({
    level: level as HeaderLevelState,
    column,
    commands: commands as GridLevelCommands,
  });
  const menu =
    renderColumnHeaderMenu ??
    (runtime?.headerBehavior
      .renderColumnHeaderMenu as typeof renderColumnHeaderMenu) ??
    (groupMenuItems(level, column.column, commands).length > 0
      ? DefaultColumnHeaderMenu
      : undefined);
  const sortIndex = level.sort?.findIndex((s) => s.colId === column.column.id);
  const sort =
    sortIndex != null && sortIndex >= 0 && level.sort
      ? level.sort[sortIndex]
      : undefined;
  const sortRank =
    sortIndex != null && sortIndex >= 0 && (level.sort?.length ?? 0) > 1
      ? sortIndex + 1
      : null;
  // `aria-sort` describes the rows on screen: the sort of the request that
  // brought them. Only the control shows the requested sort, as loading.
  const shownSort = (level.snapshot.sort ?? level.sort)?.find(
    (s) => s.colId === column.column.id,
  );
  const sortable =
    runtime?.headerBehavior.sortable === true && commands.setSort !== undefined;
  const close = () => setOpen(false);
  const headerName = column.column.name;
  const sizing = resolveColumnSizing(columnSizing, {
    path: level.path,
    levelName: level.levelName,
    schema: level.schema,
  });

  function handleHeaderClick(e: MouseEvent<HTMLDivElement>) {
    if (!sortable) return;
    void commands.setSort?.(
      cycleSort(
        level.sort ?? [],
        column.column.id,
        e.shiftKey ? "extend" : "replace",
      ),
    );
  }

  function handleResizePointerDown(e: PointerEvent<HTMLButtonElement>) {
    if (!sizing.enabled) return;
    if (e.button !== 0) return;

    const handle = e.currentTarget;
    const headerCell = handle.closest('[data-grid-part="header-cell"]');
    const root = handle.closest("[data-grid-path]");
    if (!(headerCell instanceof HTMLElement)) return;
    if (!(root instanceof HTMLElement)) return;

    e.preventDefault();
    e.stopPropagation();

    const startWidth = headerCell.getBoundingClientRect().width;
    resizeDrag.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startWidth,
      root,
      handle,
      overrides: loadColumnSizingOverrides(sizing, level.schema),
      // A virtualized level resizes the column in the model, which keeps the
      // column mounted while it is dragged.
      model: columnLayout?.beginResize(column.column.id) ?? false,
    };
    handle.dataset.resizing = "true";
    handle.setPointerCapture?.(e.pointerId);
  }

  function handleResizePointerMove(e: PointerEvent<HTMLButtonElement>) {
    const drag = resizeDrag.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    e.preventDefault();
    e.stopPropagation();

    const nextWidth = clampColumnPixelWidth(
      drag.startWidth + e.clientX - drag.startX,
      sizing.minPx,
    );
    drag.overrides = {
      ...drag.overrides,
      [column.column.id]: nextWidth,
    };
    if (drag.model) columnLayout?.resizeColumn(column.column.id, nextWidth);
    else
      applyColumnSizingToElement(
        drag.root,
        level.schema,
        drag.overrides,
        sizing,
        fillFloors,
      );
  }

  function finishResize(e: PointerEvent<HTMLButtonElement>) {
    const drag = resizeDrag.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    e.preventDefault();
    e.stopPropagation();

    saveColumnSizingOverrides(sizing, level.schema, drag.overrides);
    drag.handle.releasePointerCapture?.(e.pointerId);
    delete drag.handle.dataset.resizing;
    if (drag.model) columnLayout?.endResize();
    resizeDrag.current = null;
  }

  return (
    <div
      {...placementAttrs(placement)}
      role="columnheader"
      data-grid-part="header-cell"
      aria-sort={
        shownSort?.direction === "asc"
          ? "ascending"
          : shownSort?.direction === "desc"
            ? "descending"
            : undefined
      }
      data-col-id={column.column.id}
      data-sortable={sortable}
      title={headerName}
      onClick={handleHeaderClick}
    >
      <div data-grid-part="cell-content" data-align={column.column.align}>
        {customHeader ?? defaultHeader(headerName, sort?.direction, sortRank)}
        {menu ? (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  aria-label={`${column.column.name} menu`}
                  aria-expanded={open}
                  data-grid-part="header-menu-button"
                  onClick={(e) => e.stopPropagation()}
                />
              }
            >
              <EllipsisVertical aria-hidden="true" size={14} strokeWidth={2} />
            </PopoverTrigger>
            <PopoverContent
              align="end"
              sideOffset={4}
              role="menu"
              className={cn(styles.cellPopover, styles.headerPopover)}
              data-grid-part="cell-popover"
              style={{ zIndex: "var(--nua-z-header-popover)" }}
              onClick={(e) => e.stopPropagation()}
            >
              {menu({ level, column, commands, close }) as ReactNode}
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
      {sizing.enabled ? (
        <button
          type="button"
          aria-label={`Resize ${column.column.name} column`}
          className={styles.columnResizeHandle}
          data-grid-part="column-resize-handle"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={finishResize}
          onPointerCancel={finishResize}
        />
      ) : null}
    </div>
  );
}

type GroupMenuItem = { label: string; groupBy: readonly ColId[] | undefined };

// The grouping verbs of a column's header menu: "Group by" a groupable
// column that is not grouped by yet, as the innermost group; "Stop grouping
// by" a column the level is grouped by; and "Ungroup all" while anything is
// grouped. None without `setGroupBy`, that is, on a level that cannot group.
function groupMenuItems<TFilter>(
  level: HeaderLevelState<TFilter>,
  column: ColumnSchema,
  commands: GridLevelCommands<TFilter>,
): GroupMenuItem[] {
  if (!commands.setGroupBy) return [];
  const groupBy = level.groupBy ?? [];
  const items: GroupMenuItem[] = [];
  if (groupBy.includes(column.id)) {
    items.push({
      label: `Stop grouping by ${column.name}`,
      groupBy: groupBy.filter((colId) => colId !== column.id),
    });
  } else if (isGroupable(column)) {
    items.push({
      label: `Group by ${column.name}`,
      groupBy: [...groupBy, column.id],
    });
  }
  if (groupBy.length > 0) items.push({ label: "Ungroup all", groupBy: [] });
  return items;
}

// The menu a column header shows when neither the chrome nor the column
// supplies one: the grouping verbs.
function DefaultColumnHeaderMenu<TMeta, TFilter>({
  level,
  column,
  commands,
  close,
}: ColumnHeaderMenuProps<TMeta, TFilter>) {
  return (
    <>
      {groupMenuItems(level, column.column, commands).map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={primitiveStyles.menuItem}
          data-grid-part="header-menu-item"
          onClick={() => {
            close();
            void commands.setGroupBy?.(item.groupBy);
          }}
        >
          {item.label}
        </button>
      ))}
    </>
  );
}

type ResizeDragState = {
  pointerId: number;
  startX: number;
  startWidth: number;
  root: HTMLElement;
  handle: HTMLButtonElement;
  overrides: ColumnSizingOverrides;
  model: boolean;
};

function applyColumnSizingToElement(
  root: HTMLElement,
  schema: readonly ColumnSchema[],
  overrides: ColumnSizingOverrides,
  sizing: ResolvedColumnSizing,
  fillFloors: Readonly<Record<ColId, Px>> | undefined,
) {
  root.style.setProperty(
    "--nua-grid-template-columns",
    columnSizingTemplateColumns(
      schema,
      overrides,
      sizing.minPx,
      sizing.minWidths,
      fillFloors,
    ),
  );
}

function defaultHeader(
  name: string,
  direction: "asc" | "desc" | undefined,
  rank: number | null,
) {
  return (
    <>
      <span data-grid-part="header-label">{name}</span>
      {direction ? (
        <span data-grid-part="header-sort-indicator">
          {direction === "asc" ? (
            <ChevronUp aria-hidden="true" size={14} strokeWidth={2.25} />
          ) : (
            <ChevronDown aria-hidden="true" size={14} strokeWidth={2.25} />
          )}
          {rank}
        </span>
      ) : null}
    </>
  );
}

function LevelLabelRow({
  label,
  title,
  action,
  colCount,
}: {
  label: string;
  title: string;
  action: ReactNode;
  /**
   * Tracks in all, when the level's columns are windowed. Its header and
   * body cells then carry `aria-colindex`; the label cell spans every
   * column, so it is column 1 and spans them all.
   */
  colCount: number | null;
}) {
  return (
    <div data-grid-part="level-label-row" role="row">
      <div
        className={styles.levelLabelCell}
        role="columnheader"
        data-grid-part="level-label-cell"
        aria-colindex={colCount === null ? undefined : 1}
        aria-colspan={colCount === null ? undefined : colCount}
      >
        <div className={styles.levelLabelContent} data-grid-part="cell-content">
          <span className={styles.levelLabelText} title={title}>
            {label}
          </span>
          {action}
        </div>
      </div>
    </div>
  );
}

/**
 * The label a nested level shows when the chrome is given no `levelLabel`:
 * the part of the level name after its last dot, with underscores and
 * hyphens read as spaces and the first letter capitalized. For example,
 * `orders.order_lines` reads `Order lines`.
 */
export function defaultLevelLabel(levelName: string): string {
  const words = levelName
    .slice(levelName.lastIndexOf(".") + 1)
    .split(/[_-]+/)
    .filter((word) => word.length > 0)
    .join(" ");
  if (words.length === 0) return levelName;
  return words[0].toLocaleUpperCase() + words.slice(1);
}
