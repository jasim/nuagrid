// The column layout of one level, kept outside React.
//
// It decides which data columns a level mounts and where each one goes, and
// it owns the DOM writes that must not wait for React:
//
// - Frozen columns (`LevelSchema.frozenColumns`, and the row-header column).
//   Their cells are `position: sticky`; their `left` offsets are CSS custom
//   properties on the level root (`--nua-grid-frozen-left-<i>`), with the
//   frozen width in `--nua-grid-frozen-width`. Without virtualization the
//   offsets are measured from the frozen header cells; with it they come
//   from the geometry model.
// - Virtualization (windowed). The track list is the model's pixel widths,
//   written straight to the root's `grid-template-columns` (not through the
//   inherited custom property, which would restyle every cell: P5 G2). The
//   column window is computed from the scroll element on at most one
//   animation frame per scroll, over the scrolling part with the frozen
//   width taken off, and returns early while the visible columns are still
//   inside the mounted ones. The cursor, editing, selection-anchor and
//   resizing columns stay mounted.
//
// React reads one snapshot per level (`useColumnLayout`), which changes only
// when the mounted column list changes.

import type { GridGeometry, LevelColumnsView } from "../../geometry";
import type { GridRuntime } from "../../runtime/runtime";
import { controllerFor } from "../../runtime/runtime-controls";
import type { ControllerState } from "../../types/controller-state";
import type { ColId, Coord, GridPath } from "../../types/identity";
import type { ColumnSchema, RowHeaderColumn } from "../../types/schema";
import { findGridCellElement } from "../internal/dom-targets";
import { pinnedCells } from "../virtualization/pinned-cells";
import { frozenDataColumnCount } from "./level-columns";
import {
  columnScrollParentOf,
  contentBoxOf,
  readScrollLeft,
  readScrollMetrics,
  readViewportWidth,
  writeScrollLeft,
  type ScrollTarget,
} from "../virtualization/scroll-element";
import type {
  CellPlacement,
  ColumnLayoutHost,
  ColumnLayoutSnapshot,
} from "./types";

/** Default extra width mounted on each side of the visible columns. */
export const DEFAULT_COLUMN_OVERSCAN_PX = 240;

/**
 * Which axes `revealCell` settles. "horizontal": the row virtualizer has
 * already put the row in view from the model, so the vertical offset is
 * left alone. "both": the cell's DOM element is scrolled into view too,
 * which settles the vertical offset.
 */
export type CellRevealAxes = "horizontal" | "both";

export type LevelColumnLayout = {
  readonly windowed: boolean;
  subscribe(listener: () => void): () => void;
  getSnapshot(): ColumnLayoutSnapshot;
  /** Starts DOM work for the level's root. Returns the cleanup. */
  attach(root: HTMLElement): () => void;
  /**
   * Scrolls a cell into view, horizontally from the model, then mounts its
   * columns, in the calling task; with "both", vertically from the DOM
   * cell as well. Returns false when the level is not windowed (the caller
   * scrolls the DOM cell itself).
   */
  revealCell(coord: Coord, axes?: CellRevealAxes): boolean;
  /** Column resize under virtualization writes the model. */
  beginResize(colId: ColId): boolean;
  resizeColumn(colId: ColId, widthPx: number): boolean;
  endResize(): void;
  /** Current pixel width of a column in the model, when windowed. */
  columnWidth(colId: ColId): number | null;
};

