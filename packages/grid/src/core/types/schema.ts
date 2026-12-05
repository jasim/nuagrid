// Column schema, cell renderers, and cell editors.
//
// The base grid owns mechanics only: layout, focus, selection, editing
// lifecycle, data-source coordination, row identity, and pipeline execution.
// The host owns cell UI. A column preset, such as the one in
// ../column-preset, is an adapter built on top of this contract, not a default
// in the base grid.
//
// Two hard rules for renderers:
//   1. Renderers do not read focus, selection, editing, or active-ness.
//      Focus chrome is CellShell's job. The renderer's output is identical
//      across focus flips — React diff produces zero DOM mutations on click;
//      the only cost is one JS function call.
//   2. Renderers that need live store data return a stateful component.
//      The renderer function runs once per Cell re-render, but the component
//      instance subscribes internally and re-renders on its own subscription,
//      independently of the cell.
//
// Cell editors see `CellEditorProps` — the full surface an editor needs.
// Editors are consumer code. While editing, the controller's key handler
// returns early — the editor's focused element decides what Escape/Enter/Tab mean and calls
// commit/cancel. `commit` is async-tolerant; editors that resolve a
// value via fetch call it after their promise settles.
//
// Editor as singleton overlay: the editing cell does NOT branch into an
// `<EditingCell/>`. Each path's Grid.tsx mounts one `<CellEditorOverlay/>`
// that subscribes to the controller's `editing` state. When non-null, it
// positions itself absolutely over the focused cell and renders the editor.
// Starting an edit doesn't re-render the focused cell — the cell's `status`
// flips from "focus" to "editing" for class purposes only, and the overlay
// mounts in parallel.
//
// `column.edit` declares which gestures can open a supplied editor. Absence
// means the cell cannot enter edit mode. Enter may also be declared by
// `column.activation`: it edits when the focused cell is editable at runtime
// and otherwise runs the activation as that cell's primary action.
// `column.activation` declares which gestures run a cell action. A cell has it
// unless the cell is a summary (`cellActivationOf`). Renderers get a narrow
// activation affordance; keyboard and pointer input are owned by the grid.
// Delete and Backspace write `null` into the focused cell, and into the other
// selected cells of its column. Clearing is an edit, so it applies only where
// an editor could open: the column declares `edit` and the row and source
// accept writes. `column.disableBackspaceCellClear` turns this off for a
// column that must not be empty.
// `column.meta` is opaque to the grid — consumers use it for FK targets,
// link configs, or anything else. Domain features built on top of the grid
// (FK chips, link adornments, schema-derived context menu entries) are
// consumer-side: they live outside `grid/`, attach data via `column.meta`,
// and supply `renderCell` / `edit` / context-menu contributors.

import type { ComponentType, ReactNode } from "react";
import type { CommitTarget } from "./action";
import type { ColId, Coord, GridPath, RowId } from "./identity";
import type { LevelOptions, LevelRow, TreeNode } from "./level-row";
import { capabilitiesFor } from "./capabilities";

export type CellEditGesture = "enter" | "type" | "doubleClick";
export type NonTypedCellEditGesture = Exclude<CellEditGesture, "type">;

export type CellEditorStart =
  | {
      readonly trigger: "type";
      readonly typedSeed: string;
    }
  | {
      readonly trigger: NonTypedCellEditGesture;
    };

export const DEFAULT_CELL_EDIT_GESTURES: readonly CellEditGesture[] = [
  "enter",
  "type",
  "doubleClick",
] as const;

/**
 * What a column's `CellEditBehavior.parseText` (or a column preset's `parse`)
 * returns: the value the text stands for, or `{ ok: false }` for text that is
 * not a value of the column, such as "abc" in a number column. A failure has
 * no value, so there is nothing to write.
 */
export type ParseResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false };

/**
 * A cell editor: a React component that receives `CellEditorProps`, and may
 * say how it treats Tab.
 */
export type CellEditor = ComponentType<CellEditorProps> & {
  /**
   * The editor handles Tab and Shift+Tab itself, as a rich text editor that
   * indents does. The grid then leaves both keys to it, browser default
   * included, and the editor leaves the cell with `commit(value, "next")` or
   * `commit(value, "prev")`; a Tab it does not prevent moves focus as on any
   * page. Without it, Tab and Shift+Tab in the open editor commit and move to
   * the next or previous cell. Set it on the component passed as `editor`,
   * after any `memo` or other wrapping: a wrapper does not carry it.
   */
  readonly handlesTab?: boolean;
};

