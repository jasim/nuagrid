// Domain types of the geometry model.
//
// The model answers "where is it" and "what is there" in CSS pixels for the
// rows and columns of every displayed level, without the DOM. Renderers feed
// it sizes (estimates first, measurements as rows are drawn) and read
// offsets back. Nothing here knows about scrolling: a scroll position is an
// argument to a query, never state.

import type { ColId, GridPath, RowId } from "../types/identity";
import type { LevelRowKind } from "../types/level-row";

/** A length or a position in CSS pixels. */
export type Px = number;

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/**
 * One displayed row as the model needs it. `LevelRow` and `DisplayedRowRef`
 * both satisfy it. `columns` is read only by content-sized column widths.
 */
export type GeometryRow = {
  readonly id: RowId;
  readonly kind: LevelRowKind;
  readonly columns?: Readonly<Record<ColId, unknown>>;
};

/** The height a row has before it is drawn and measured. */
export type RowHeightEstimate = Px | ((row: GeometryRow) => Px);

/**
 * The rows of one level in display order. `indexById` may be passed when the
 * caller already has it (the runtime's `DisplayedRows.rowIndexById`), which
 * saves the model building its own. Passing the same map object the level
 * holds says the rows are the same rows in the same places: the model then
 * skips its scan for reordered and departed rows.
 */
export type LevelRowsInput = {
  readonly rows: readonly GeometryRow[];
  readonly indexById?: ReadonlyMap<RowId, number>;
  /**
   * The rows changed because the level's sort or filter changed. Such a
   * change, like any update that changes the relative order of the rows
   * that stay, reports no anchor shift: the view keeps its scroll offset, as
   * a grid without virtualization does. Anchoring is for rows that change
   * height or count in place (expand, collapse, insert, remove, load,
   * measurement).
   */
  readonly queryChanged?: boolean;
};

/**
 * Where a row sits in its level, in level-local pixels: `top` is measured
 * from the top of the level's first row. A row's slot is the row followed
 * by the block of its expanded child levels, so the next row starts at
 * `top + height + childLevelsHeight`.
 */
export type RowPlacement = {
  readonly rowId: RowId;
  readonly index: number;
  readonly top: Px;
  readonly height: Px;
  /** Height of the block of child levels shown under the row; 0 if none. */
  readonly childLevelsHeight: Px;
  /** Whether `height` was measured, rather than estimated. */
  readonly measured: boolean;
};

/** The chrome a level draws above and below its rows. */
export type LevelChrome = {
  /** Status band, nested level label and column header. */
  readonly beforeRows: Px;
  /** Empty state and selection summary. */
  readonly afterRows: Px;
};

export const NO_CHROME: LevelChrome = Object.freeze({
  beforeRows: 0,
  afterRows: 0,
});

/** A row named across the whole grid. */
export type RowAnchor = {
  readonly path: GridPath;
  readonly rowId: RowId;
};

/**
 * What lies at a vertical offset of the grid, in grid pixels: offsets are
 * measured from the top of the root level's box. `top` and `height` describe
 * the item found.
 */
export type GridHit =
  | {
      readonly kind: "row";
      readonly path: GridPath;
      readonly rowId: RowId;
      readonly index: number;
      readonly top: Px;
      readonly height: Px;
    }
  | {
      readonly kind: "chrome";
      readonly path: GridPath;
      readonly part: "beforeRows" | "afterRows";
      readonly top: Px;
      readonly height: Px;
    };

/**
 * How far an anchored row moved in one change, so a renderer can add `delta`
 * to its scroll offset and keep the view steady.
 *
 * When the anchored row left the display, the model re-anchors: to the next
 * surviving row of the same level (else the previous one), or, when the
 * whole level went away, to the nearest ancestor row still displayed.
 * `replaced` names the row that was anchored before, and `delta` is the
 * movement of the new anchor. `anchor` is null when nothing is left to
 * anchor to; `delta` is then 0.
 */
export type AnchorShift = {
  readonly anchor: RowAnchor | null;
  readonly delta: Px;
  readonly replaced: RowAnchor | null;
};

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

/**
 * How a column's width is decided.
 *
 * - `px`: a pixel width, such as a resized column or a fixed track.
 * - `content`: computed from the column's formatted values (FC-1).
 * - `fill`: shares the viewport width left over by the other columns.
 */
export type ColumnWidthSource =
  | { readonly kind: "px"; readonly px: Px }
  | { readonly kind: "content"; readonly rule: ContentWidthRule }
  | { readonly kind: "fill"; readonly minPx: Px };

/** How a content-sized column turns values into a width. */
export type ContentWidthRule = {
  /** The text a cell shows for `value`. */
  readonly format: (value: unknown) => string;
  /** Header label; the column is at least as wide as it. */
  readonly headerText?: string;
  /** Added to the widest text: the cell's horizontal padding and border. */
  readonly paddingPx: Px;
  readonly minPx: Px;
  /** `Infinity` for no ceiling, as `max-content` has none. */
  readonly maxPx: Px;
};

export type ColumnInput = {
  readonly colId: ColId;
  readonly width: ColumnWidthSource;
};

/**
 * The columns of one level in display order. The first `frozenCount` are
 * frozen: they stay in view while the rest scroll. A row-header gutter that
 * is not a schema column goes first, under an id of the caller's choosing,
 * and counts as frozen.
 */
export type LevelColumnsInput = {
  readonly columns: readonly ColumnInput[];
  readonly frozenCount: number;
};

/**
 * Where a column sits in its level. `left` is measured from the level's
 * left edge with every column laid out side by side, frozen ones first.
 * `scrollLeft` is measured from the start of the scrolling part; it is null
 * for a frozen column.
 */
export type ColumnPlacement = {
  readonly colId: ColId;
  readonly index: number;
  readonly left: Px;
  readonly width: Px;
  readonly frozen: boolean;
  readonly scrollingLeft: Px | null;
};

/** The horizontal viewport of a level's scrolling part. */
export type HorizontalViewport = {
  /** Scroll offset of the scrolling part. */
  readonly scrollLeft: Px;
  /** Width of the whole viewport, frozen columns included. */
  readonly width: Px;
};

// ---------------------------------------------------------------------------
// Change notifications
// ---------------------------------------------------------------------------

/**
 * One notification from the model. Several updates made inside
 * `GridGeometry.batch` arrive as one change.
 */
export type GeometryChange = {
  /** Paths whose row offsets or level heights changed. */
  readonly rowsChangedAt: ReadonlySet<GridPath>;
  /** Paths whose column widths, order or frozen count changed. */
  readonly columnsChangedAt: ReadonlySet<GridPath>;
  /** Present when an anchor is set and row geometry changed. */
  readonly anchorShift: AnchorShift | null;
};
