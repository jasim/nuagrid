// One grid's virtualization host. It owns what the grid's rows and columns
// share, and holds the two as peers:
//
// - shared: the options, the scroll element (scroll-element.ts), one scroll
//   frame hub per scroll element (scroll-frames.ts), and the geometry
//   binding (lane F), bound from the first level root's styles;
// - `rows`: the row virtualizer, one per grid (row-virtualizer.ts);
// - `columns`: what each level's column layout reads
//   (column-layout/level-column-layout.ts), plus the levels' extents.
//
// The root `GridLevel` creates the host; nested levels inherit it through
// `VirtualizationHostContext`.

import {
  bindGridGeometry,
  browserIdleScheduler,
  type GridGeometry,
  type RuntimeGeometry,
} from "../../geometry";
import type { GridRuntime } from "../../runtime/runtime";
import type { GridPath } from "../../types/identity";
import type { LevelSchema, RowHeaderColumn } from "../../types/schema";
import { levelColumnsInput } from "../column-layout/level-columns";
import { probeStyles, type ProbedStyles } from "../column-layout/measure";
import type {
  ColumnLayoutHost,
  GridVirtualization,
  LevelColumnWidths,
} from "../column-layout/types";
import {
  createRowVirtualizer,
  DEFAULT_ROW_HEIGHT_PX,
  type RowVirtualizer,
  type RowVirtualizerHost,
} from "./row-virtualizer";
import {
  columnScrollParentOf,
  overflowsVertically,
  readViewportWidth,
  rowScrollParentOf,
  scrollTargetOf,
  type RowScrollParent,
  type ScrollTarget,
} from "./scroll-element";
import { createScrollFrames, type ScrollFrames } from "./scroll-frames";

/** One grid's virtualization: the row virtualizer and the column side. */
export type VirtualizationHost = {
  /** The options the grid was last rendered with. */
  readonly options: GridVirtualization;
  /** The grid's row windows (lane P1). */
  readonly rows: RowVirtualizer;
  /** What each level's column layout reads (lane P6). */
  readonly columns: ColumnLayoutHost;
  /**
   * Resolves the named scroll element again, after the commit (a function
   * that reads a ref returns null in the grid's first layout effects, since
   * React attaches an ancestor's ref after its children's effects). When it
   * now names another element, the rows and columns re-attach to it.
   */
  refreshScroller(): void;
  /**
   * Releases the rows and the geometry binding. Not final: the next commit
   * binds again (StrictMode, Fast Refresh, <Activity>).
   */
  dispose(): void;
};