export type CellEditBehavior = {
  readonly editor: CellEditor;
  readonly startsOn: readonly CellEditGesture[];
  /**
   * Turns text into the value this column stores, for text that arrives
   * without an editor, such as a value pasted from a spreadsheet. For
   * example, a numeric column turns "1,250" into `{ ok: true, value: 1250 }`.
   * Paste skips a cell whose text returns `{ ok: false }`. Pasted text is
   * stored as-is when this is omitted.
   */
  readonly parseText?: (text: string, context: CellTextContext) => ParseResult;
};

/** The cell a piece of text is parsed for. Editor props also satisfy it. */
export type CellTextContext = {
  readonly row: LevelRow;
  readonly column: ColumnSchema;
  readonly path: GridPath;
};

export type CellActivationGesture = "enter" | "space" | "click" | "doubleClick";

export type CellAvailability =
  | { readonly kind: "enabled" }
  | { readonly kind: "disabled"; readonly reason?: string };

export type CellActivationState = {
  readonly label: string;
  readonly availability: CellAvailability;
};

export type CellActivationDescription =
  string | ((ctx: CellActivationContext) => CellActivationState);

export type CellActivationTrigger =
  | {
      readonly kind: "keyboard";
      readonly gesture: "enter" | "space";
    }
  | {
      readonly kind: "pointer";
      readonly gesture: "click" | "doubleClick";
    };

export type CellActivationColumnContext = {
  readonly id: ColId;
  readonly name: string;
  readonly meta?: unknown;
};

export type CellActionApi = {
  readonly rowExpansion: {
    canToggle: (target: { path: GridPath; row: LevelRow }) => boolean;
    isExpanded: (target: { path: GridPath; rowId: RowId }) => boolean;
    toggle: (target: { path: GridPath; rowId: RowId }) => void;
  };
  /**
   * Expansion of same-level tree rows (see `LevelSchema.tree`). A row can
   * toggle only in a tree level and only while it has children.
   */
  readonly treeExpansion: {
    canToggle: (target: { path: GridPath; row: LevelRow }) => boolean;
    isExpanded: (target: { path: GridPath; rowId: RowId }) => boolean;
    toggle: (target: { path: GridPath; rowId: RowId }) => void;
  };
};

export type CellActivationContext = {
  readonly trigger: CellActivationTrigger;
  readonly value: unknown;
  readonly row: LevelRow;
  readonly column: CellActivationColumnContext;
  readonly path: GridPath;
  readonly coord: Coord;
  readonly actions: CellActionApi;
};

export type CellActivation = {
  readonly startsOn: readonly CellActivationGesture[];
  readonly describe: CellActivationDescription;
  readonly run: (ctx: CellActivationContext) => void | Promise<void>;
};

export type CellRenderActivation = {
  readonly label: string;
  readonly availability: CellAvailability;
  readonly run: () => void;
};

export type CellRenderProps = {
  readonly value: unknown;
  readonly row: LevelRow;
  readonly column: ColumnSchema;
  readonly path: GridPath;
  /** Whether this cell is also the data-backed row-selection header. */
  readonly rowHeader?: boolean;
  readonly activation: CellRenderActivation | null;
};

export type CellEditorProps = {
  readonly editStart: CellEditorStart;
  readonly value: unknown;
  readonly row: LevelRow;
  readonly column: ColumnSchema;
  readonly path: GridPath;
  readonly anchor: HTMLElement;
  // `commit`, `cancel`, `setValue` and `clearValue` act on the edit this
  // editor was opened for. Once that edit has ended (closed, replaced by
  // another edit, or dropped because the runtime was disposed), they do
  // nothing, so an editor may call them late, from a timer or a promise.
  // `commit` tells the controller where focus should land after the write
  // (next/prev/down/stay/…). Editors omit it for "stay" semantics; Enter
  // passes "down".
  readonly commit: (newValue: unknown, commit?: CommitTarget) => void;
  readonly cancel: () => void;
  // Reports the value the editor would commit now. The grid closes an edit
  // on its own on Tab and Shift+Tab (then moves to the next or previous
  // cell), when the cell cursor moves off the edit, and when the edited row is
  // collapsed or filtered out of view. It
  // commits the last reported value, or cancels the edit when there is none.
  // An editor that holds a pending value reports it when it mounts and on
  // every change; an editor that commits each choice immediately need not
  // report. Tab is not a close for an editor that sets
  // `CellEditor.handlesTab`.
  readonly setValue: (pendingValue: unknown) => void;
  // Withdraws the reported value: the editor holds nothing to commit now,
  // so a grid-initiated close cancels the edit.
  readonly clearValue: () => void;
};

export type GridCopyColumn<TRow = LevelRow> = {
  readonly header: string;
  readonly valueAt: (row: TRow, rowIndex: number) => unknown;
};

