import type {
  GridGeometry,
  LevelColumnsInput,
  Px,
  RuntimeGeometry,
} from "../../geometry";
import type { ScrollTarget } from "../virtualization/scroll-element";
import type { ColId, GridPath } from "../../types/identity";
import type { ColumnSchema, RowHeaderColumn } from "../../types/schema";

/**
 * Virtualization options, the object form of `<GridLevel virtualization>`.
 * Virtualization is on by default; `virtualization={false}`
 * turns it off. With it, every column has a pixel width from the geometry
 * model, each cell places itself in its track, and only the rows and
 * columns in and near the viewport are mounted.
 */
export type GridVirtualization = {
  /**
   * The element that scrolls the grid's rows. Without it, the rows follow
   * the nearest ancestor that scrolls vertically and is height-bounded (its
   * content overflows it), else the window; an `overflow-x: auto` wrapper
   * with no height is passed over. The columns follow the nearest ancestor
   * that scrolls sideways, up to this element, else the window.
   */
  readonly scrollElement?: HTMLElement | (() => HTMLElement | null);
  /** Row height estimate, in px, for the geometry model. */
  readonly rowHeight?: number;
  /**
   * Extra height, in px, of rows mounted above and below the visible rows.
   * Default 480. The row window moves once the view comes within half of
   * it of the window's edge.
   */
  readonly overscanRowsPx?: number;
  /**
   * Extra width, in px, of columns mounted on each side of the visible
   * columns. Default 240. The column window moves once the view comes
   * within half of it of the window's edge.
   */
  readonly overscanColumnsPx?: number;
};

/** The id the row-header gutter has in the geometry model. */
export const ROW_HEADER_GUTTER_ID = "__nua_row_header__";

/**
 * Where one cell of a column goes. Stable for a column while the level's
 * columns, frozen count and windowing mode stay the same, so a cell's props
 * do not change when the window moves.
 */
export type CellPlacement = {
  /** 1-based grid track; the row-header gutter is track 1 when present. */
  readonly track: number;
  /** Set `grid-column` and `aria-colindex` (windowed levels only). */
  readonly explicit: boolean;
  /** Position among the frozen columns, or null for a scrolling column. */
  readonly frozenIndex: number | null;
  /** The last frozen column. */
  readonly frozenEdge: boolean;
};

export type ColumnLayoutSnapshot = {
  /** Columns are windowed: only `mounted` columns render. */
  readonly windowed: boolean;
  /** The data columns to render, in column order. */
  readonly mounted: readonly ColumnSchema[];
  /** Placement of every data column, mounted or not. */
  readonly placement: ReadonlyMap<ColId, CellPlacement>;
  /** Placement of the row-header gutter, when the level has one. */
  readonly gutter: CellPlacement | null;
  /** Tracks in all, for `aria-colcount`. */
  readonly colCount: number;
};

/** What a chrome's column-width hook is told about the level. */
export type LevelColumnWidthContext = {
  readonly path: GridPath;
  readonly levelName: string;
  readonly schema: readonly ColumnSchema[];
  readonly rowHeaderColumn: RowHeaderColumn;
  /** Data columns frozen at the start (the row-header column included). */
  readonly frozenDataColumns: number;
  /** The row-header gutter, when the level draws one, under its model id. */
  readonly rowHeaderGutter: { readonly colId: ColId; readonly widthPx: Px } | null;
  /** Horizontal padding of a body cell, in px. */
  readonly cellPaddingPx: Px;
  /** Width a header label needs, padding and header controls included. */
  readonly headerWidth: (text: string) => Px;
};

export type LevelColumnWidths = (
  context: LevelColumnWidthContext,
) => LevelColumnsInput;

/**
 * What a level's column layout needs from the grid's virtualization host
 * (virtualization/host.ts): the options, the shared scroll element, the
 * geometry model, the scroll frames, and the levels' extents.
 */
export type ColumnLayoutHost = {
  /** The options the grid was last rendered with. */
  readonly options: GridVirtualization;
  /**
   * The columns' scroll element for a level root: the nearest ancestor that
   * scrolls sideways (up to the named `scrollElement`), else the window
   * (`columnScrollParentOf`). It may differ from the rows' one.
   */
  scroller(root: HTMLElement): ScrollTarget;
  /** Called when the rows' or the columns' scroll element changes. */
  onScrollerChange(listener: () => void): () => void;
  /** The geometry model, bound on first call from the root's styles. */
  geometry(root: HTMLElement): GridGeometry;
  /**
   * The geometry binding: bound from `root`'s styles on the first call with
   * a root, then shared. With null, the binding if there is one.
   */
  binding(root: HTMLElement | null): RuntimeGeometry | null;
  /** The columns' scroll element last resolved for a level root, if any. */
  knownScroller(): ScrollTarget | null;
  /**
   * Each level's right edge in the scrolled content (its origin plus its
   * columns), or null when it leaves. The root level is made at least as
   * wide as the widest, so every level's rows reach the scrolled content's
   * right edge and their sticky frozen cells are never pushed out.
   */
  reportExtent(path: GridPath, right: number | null): void;
  /** The widest reported extent. */
  maxExtent(): number;
  subscribeExtent(listener: () => void): () => void;
  /**
   * Calls `onFrame` at most once per animation frame after `scroller`
   * scrolled sideways or changed width (scroll-frames.ts). A frame whose
   * horizontal offset and width did not change calls nobody.
   */
  onHorizontalScroll(scroller: ScrollTarget, onFrame: () => void): () => void;
};