export function createVirtualizationHost(args: {
  runtime: GridRuntime;
  getOptions: () => GridVirtualization;
  /**
   * The chrome's column-width hook, read each time the model registers a
   * level's columns, so a chrome that gains, loses or swaps the hook while
   * the host lives is followed. A level registered earlier keeps the
   * widths it was given: the model reads a level's columns only when the
   * level registers.
   */
  getLevelColumnWidths: () => LevelColumnWidths | undefined;
  rowHeaderColumnFor: (schema: LevelSchema) => RowHeaderColumn;
}): VirtualizationHost {
  // ------------------------------------------------------------------
  // The scroll elements
  // ------------------------------------------------------------------

  // The rows and the columns each have one (scroll-element.ts says how each
  // is found). They are the same element unless an ancestor scrolls
  // sideways without a height bound, like an `overflow-x: auto` wrapper in
  // a page that scrolls.
  let rowScroller: ScrollTarget | null = null;
  let columnScroller: ScrollTarget | null = null;
  // The columns' element for `lastRoot`, which refreshScroller compares
  // (a nested level's may differ).
  let rootColumnScroller: ScrollTarget | null = null;
  // The root level's root, from the rows; the columns' last level root
  // until the rows attach.
  let lastRoot: HTMLElement | null = null;
  // Ancestors the rows passed over because they did not overflow
  // (`RowScrollParent.skipped`), checked again when the grid's height changes.
  let skipped: readonly HTMLElement[] = [];
  const scrollerListeners = new Set<() => void>();
  let warnedUnresolved = false;
  // Set once a named scroll element still gave nothing after a commit: the
  // grid then finds its scroll elements as if none were named.
  let unresolved = false;
  // The named element refreshScroller last saw.
  let lastNamed: HTMLElement | null = null;

  function namedScroller(): HTMLElement | null {
    const named = args.getOptions().scrollElement;
    return (typeof named === "function" ? named() : named) ?? null;
  }

  // A named scroll element that does not resolve yet (a function reading a
  // ref on an ancestor, before React attaches it) gives the window for the
  // first commit: its height is the browser window's, so the first window
  // is small. `refreshScroller` moves to the named element after the
  // commit.
  function waitingForNamed(named: HTMLElement | null): boolean {
    return !named && !!args.getOptions().scrollElement && !unresolved;
  }

  function resolveRows(root: HTMLElement): RowScrollParent {
    const named = namedScroller();
    // A named element is taken as given, bounded or not: the host chose it.
    if (named) return { target: scrollTargetOf(named), skipped: [] };
    if (waitingForNamed(named)) return { target: window, skipped: [] };
    const found = rowScrollParentOf(root);
    return { target: scrollTargetOf(found.target), skipped: found.skipped };
  }

  function resolveColumns(root: HTMLElement): ScrollTarget {
    const named = namedScroller();
    if (waitingForNamed(named)) return window;
    return scrollTargetOf(columnScrollParentOf(root, named));
  }

  function rowScrollerFor(root: HTMLElement): ScrollTarget {
    lastRoot = root;
    const rows = resolveRows(root);
    skipped = rows.skipped;
    rowScroller = rows.target;
    watchGrowth(root);
    return rowScroller;
  }

  // While the rows passed over an ancestor, a change of the grid's height
  // (rows added, a level expanded) checks it again: the grid's own updates
  // do not re-render the `GridLevel` that runs refreshScroller, and a box
  // with a fixed height does not resize when its content grows.
  let growth: ResizeObserver | null = null;
  function watchGrowth(root: HTMLElement): void {
    growth?.disconnect();
    growth = null;
    if (skipped.length === 0 || typeof ResizeObserver === "undefined") return;
    growth = new ResizeObserver(() => refreshScroller());
    growth.observe(root);
  }

  function columnScrollerFor(root: HTMLElement): ScrollTarget {
    lastRoot ??= root;
    columnScroller = resolveColumns(root);
    if (root === lastRoot) {
      rootColumnScroller = columnScroller;
      feedViewportWidth();
    }
    return columnScroller;
  }

  function refreshScroller(): void {
    if (!lastRoot) return;
    // The columns' element follows styles only (and the named element), so
    // nothing changes after a commit unless the named element does, or an
    // ancestor the rows passed over now overflows (a bounded box the grid
    // has grown past).
    const isNamed = !!args.getOptions().scrollElement;
    const el = isNamed ? namedScroller() : null;
    let changed = el !== lastNamed;
    lastNamed = el;
    if (isNamed && !el && !unresolved) {
      unresolved = changed = true;
      if (!warnedUnresolved && typeof console !== "undefined") {
        warnedUnresolved = true;
        console.warn(
          "nuagrid: virtualization.scrollElement returned no element after mount; " +
            "the grid uses its nearest scrolling ancestors instead.",
        );
      }
    }
    if (!changed && !skipped.some(overflowsVertically)) return;
    const rows = resolveRows(lastRoot);
    const columns = resolveColumns(lastRoot);
    skipped = rows.skipped;
    if (rows.target === rowScroller && columns === rootColumnScroller) return;
    for (const listener of Array.from(scrollerListeners)) listener();
  }

  function onScrollerChange(listener: () => void): () => void {
    scrollerListeners.add(listener);
    return () => {
      scrollerListeners.delete(listener);
    };
  }

  // One frame hub per scroll element, shared by the rows and every level's
  // columns, detached when its last listener leaves.
  const frames = new Map<ScrollTarget, ScrollFrames>();

  function framesFor(target: ScrollTarget): ScrollFrames {
    let hub = frames.get(target);
    if (!hub) {
      hub = createScrollFrames(target);
      frames.set(target, hub);
    }
    return hub;
  }

  function release(target: ScrollTarget, hub: ScrollFrames): void {
    if (!hub.idle() || frames.get(target) !== hub) return;
    hub.detach();
    frames.delete(target);
  }

  // ------------------------------------------------------------------
  // The geometry binding
  // ------------------------------------------------------------------

  let binding: RuntimeGeometry | null = null;
  let styles: ProbedStyles | null = null;

  // The model's viewport width, the width `fill` columns share, is the
  // width of the root level's column scroll element. The host sets it when
  // it binds the model and then at the start of every frame of that
  // element's hub, before any row or column window of the frame reads the
  // model: a window that compared a new width with column widths shared out
  // from the old one would flip and flip back. A nested level's own column
  // scroll element never sets it (one model, one width).
  let viewportFeed: { target: ScrollTarget; off: () => void } | null = null;

  function feedViewportWidth(): void {
    const target = binding ? rootColumnScroller : null;
    if (viewportFeed && viewportFeed.target === target) return;
    viewportFeed?.off();
    viewportFeed = null;
    if (!binding || !target) return;
    const geometry = binding.geometry;
    const hub = framesFor(target);
    const off = hub.onFrameStart((m) => geometry.setViewportWidth(m.viewportWidth));
    viewportFeed = {
      target,
      off: () => {
        off();
        release(target, hub);
      },
    };
    geometry.setViewportWidth(readViewportWidth(target));
  }

  function bind(root: HTMLElement): RuntimeGeometry {
    if (binding) return binding;
    styles = probeStyles(root);
    const sc = columnScrollerFor(root);
    binding = bindGridGeometry(args.runtime, {
      rowHeight: args.getOptions().rowHeight ?? DEFAULT_ROW_HEIGHT_PX,
      textMeasurer: styles.cell.measurer,
      // The first viewport width; feedViewportWidth keeps it current.
      viewportWidth: readViewportWidth(sc),
      // Above EXACT_WIDTH_ROWS content widths are sampled; the exact pass
      // widens a clipped column while the browser is idle.
      idle: browserIdleScheduler(),
      levelColumns: ({ path, schema }) =>
        levelColumnsInput({
          path,
          schema,
          rowHeaderColumn: args.rowHeaderColumnFor(schema),
          styles: styles!,
          levelColumnWidths: args.getLevelColumnWidths(),
        }),
    });
    feedViewportWidth();
    return binding;
  }

  function sharedBinding(root: HTMLElement | null): RuntimeGeometry | null {
    return binding ?? (root ? bind(root) : null);
  }

  // ------------------------------------------------------------------
  // The rows
  // ------------------------------------------------------------------

  const rowHost: RowVirtualizerHost = {
    get options() {
      return args.getOptions();
    },
    scroller: rowScrollerFor,
    onScrollerChange,
    binding: sharedBinding,
    onVerticalScroll(target, onFrame) {
      const hub = framesFor(target);
      const off = hub.onVertical(onFrame);
      return {
        request: () => hub.request(),
        off: () => {
          off();
          release(target, hub);
        },
      };
    },
  };
  const rows = createRowVirtualizer(args.runtime, rowHost);

  // ------------------------------------------------------------------
  // The columns
  // ------------------------------------------------------------------

  const extents = new Map<GridPath, number>();
  const extentListeners = new Set<() => void>();
  let widest = 0;

  const columns: ColumnLayoutHost = {
    get options() {
      return args.getOptions();
    },
    scroller: columnScrollerFor,
    onScrollerChange,
    geometry(root): GridGeometry {
      return bind(root).geometry;
    },
    binding: sharedBinding,
    knownScroller: () => columnScroller,
    reportExtent(path, right) {
      if (right === null) extents.delete(path);
      else if (extents.get(path) === right) return;
      else extents.set(path, right);
      let next = 0;
      for (const x of extents.values()) next = Math.max(next, x);
      if (next === widest) return;
      widest = next;
      for (const l of extentListeners) l();
    },
    maxExtent: () => widest,
    subscribeExtent(listener) {
      extentListeners.add(listener);
      return () => extentListeners.delete(listener);
    },
    onHorizontalScroll(target, onFrame) {
      const hub = framesFor(target);
      const off = hub.onHorizontal(onFrame);
      return () => {
        off();
        release(target, hub);
      };
    },
  };

  return {
    get options() {
      return args.getOptions();
    },
    rows,
    columns,
    refreshScroller,
    dispose() {
      growth?.disconnect();
      growth = null;
      rows.dispose();
      viewportFeed?.off();
      viewportFeed = null;
      binding?.dispose();
      binding = null;
    },
  };
}