/**
 * What one selected column gives a copy. A copy without a header line takes
 * `valueAt`, one field per column, so the cells paste back cell for cell. A
 * copy with a header line takes `columns`, the column's data columns, which
 * default to `valueAt` under the header `column.id`.
 */
export type GridColumnCopy<TRow = LevelRow> = {
  readonly valueAt: (row: TRow, rowIndex: number) => unknown;
  readonly columns?: readonly GridCopyColumn<TRow>[];
};

export type GridColumnCopyBehavior = (context: {
  readonly path: GridPath;
  readonly column: ColumnSchema;
  readonly rows: readonly LevelRow[];
}) => GridColumnCopy | Promise<GridColumnCopy>;

/** Where a column's cells place their content across the cell's width. */
export type ColumnAlign = "left" | "right" | "center";

export type ColumnSortKey = {
  readonly field: ColId;
  readonly compare: (a: unknown, b: unknown) => number;
};

export type ColumnSchema = {
  readonly id: ColId;
  readonly name: string;
  readonly renderCell: (props: CellRenderProps) => ReactNode;
  // The cell aligns whatever `renderCell` returns, so content wrapped in a
  // link or a custom renderer keeps the column's alignment. Left if unset.
  readonly align?: ColumnAlign;
  // How a sort orders this column's values. A sort on the column needs
  // `compare` or `sortKeys`.
  readonly compare?: (a: unknown, b: unknown) => number;
  // The row fields a sort on this column orders by, in priority order, each
  // with its own comparison. Both follow the sort's direction. A field may
  // be one no column shows, such as a hidden sequence that orders rows of
  // the same date. List at least one key. Without it, a sort orders by
  // this column's own value with `compare`.
  readonly sortKeys?: readonly ColumnSortKey[];
  readonly edit?: CellEditBehavior;
  readonly disableBackspaceCellClear?: true;
  readonly activation?: CellActivation;
  readonly copy?: GridColumnCopyBehavior;
  readonly meta?: unknown;
  /**
   * Whether a level that can group (`LevelQueryCapabilities.group`) may be
   * grouped by this column. Default: true. Column presets set it per kind.
   */
  readonly groupable?: boolean;
  /** How rows group by this column. */
  readonly group?: ColumnGroupBehavior;
  /**
   * How a group row summarizes this column, computed by the source from the
   * group's rows. The group row shows the result with the column's own
   * `renderCell`. Omitted: the group row's cell is empty.
   */
  readonly aggregate?: ColumnAggregate;
};

/**
 * How rows group by a column.
 */
export type ColumnGroupBehavior = {
  /**
   * Maps a cell value to its group key. Rows whose keys are equal
   * (SameValueZero) share a group; `null`, `undefined` and `""` all mean the
   * blank group. Default: the value itself. A key must be a string, number,
   * boolean or bigint, such as a day for a timestamp; any other key throws.
   */
  readonly key?: (value: unknown) => unknown;
  /**
   * The order of two keys that are not blank, for ordering a column's groups.
   * Default: the column's `compare` when the column has no `key` (keys are
   * then values); otherwise groups keep the order their first rows came in.
   */
  readonly compare?: (a: unknown, b: unknown) => number;
  /**
   * The group row's label for a key that is not blank. The blank group reads
   * "(Blank)". Default: the key as copy writes a cell value
   * (`cellToCsvString`).
   */
  readonly label?: (key: unknown) => string;
};

/**
 * A group aggregate: `"sum"` and `"avg"` of the finite numbers among the
 * values, `"min"` and `"max"` by the column's `compare` (a grouping source
 * rejects them on a column without one), `"count"` of the values that are
 * not blank, or a function of the group's values in display order. Values
 * are those of the group's data rows; blank values are left out of every
 * built-in aggregate.
 */
export type ColumnAggregate =
  | "sum"
  | "avg"
  | "min"
  | "max"
  | "count"
  | ((values: readonly unknown[]) => unknown);

/** How a grouped level shows its group rows (see `LevelSchema.grouping`). */
export type LevelGroupingConfig = {
  /**
   * Whether group rows start expanded, including groups that appear later.
   * Default: true.
   */
  readonly defaultExpanded?: boolean;
};

export type RowHeaderColumn<ColumnName extends string = ColId> =
  { readonly column: ColumnName } | "empty-selectable-cell" | "none";

export function editStartsOn(
  column: ColumnSchema,
  gesture: CellEditGesture,
): boolean {
  return column.edit?.startsOn.includes(gesture) ?? false;
}

/**
 * The cell action of `column` on `row`'s cell: the column's `activation`,
 * except on a summary cell (`cellValues: "summary"`), which runs none.
 */
export function cellActivationOf(
  row: LevelRow,
  column: ColumnSchema,
): CellActivation | undefined {
  return capabilitiesFor(row.kind).cellValues === "own"
    ? column.activation
    : undefined;
}