export function createLevelColumnLayout(args: {
  runtime: GridRuntime;
  path: GridPath;
  schema: readonly ColumnSchema[];
  rowHeaderColumn: RowHeaderColumn;
  frozenColumns: number | undefined;
  /** The grid host's column side; null when the grid is not virtualized. */
  host: ColumnLayoutHost | null;
}): LevelColumnLayout {
  const { runtime, path, schema, rowHeaderColumn, host } = args;
  const windowed = host !== null;
  const controller = controllerFor(runtime, path);
  const hasGutter = rowHeaderColumn === "empty-selectable-cell";
  const gutterTracks = hasGutter ? 1 : 0;
  const frozenData = frozenDataColumnCount(schema, rowHeaderColumn, args.frozenColumns);
  const frozenTracks = gutterTracks + frozenData;
  const overscanPx = host?.options.overscanColumnsPx ?? DEFAULT_COLUMN_OVERSCAN_PX;

  function placements(sticky: boolean) {
    const map = new Map<ColId, CellPlacement>();
    schema.forEach((column, i) => {
      const frozen = sticky && i < frozenData;
      map.set(column.id, {
        track: i + 1 + gutterTracks,
        explicit: windowed,
        frozenIndex: frozen ? i + gutterTracks : null,
        frozenEdge: frozen && i === frozenData - 1,
      });
    });
    const gutterPlacement: CellPlacement | null = hasGutter
      ? {
          track: 1,
          explicit: windowed,
          frozenIndex: sticky ? 0 : null,
          frozenEdge: sticky && frozenData === 0,
        }
      : null;
    return { placement: map, gutter: gutterPlacement };
  }
  // Under virtualization the row-header column is frozen even without
  // `frozenColumns` (problem statement 6), but drawn sticky only while the
  // level is wider than its viewport: a sticky cell in every row costs
  // paint on every vertical scroll (r0-bench flat-10k), and a level that
  // does not scroll sideways gains nothing from it.
  const autoFrozen = windowed && args.frozenColumns === undefined;
  const stickyPlacements = placements(true);
  const plainPlacements = autoFrozen ? placements(false) : stickyPlacements;
  let sticky = !autoFrozen;
  const indexById = new Map(schema.map((c, i) => [c.id, i]));
  const colCount = schema.length + gutterTracks;

  let snapshot: ColumnLayoutSnapshot = {
    windowed,
    // Windowed levels mount only the frozen columns until the root is
    // attached and the window is known (in the same layout phase).
    mounted: windowed ? schema.slice(0, frozenData) : schema,
    ...(sticky ? stickyPlacements : plainPlacements),
    colCount,
  };
  const listeners = new Set<() => void>();

  let root: HTMLElement | null = null;
  let geometry: GridGeometry | null = null;
  let scroller: ScrollTarget | null = null;
  // Window, as data-column indexes, inclusive; first > last when empty.
  let first = 0;
  let last = -1;
  let pinned: readonly number[] = [];
  let resizing: ColId | null = null;
  let lastScrollLeft = Number.NaN;
  let lastClientWidth = Number.NaN;
  // The level's origin: its left in the scroll element's content
  // (scroll-element.ts; see writeFrozen).
  let origin = 0;

  function notify() {
    for (const l of listeners) l();
  }

  function columns(): LevelColumnsView | null {
    return geometry?.levelColumns(path) ?? null;
  }

  function pinnedIndexes(s: ControllerState): readonly number[] {
    const ids = [...pinnedCells(s).map((c) => c.colId), resizing];
    const out: number[] = [];
    for (const id of ids) {
      if (id == null) continue;
      const i = indexById.get(id);
      if (i !== undefined && !out.includes(i)) out.push(i);
    }
    return out.sort((a, b) => a - b);
  }

  function rebuildMounted(): boolean {
    if (!windowed) return false;
    const set = new Set<number>();
    for (let i = 0; i < frozenData; i++) set.add(i);
    for (let i = Math.max(first, frozenData); i <= last; i++) set.add(i);
    for (const i of pinned) set.add(i);
    const indexes = [...set].sort((a, b) => a - b);
    const prev = snapshot.mounted;
    if (
      prev.length === indexes.length &&
      indexes.every((i, k) => schema[i] === prev[k])
    ) {
      return false;
    }
    snapshot = { ...snapshot, mounted: indexes.map((i) => schema[i]) };
    return true;
  }

  type Viewport = { scrollLeft: number; clientWidth: number; origin: number };

  function readViewport(): Viewport | null {
    if (!root || !scroller) return null;
    const metrics = readScrollMetrics(scroller);
    return {
      scrollLeft: metrics.scrollLeft,
      clientWidth: metrics.viewportWidth,
      origin: contentBoxOf(root, scroller).left,
    };
  }

  // Recomputes the column window. Returns whether the snapshot changed.
  function computeWindow(force: boolean): boolean {
    // Early return on the scroll offset and width alone, before reading the
    // root's rectangle: a grid with many nested levels has one listener per
    // level, and a vertical scroll must cost them nothing.
    if (!force && scroller) {
      if (
        readScrollLeft(scroller) === lastScrollLeft &&
        readViewportWidth(scroller) === lastClientWidth
      ) {
        return false;
      }
    }
    const cols = columns();
    const vp = readViewport();
    if (!cols || !vp) return false;
    lastScrollLeft = vp.scrollLeft;
    lastClientWidth = vp.clientWidth;
    if (vp.origin !== origin) {
      origin = vp.origin;
      writeFrozen((i) => cols.placementAt(i).left, cols.frozenWidth());
      applyWidth();
    }
    let stickyChanged = false;
    if (autoFrozen) {
      const overflows = cols.totalWidth() > vp.clientWidth - vp.origin + 0.5;
      if (overflows !== sticky) {
        sticky = overflows;
        snapshot = {
          ...snapshot,
          ...(sticky ? stickyPlacements : plainPlacements),
        };
        stickyChanged = true;
      }
    }
    const { start, end } = visibleSpan(cols, vp);
    if (!force && first <= last) {
      const a = cols.placementAt(first + gutterTracks);
      const b = cols.placementAt(last + gutterTracks);
      const mountedStart = a.scrollingLeft ?? 0;
      const mountedEnd = (b.scrollingLeft ?? 0) + b.width;
      // Early return: the visible columns are all mounted, with half the
      // overscan to spare on each side (clamped to the scrolling part). The
      // window moves before the view reaches its edge, so each move mounts
      // a few columns rather than a whole overscan's worth (r2-combine, T4).
      const margin = overscanPx / 2;
      if (
        Math.max(0, start - margin) >= mountedStart &&
        Math.min(cols.scrollingWidth(), end + margin) <= mountedEnd
      ) {
        return stickyChanged;
      }
    }
    ({ first, last } = windowOver(cols, start, end));
    return rebuildMounted() || stickyChanged;
  }

  // Whether frozen cells are drawn sticky now: some frozen track exists and
  // the level draws its sticky placements.
  function holdsFrozen(): boolean {
    return sticky && frozenTracks > 0;
  }

  // The scrolling part's visible span, in its own coordinates. A scrolling
  // column sits at `origin + frozenWidth + scrollingLeft` in the scroll
  // element's content.
  //
  // - Sticky frozen columns never move: they stay at the x they have at
  //   scroll 0, `origin` to `origin + frozenWidth` in the viewport, and the
  //   scrolling columns show from `scrollLeft` past them.
  // - Without them the level scrolls as a whole, so the first visible
  //   scrolling column is the one at the viewport's left edge,
  //   `scrollLeft - origin - frozenWidth` (a level right of its scroller's
  //   content edge, scrolled sideways, shows columns from there).
  //
  // Either way the span ends at the viewport's right edge.
  function visibleSpan(cols: LevelColumnsView, vp: Viewport): { start: number; end: number } {
    const offset = vp.origin + cols.frozenWidth();
    return {
      start: holdsFrozen()
        ? vp.scrollLeft
        : Math.max(0, vp.scrollLeft - offset),
      end: Math.min(
        cols.scrollingWidth(),
        vp.scrollLeft + vp.clientWidth - offset,
      ),
    };
  }

  // The window over a visible span: the scrolling columns that meet it,
  // grown by the overscan on each side, as data-column indexes (first >
  // last when empty).
  function windowOver(
    cols: LevelColumnsView,
    start: number,
    end: number,
  ): { first: number; last: number } {
    if (end <= 0 || cols.columnCount() <= frozenTracks) return { first: 0, last: -1 };
    const a = cols.scrollingColumnAt(Math.max(0, start - overscanPx));
    const b = cols.scrollingColumnAt(
      Math.max(0, Math.min(cols.scrollingWidth() - 0.5, end + overscanPx)),
    );
    return {
      first: (a?.index ?? frozenTracks) - gutterTracks,
      last: (b?.index ?? frozenTracks) - gutterTracks,
    };
  }

  // A level created after the model is bound (a nested level mounting as
  // its parent row comes into view) computes a first window now, from the
  // scroll element the grid already uses and with the level's x taken as 0,
  // so its rows mount with their cells in the first commit. Rows that first
  // commit with only their frozen cells would be measured at the wrong
  // height and corrected a frame later, which moves the scroll anchor.
  // `attach` recomputes the window with the level's real x.
  function seedWindow() {
    if (!windowed || !host) return;
    const binding = host.binding(null);
    const sc = host.knownScroller();
    if (!binding || !sc) return;
    geometry = binding.geometry;
    const cols = columns();
    if (!cols) {
      geometry = null;
      return;
    }
    // The same window rule as `computeWindow`, with the level's x taken
    // as 0 (its root is not in the DOM yet).
    const { start, end } = visibleSpan(cols, {
      scrollLeft: readScrollLeft(sc),
      clientWidth: readViewportWidth(sc),
      origin: 0,
    });
    ({ first, last } = windowOver(cols, start, end));
    pinned = pinnedIndexes(controller.getState());
    rebuildMounted();
    geometry = null;
  }
  seedWindow();

  function update(force: boolean) {
    if (computeWindow(force)) notify();
  }

  function applyColumns() {
    const cols = columns();
    if (!root || !cols) return;
    const tracks: string[] = [];
    for (let i = 0; i < cols.columnCount(); i++) {
      tracks.push(`${cols.placementAt(i).width}px`);
    }
    // A trailing filler track takes whatever width the level's box has past
    // its columns, so rows (the containing block of their sticky frozen
    // cells) reach the level's right edge. A nested level narrower than its
    // parent would otherwise end early, and once scrolled past its end its
    // frozen cells would be pushed out with it.
    tracks.push("minmax(0, 1fr)");
    root.style.gridTemplateColumns = tracks.join(" ");
    writeFrozen((i) => cols.placementAt(i).left, cols.frozenWidth());
    applyWidth();
  }

  // The level is at least as wide as its columns. The root level is also
  // as wide as the widest level of the grid (host.reportExtent): a nested
  // level wider than its parent makes the content scroll past the root's
  // columns, and the root's rows, with their frozen cells, must reach that far.
  function applyWidth() {
    const cols = columns();
    if (!root || !cols || !host) return;
    host.reportExtent(path, origin + cols.totalWidth());
    const width =
      path === runtime.root.path
        ? Math.max(cols.totalWidth(), host.maxExtent() - origin)
        : cols.totalWidth();
    root.style.minWidth = `${width}px`;
  }

  // Sticky offsets are measured from the scroll element's left edge, so
  // each one adds the level's own x in the scrolled content (`origin`: 0 for
  // a root level at the scroller's edge, the indent for a nested level).
  // Frozen cells then stay exactly where they are at scroll 0.
  function writeFrozen(leftOf: (trackIndex: number) => number, width: number) {
    if (!root || frozenTracks === 0) return;
    for (let i = 0; i < frozenTracks; i++) {
      root.style.setProperty(
        `--nua-grid-frozen-left-${i}`,
        `${origin + leftOf(i)}px`,
      );
    }
    root.style.setProperty("--nua-grid-frozen-width", `${origin + width}px`);
    root.style.setProperty("--nua-grid-frozen-origin", `${origin}px`);
  }

  // Without virtualization the frozen offsets come from the frozen header
  // cells (or the first row's cells), which hold their tracks' widths.
  function attachMeasured(el: HTMLElement): () => void {
    if (frozenTracks === 0) return () => {};
    let observed: Element[] = [];
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    function frozenCells(): HTMLElement[] {
      const line =
        el.querySelector<HTMLElement>(
          ':scope > [data-grid-part="header"] > [data-grid-part="header-row"]',
        ) ??
        el.querySelector<HTMLElement>(
          ':scope > [data-grid-part="body"] > [data-grid-part="row"]',
        );
      if (!line) return [];
      const cells: HTMLElement[] = [];
      for (const child of Array.from(line.children)) {
        if (!(child instanceof HTMLElement)) continue;
        if (child.hasAttribute("data-frozen")) cells.push(child);
      }
      return cells;
    }
    const sc = columnScrollParentOf(el);
    function measure() {
      // Clamped at 0: the measured frozen offsets never start before the
      // content's left edge.
      origin = Math.max(0, contentBoxOf(el, sc).left);
      const cells = frozenCells();
      if (ro && (cells.length !== observed.length || cells.some((c, i) => c !== observed[i]))) {
        ro.disconnect();
        for (const c of cells) ro.observe(c);
        ro.observe(el);
        observed = cells;
      }
      const widths = cells.map((c) => c.getBoundingClientRect().width);
      const lefts: number[] = [];
      let x = 0;
      for (const w of widths) {
        lefts.push(x);
        x += w;
      }
      writeFrozen((i) => lefts[i] ?? x, x);
    }
    // The root is observed with the cells: the level can move inside the
    // scrolled content (a nested level's parent resizes), changing its origin.
    measure();
    return () => ro?.disconnect();
  }

  function attachWindowed(el: HTMLElement): () => void {
    geometry = host!.geometry(el);
    scroller = host!.scroller(el);
    const sc = scroller;
    applyColumns();
    pinned = pinnedIndexes(controller.getState());
    const offGeometry = geometry.subscribe((change) => {
      if (!change.columnsChangedAt.has(path)) return;
      applyColumns();
      update(true);
    });
    const offController = controller.subscribe((s) => {
      const next = pinnedIndexes(s);
      if (next.length === pinned.length && next.every((v, i) => v === pinned[i])) {
        return;
      }
      pinned = next;
      if (rebuildMounted()) notify();
    });
    const offExtent = host!.subscribeExtent(applyWidth);
    // One shared listener and frame per scroll element (host). A frame
    // also comes after the element resizes, and on the root level's element
    // the host has given the model the frame's viewport width before this
    // runs.
    const offScroll = host!.onHorizontalScroll(sc, () => update(false));
    update(true);
    return () => {
      offGeometry();
      offController();
      offExtent();
      host!.reportExtent(path, null);
      offScroll();
      geometry = null;
      scroller = null;
    };
  }

  return {
    windowed,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    attach(el) {
      root = el;
      let detach = windowed ? attachWindowed(el) : attachMeasured(el);
      // The named scroll element can resolve only after the commit (a ref
      // on an ancestor): attach again to the element it names then.
      const offScroller = windowed
        ? host!.onScrollerChange(() => {
            detach();
            detach = attachWindowed(el);
          })
        : () => {};
      return () => {
        offScroller();
        detach();
        if (root === el) root = null;
      };
    },
    revealCell(coord, axes = "both") {
      if (!windowed) return false;
      const cols = columns();
      const vp = readViewport();
      if (!cols || !vp || !root) return false;
      const p = cols.placement(coord.colId);
      if (p && (!p.frozen || !holdsFrozen())) {
        // The same rule as `visibleSpan`. With sticky frozen columns the
        // scrolling part is offset by scrollLeft itself (frozen columns stay
        // put), and the viewport it shares with them starts at origin.
        // Without them the level scrolls as a whole: the column's content x
        // is `origin + left`, against the whole viewport.
        const target = holdsFrozen()
          ? cols.revealScrollLeft(coord.colId, {
              scrollLeft: vp.scrollLeft,
              width: vp.clientWidth - vp.origin,
            })
          : revealWhole(vp, vp.origin + p.left, p.width);
        if (target !== vp.scrollLeft && scroller) writeScrollLeft(scroller, target);
      }
      update(true);
      if (axes === "both") {
        // The cursor column is pinned, so its cell is mounted now. The
        // browser settles the vertical axis (scroll-margin-top clears the
        // sticky header); horizontally the cell is already in view.
        findGridCellElement(root, coord)?.scrollIntoView({
          block: "nearest",
          inline: "nearest",
        });
      }
      return true;
    },
    beginResize(colId) {
      if (!windowed) return false;
      resizing = colId;
      pinned = pinnedIndexes(controller.getState());
      if (rebuildMounted()) notify();
      return true;
    },
    resizeColumn(colId, widthPx) {
      if (!windowed || !geometry) return false;
      geometry.setColumnWidth(path, colId, widthPx);
      return true;
    },
    endResize() {
      if (!windowed) return;
      resizing = null;
      pinned = pinnedIndexes(controller.getState());
      if (rebuildMounted()) notify();
    },
    columnWidth(colId) {
      return columns()?.placement(colId)?.width ?? null;
    },
  };
}

// The scroll offset that brings a box at content x `left`, `width` wide,
// into a viewport that shows the whole level (no sticky frozen columns):
// aligned left if it is to the left, aligned right if it is to the right
// (left if it is wider than the viewport), unchanged if it is in view.
function revealWhole(
  vp: { scrollLeft: number; clientWidth: number },
  left: number,
  width: number,
): number {
  const right = left + width;
  let target = vp.scrollLeft;
  if (left < target) target = left;
  else if (right > target + vp.clientWidth) {
    target = width > vp.clientWidth ? left : right - vp.clientWidth;
  }
  return Math.max(0, target);
}