export function activationStartsOn(
  activation: CellActivation | undefined,
  gesture: CellActivationGesture,
): boolean {
  return activation?.startsOn.includes(gesture) ?? false;
}

export function describeCellActivation(
  activation: CellActivation,
  context: CellActivationContext,
): CellActivationState {
  if (typeof activation.describe === "string") {
    return {
      label: activation.describe,
      availability: { kind: "enabled" },
    };
  }
  return activation.describe(context);
}

/**
 * Same-level parent/child rows: the rows of one level form a tree through a
 * parent-key field, and render as one list under one header.
 *
 * Example: accounts whose `parent_id` column holds the row key of their
 * parent account. The grid derives depth, visibility, and expansion from the
 * flat rows a source delivers; the source keeps its sort and filter duties.
 * The column wrapped with `withTreeColumn` draws the indentation and the
 * expand control.
 */
export type LevelTreeConfig = {
  /**
   * Field in `TreeNode.columns` holding the parent's row key. `null`,
   * `undefined`, and `""` mark a top-level row. The value is compared with
   * row keys as `String(value)`.
   */
  readonly parentKeyField: string;
  /**
   * The value `addChild` writes into a new child's `parentKeyField`, read
   * from the parent row. Supply it when the field holds a typed key, such as
   * a number for an integer id, so a draft child stores the same value as
   * the rows the source delivers. `String` of the value must equal the
   * parent's row key. Default: the parent's row key.
   */
  readonly parentKeyValue?: (parent: TreeNode) => unknown;
};

// Level/grid schema — static shape of a grid, separate from data.
//
// `GridSchema` is produced once by the host and passed to `createGridRuntime`.
// It declares which levels exist and how they connect by name. It does NOT
// describe paths — paths emerge from data as `resolveChild` is invoked.
export type LevelSchema = {
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
  readonly rowHeaderColumn: RowHeaderColumn;
  readonly options: LevelOptions;
  // Names of child levels that hang off rows of this level. Order = render
  // order. A leaf level declares no children.
  readonly childLevels: readonly string[];
  /**
   * Same-level parent/child rows. A tree level declares no `childLevels`, so
   * a row's expand control has one meaning.
   */
  readonly tree?: LevelTreeConfig;
  /**
   * Whether this level's rows start expanded, including rows that load later.
   * A tree level shows its rows' children and defaults to `true`. A level
   * with child levels mounts each expanded row's child levels and defaults
   * to `false`, because each expanded row starts its child levels' fetches:
   * with `true`, a lazy child level sends one fetch per parent row on each
   * page.
   */
  readonly defaultExpanded?: boolean;
  /**
   * How group rows behave when the level's source groups its rows
   * (`LevelQueryCapabilities.group`). `defaultExpanded` here is about group
   * rows; `LevelSchema.defaultExpanded` is about child levels.
   */
  readonly grouping?: LevelGroupingConfig;
  /**
   * Columns frozen at the start of the level, counted after the row-header
   * column. Frozen columns, and the row-header column with them, stay in
   * view while the rest scroll sideways (`position: sticky` cells with an
   * opaque background). `0` freezes only the row-header column. Omitted, no
   * column is frozen, except under virtualization, where the row-header
   * column always is. Tabular presentation only.
   */
  readonly frozenColumns?: number;
  /**
   * Facts about a data row for styling it by its data. Each returned key is
   * rendered on the row element as `data-app-<key>`; an `undefined` value
   * renders nothing. Footer, subtotal and draft rows are not passed. A key
   * uses lowercase letters, digits and hyphens; any other key throws.
   *
   * Example: `rowAttributes: (row) => ({ status: String(row.columns.status) })`
   * with the CSS selector `[data-grid-part="row"][data-app-status="overdue"]`.
   */
  readonly rowAttributes?: (
    row: Extract<LevelRow, { kind: "data" }>,
  ) => Readonly<Record<string, string | undefined>>;
};

/**
 * Whether a level's rows start expanded: `LevelSchema.defaultExpanded`,
 * else `true` for a tree level and `false` for any other level.
 */
export function levelDefaultExpanded(
  schema: Pick<LevelSchema, "defaultExpanded" | "tree">,
): boolean {
  return schema.defaultExpanded ?? schema.tree !== undefined;
}

/**
 * Whether a level's group rows start expanded:
 * `LevelSchema.grouping.defaultExpanded`, else `true`.
 */
export function groupsDefaultExpanded(
  schema: Pick<LevelSchema, "grouping">,
): boolean {
  return schema.grouping?.defaultExpanded ?? true;
}

export type GridSchema = {
  readonly levels: Readonly<Record<string, LevelSchema>>;
  readonly rootLevel: string;
};
