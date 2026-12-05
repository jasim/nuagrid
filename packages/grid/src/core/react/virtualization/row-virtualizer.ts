// Per-level row windows against one scroll element (virtualization lane P1).
//
// Each mounted level body renders a window of its own rows: the rows that
// overlap the viewport plus an overscan band, with spacer elements for the
// rows above and below. An expanded row's child levels are part of the row's
// slot, as the geometry model folds them, so a parent window treats them as
// one block. A child level, once its parent row is mounted, windows its own
// rows against the same scroll element. The DOM nesting is unchanged.
//
// This object lives outside React, one per grid, owned by the grid's
// virtualization host (virtualization/host.ts) next to the column side. It
// shares the host's geometry binding (lane F), scroll element and scroll
// frames (scroll-frames.ts) with the column layouts: one passive listener and one animation frame per scroll element
// move the row windows and then the column windows, so a diagonal scroll
// renders both in one task. A frame returns early while every mounted level's
// visible range is inside its rendered range. React learns about a new window
// through a per-level external store, so only the levels whose window moved
// render.
//
// Coordinates:
//   - grid offsets (the geometry model's): from the top of the root level's
//     `Grid` element;
//   - level-local offsets: from a level's first row (`levelTop + beforeRows`);
//   - content offsets: the scroll element's content, `scrollTop` space
//     (scroll-element.ts).
// `origin` is the root `Grid` element's origin: its top in content offsets.
// Every read of the scroll element goes through scroll-element.ts.

import {
  bindGridGeometry,
  type GridGeometry,
  type LevelChrome,
  type RowAnchor,
  type RuntimeGeometry,
  type TextMeasurer,
} from "../../geometry";
import type { GridVirtualization } from "../column-layout/types";
import { createScrollFrames } from "./scroll-frames";
import type { GridRuntime } from "../../runtime/runtime";
import type { GridLevelRuntime } from "../../runtime/grid-level-runtime";
import {
  controllerFor,
  cursorManagerFor,
} from "../../runtime/runtime-controls";
import {
  makeRowId,
  trailingEdge,
  type GridPath,
  type RowId,
} from "../../types/identity";
import { writeLevelAriaRows } from "./aria-rows";
import { pinnedCells } from "./pinned-cells";
import type { GridEffect } from "../../types/effects";
import {
  contentBoxOf,
  readContentHeight,
  readScrollTop,
  readViewportHeight,
  scrollTargetOf,
  writeScrollTop,
  type ScrollTarget,
} from "./scroll-element";

/**
 * What the row virtualizer needs from the grid's virtualization host: the
 * options, the scroll element, the one geometry binding and the one scroll
 * scheduler per scroll element.
 */
export type RowVirtualizerHost = {
  readonly options: GridVirtualization;
  /**
   * The rows' scroll element for the root level's root; `<body>` and
   * `<html>` are the window. It may differ from the columns' one.
   */
  scroller(root: HTMLElement): ScrollTarget;
  /** Called when the rows' or the columns' scroll element changes. */
  onScrollerChange?(listener: () => void): () => void;
  /**
   * The grid's geometry binding. With a root it binds the model if it is not
   * bound yet (fonts are probed from the root); with null it only returns
   * the binding when there is one.
   */
  binding(root: HTMLElement | null): RuntimeGeometry | null;
  /**
   * Calls `onFrame` at most once per animation frame after the scroller
   * scrolled vertically or changed height, or after `request()`. The same
   * frame then runs the horizontal (column) listeners.
   */
  onVerticalScroll(
    scroller: ScrollTarget,
    onFrame: () => void,
  ): { off(): void; request(): void };
};

/** The rendered band of one level, in level-local pixels. */
export type LevelWindow = { readonly top: number; readonly bottom: number };

/** A level's displayed row ids, as the runtime orders them now. */
export type RowIdsInOrder = {
  readonly count: number;
  at(index: number): RowId | undefined;
  /**
   * A row's index, from an index the runtime already keeps (the level's
   * displayed rows). Optional: without it, a lagging plan scans `at`.
   */
  indexOf?(rowId: RowId): number | undefined;
};

/** One piece of a windowed body, in display order. */
export type BodyPiece =
  | { readonly kind: "spacer"; readonly key: string; readonly height: number }
  | { readonly kind: "row"; readonly index: number };

export const DEFAULT_ROW_HEIGHT_PX = 33;
export const DEFAULT_OVERSCAN_PX = 480;

// The window of a level before the geometry model is bound: no rows.
const UNBOUND_WINDOW: LevelWindow = { top: 0, bottom: 0 };

type Scroller = {
  readonly target: ScrollTarget;
  readonly frames: { off(): void; request(): void };
};

type ElementInfo =
  | { readonly kind: "row"; readonly path: GridPath; readonly rowId: RowId }
  | { readonly kind: "box"; readonly path: GridPath };

export type RowVirtualizer = ReturnType<typeof createRowVirtualizer>;

// A per-character estimate for the standalone host (unit tests, no DOM).
const FALLBACK_MEASURER: TextMeasurer = { measure: (text) => text.length * 7 };

/**
 * A host for a virtualizer used without a grid (unit tests). Its frames
 * come from the same scroll-frame hub as the grid's (scroll-frames.ts), one
 * hub per call. Two things differ from the grid's host, both because there
 * is no level root to read: the geometry binding is made on first use with
 * a per-character text estimate instead of fonts probed from a root, and
 * the scroll element is the named one, else the root's parent.
 */
export function standaloneRowVirtualizerHost(
  runtime: GridRuntime,
  options: GridVirtualization = {},
): RowVirtualizerHost {
  let binding: RuntimeGeometry | null = null;
  return {
    options,
    scroller: (root) => {
      const named = options.scrollElement;
      const el = typeof named === "function" ? named() : named;
      return scrollTargetOf(el ?? root.parentElement);
    },
    binding: () =>
      (binding ??= bindGridGeometry(runtime, {
        rowHeight: options.rowHeight ?? DEFAULT_ROW_HEIGHT_PX,
        textMeasurer: FALLBACK_MEASURER,
      })),
    onVerticalScroll: (target, onFrame) => {
      const frames = createScrollFrames(target);
      const off = frames.onVertical(onFrame);
      return {
        request: () => frames.request(),
        off: () => {
          off();
          frames.detach();
        },
      };
    },
  };
}

export function createRowVirtualizer(
  runtime: GridRuntime,
  host: RowVirtualizerHost = standaloneRowVirtualizerHost(runtime),
) {
  const rootPath = runtime.root.path;
  const options = (): GridVirtualization => host.options;
  // The host's binding, once there is one; subscribed to on first sight.
  // `dispose` drops it, and the next commit asks the host again: under
  // StrictMode, Fast Refresh or <Activity>, effects are cleaned up and run
  // again on the same virtualizer, and the host binds a new model then.
  let binding: RuntimeGeometry | null = null;
  let offBinding: (() => void) | null = null;
  let disposed = false;
  // Disposed here, or the runtime disposed under it. A host may dispose the
  // runtime in a layout cleanup, before React's passive cleanup disposes
  // this virtualizer; a frame or a store notification in between must not
  // read the runtime, which throws once it is disposed (open bug 2).
  const stopped = () => disposed || runtime.isDisposed();
  // Counts model changes (and rebinds), so a commit can tell whether the
  // model moved since the render it commits (`commitPlan`).
  let modelVersion = 0;

  // Scroll state, read in one place per frame.
  let scroller: Scroller | null = null;
  let rootElement: HTMLElement | null = null;
  let detach: (() => void) | null = null;
  let scrollTop = 0;
  let viewportHeight =
    typeof window !== "undefined" && window.innerHeight > 0
      ? window.innerHeight
      : 800;
  let origin = 0;
  // Scroll content after the root `Grid` element (padding, page content
  // below the grid), read with the origin.
  let trailing = 0;
  // The root level's sticky header height, from its one measurement
  // (internal/sticky-header.ts, through `setStickyHeaderHeight`).
  let stickyTop = 0;
  // The scroll offset the anchor needs once the DOM shows the change that
  // moved it. Absolute, taken from the offset before the change: by the time
  // the DOM shows a shrink, the browser has already clamped the offset.
  let pendingTarget: number | null = null;
  // The last offset the grid asked for, and what the browser gave. While the
  // offset has not moved since, a short scroll range may have clamped it:
  // later corrections start from what was asked for, so clamping does not
  // add up.
  let asked: { wanted: number; got: number } | null = null;
  // Inside a ResizeObserver callback: window changes wait for the next
  // frame, so React does not mount new observed rows inside the observer's
  // own delivery (that would raise "ResizeObserver loop" errors).
  let measuring = false;
  // Inside a body's commit measurement (row heights, chrome).
  let measuringCommit = false;
  let windowsStale = false;

  const windows = new Map<GridPath, LevelWindow>();
  const windowListeners = new Map<GridPath, Set<() => void>>();
  const pinListeners = new Set<() => void>();
  const bodies = new Map<GridPath, HTMLElement>();
  const observedRows = new Map<GridPath, Map<Element, RowId>>();
  let elementInfo = new WeakMap<Element, ElementInfo>();
  // The row that holds DOM focus (a control inside a cell), kept mounted.
  let focusedRow: RowAnchor | null = null;
  let focusedLevel: GridPath | null = null;
  // Rows a level keeps mounted outside its window (perfNoRemounts):
  // - the rows pinned at its last commit (`afterCommit`). A cursor move
  //   renders the new pin before the keyboard scroll moves the window;
  //   without this, the row the cursor left would unmount in that render and
  //   mount again when the new window reaches it;
  // - after a change of its row offsets or height that is not a measurement,
  //   every row it drew at its last commit (`retainDrawnRows`).
  // Retention ends at the level's next commit, once that commit has read the
  // offset, or at the next frame, whichever comes first (`retainOnlyPins`,
  // `endRetentionAtNextFrame`).
  const retainedRows = new Map<GridPath, ReadonlySet<RowId>>();
  // Levels whose retention ends at the next frame.
  const retentionEnding = new Set<GridPath>();
  // A row a keyboard move scrolled to, held in view for a few frames.
  let revealed: {
    path: GridPath;
    rowId: RowId;
    scroll: number;
    frames: number;
  } | null = null;

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          // A resize can land after the host disposed the runtime and before
          // React's passive cleanup disposes this virtualizer.
          if (stopped()) return;
          measuring = true;
          try {
            geometry().batch(() => {
              for (const entry of entries) {
                const info = elementInfo.get(entry.target);
                if (!info || !entry.target.isConnected) continue;
                if (info.kind === "row") {
                  setRowHeight(info.path, info.rowId, entry.target);
                } else {
                  measureLevelBox(info.path, entry.target as HTMLElement);
                }
              }
            });
          } finally {
            measuring = false;
          }
          applyPendingScroll();
          holdRevealed();
          if (windowsStale) scheduleFrame();
        })
      : null;

  function rowHeightEstimate(): number {
    return options().rowHeight ?? DEFAULT_ROW_HEIGHT_PX;
  }

  function overscan(): number {
    return options().overscanRowsPx ?? DEFAULT_OVERSCAN_PX;
  }

  // The host binds the model on the first commit of any level (its fonts are
  // probed from a level root), or on the first call with a root here. Until
  // then a level draws no rows: the first commit binds, and the layout effect
  // that follows draws the first window before the first paint.
  //
  // Render-time snapshots (`windowOf`, `keptOutsideKey`) call this with no
  // root. That only picks up a binding the host already has, once; it never
  // binds a model, and a discarded render that picked it up leaves the same
  // state a committed one would.
  function ensureBinding(root: HTMLElement | null = null): RuntimeGeometry | null {
    if (binding) return binding;
    const bound = host.binding(root);
    if (!bound) return null;
    binding = bound;
    modelVersion++;
    offBinding = binding.geometry.subscribe((change) => {
      // The model can still change after the runtime is disposed (a
      // measurement in the gap before React's passive cleanup): no scroll
      // and no render from a disposed grid.
      if (stopped()) return;
      modelVersion++;
      if (change.anchorShift && change.anchorShift.delta !== 0 && scroller) {
        pendingTarget = (pendingTarget ?? baseScrollTop()) + change.anchorShift.delta;
      }
      // A change that is not a measurement (a sort, an insert, an expand)
      // ends a keyboard reveal's hold: the user's place is the anchor now.
      if (!measuring && !measuringCommit) {
        revealed = null;
        retainDrawnRows(change.rowsChangedAt);
      }
      if (measuring) {
        windowsStale = true;
        return;
      }
      recomputeAll();
      refreshLagging();
      // A sort, an insert or an expand can move a pinned row into or out of
      // its level's window without moving the window.
      for (const listener of pinListeners) listener();
    });
    return binding;
  }

  // A change of a level's row offsets or height that is not a measurement
  // (a sort, a filter, an insert, an expand or a collapse below it, a chrome
  // estimate, a removal) renders the level planned at the offset last read.
  // The offset can still move before that render is laid out: the browser's
  // scroll anchoring, anchored on an element of the page outside the grid,
  // can apply an adjustment there (bug 28), and a host may scroll in the
  // same task. The commit reads the new offset and the windows follow it in
  // a second render. The rows drawn before the change stay mounted through
  // the first, so a row the second window reaches keeps its element.
  function retainDrawnRows(paths: ReadonlySet<GridPath>): void {
    for (const path of paths) {
      const drawn = lastDrawn.get(path);
      if (!drawn || drawn.size === 0) continue;
      const kept = new Set(retainedRows.get(path));
      for (const rowId of drawn) kept.add(rowId);
      retainedRows.set(path, kept);
      endRetentionAtNextFrame(path);
    }
  }

  // The end of a level's retention: it keeps only its current pins.
  function retainOnlyPins(path: GridPath): void {
    retainedRows.set(path, pinnedRowIds(path));
  }

  // The level's retention ends at the next frame, whether or not it commits
  // before then: a retention that moved no window renders nothing, so no
  // commit would end it, and the rows would stay mounted for good.
  function endRetentionAtNextFrame(path: GridPath): void {
    retentionEnding.add(path);
    scheduleFrame();
  }

  // Only for code that runs once the binding exists (measurement, reveal).
  function geometry(): GridGeometry {
    const b = ensureBinding();
    if (!b) throw new Error("row virtualizer: geometry is not bound yet");
    return b.geometry;
  }

  // ------------------------------------------------------------------
  // Scroller
  // ------------------------------------------------------------------


  function currentScrollTop(): number {
    return scroller ? readScrollTop(scroller.target) : 0;
  }

  function scrollTo(value: number): void {
    if (!scroller) return;
    const top = Math.max(0, value);
    writeScrollTop(scroller.target, top);
    const mine = { wanted: top, got: currentScrollTop() };
    // The grid's own scrolls do not count as the user taking over the view.
    if (revealed) revealed.scroll = mine.got;
    asked = mine;
    // Clamping matters only between the corrections of one frame (an
    // estimate, then the measurement). Later, an equal offset may be the
    // user's own scroll to the end, so the request is forgotten.
    if (typeof requestAnimationFrame !== "undefined") {
      requestAnimationFrame(() => {
        if (asked === mine) asked = null;
      });
    }
  }

  function baseScrollTop(): number {
    const current = currentScrollTop();
    if (asked && Math.abs(current - asked.got) < 0.5) return asked.wanted;
    asked = null;
    return current;
  }

  function readViewport(): void {
    if (!scroller) return;
    viewportHeight = readViewportHeight(scroller.target);
  }

  // The root `Grid` element's origin (its top in content offsets) and the
  // content after it. Scrolling does not change them; content above the
  // grid or a resize can.
  function readOrigin(): void {
    if (!scroller || !rootElement) return;
    const box = contentBoxOf(rootElement, scroller.target);
    origin = box.top;
    trailing = Math.max(
      0,
      readContentHeight(scroller.target) - (origin + box.height),
    );
  }

  // The largest offset the scroll element will allow once the DOM shows the
  // model: the grid's height from the model, not from the DOM, which may
  // still show the content before a change.
  function maxScrollTop(): number {
    if (!binding || !rootElement) return Infinity;
    return Math.max(
      0,
      origin + binding.geometry.totalHeight() + trailing - viewportHeight,
    );
  }

  // The named scroll element resolved to another one after the commit:
  // move the listeners and the window to it.
  host.onScrollerChange?.(() => {
    const root = rootElement;
    if (!root || disposed) return;
    detach?.();
    attach(root);
    recomputeAll();
  });

  function attach(root: HTMLElement): void {
    if (rootElement === root && scroller) return;
    detach?.();
    rootElement = root;
    // The rows' scroll element, from the host; one listener and one frame
    // per scroll element, shared with the column layouts when theirs is the same.
    const target = host.scroller(root);
    const element = target instanceof HTMLElement ? target : null;
    const frames = host.onVerticalScroll(target, onFrame);
    scroller = { target, frames };
    const onScroll = () => scheduleFrame();
    const viewportObserver =
      element && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(onScroll)
        : null;
    if (element) viewportObserver?.observe(element);
    const onFocusIn = (event: FocusEvent) => trackFocus(event.target);
    // Focus leaving the grid for the page unpins what held it.
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node && root.contains(next)) return;
      if (next !== null) trackFocus(null);
    };
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    readViewport();
    scrollTop = currentScrollTop();
    readOrigin();
    detach = () => {
      frames.off();
      viewportObserver?.disconnect();
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", onFocusOut);
      rootElement = null;
      scroller = null;
      detach = null;
    };
  }

  function trackFocus(target: EventTarget | null): void {
    const el = target instanceof Element ? target : null;
    // The level that holds focus outside any row (its header, a status band
    // control, its root): its parent rows stay mounted, or a scroll would
    // unmount the level and drop focus to the root.
    const level =
      (el?.closest<HTMLElement>("[data-grid-path]")?.getAttribute("data-grid-path") as
        | GridPath
        | null
        | undefined) ?? null;
    const row = el?.closest<HTMLElement>('[data-grid-part="row"]');
    const root = row?.closest<HTMLElement>("[data-grid-path]");
    const next =
      row && root
        ? {
            path: root.getAttribute("data-grid-path") as GridPath,
            rowId: row.getAttribute("data-row-id") as RowId,
          }
        : null;
    if (
      next?.path === focusedRow?.path &&
      next?.rowId === focusedRow?.rowId &&
      level === focusedLevel
    ) {
      return;
    }
    focusedRow = next;
    focusedLevel = level;
    for (const listener of pinListeners) listener();
  }

  // The host's frame for this scroll element: rows first, then columns.
  function scheduleFrame(): void {
    scroller?.frames.request();
  }

  // One update per animation frame. Reads first (scroll offset, viewport,
  // origin), then the model, then a store write only for levels whose
  // visible range left their rendered range.
  function onFrame(): void {
    if (!scroller || stopped()) return;
    applyPendingScroll();
    holdRevealed();
    scrollTop = currentScrollTop();
    readViewport();
    readOrigin();
    if (revealed && ++revealed.frames < 3) scheduleFrame();
    else revealed = null;
    updateAnchor();
    windowsStale = false;
    recomputeAll();
    // Levels whose retention ends render once more if they drew a retained
    // row outside their window.
    if (retentionEnding.size > 0) {
      for (const path of retentionEnding) retainOnlyPins(path);
      retentionEnding.clear();
      for (const listener of pinListeners) listener();
    }
  }

  function applyPendingScroll(): void {
    if (pendingTarget === null || !scroller) return;
    const target = pendingTarget;
    pendingTarget = null;
    scrollTo(target);
    scrollTop = currentScrollTop();
    // A correction the scroll range clamped fires no scroll event, so no
    // frame would pick the new first visible row as the anchor: the next
    // change would then keep a row the user no longer sees first in place.
    // Ask for a frame either way.
    scheduleFrame();
  }

  // The view in grid offsets, with any scroll the anchor still owes. The
  // offset is clamped to the scroll range the model gives, as the browser
  // will clamp it: a filter or a remove that shrinks the list near its end
  // leaves (or asks for) an offset past the end, and a window drawn there
  // would drop the rows the view lands on for one render (perfNoRemounts).
  function view(): { top: number; bottom: number } {
    const target = Math.max(
      0,
      Math.min(pendingTarget ?? scrollTop, maxScrollTop()),
    );
    const top = target - origin;
    return { top, bottom: top + viewportHeight };
  }

  // The first row under the sticky header keeps its place on screen when
  // rows above it change.
  function updateAnchor(): void {
    if (!binding) return;
    const g = binding.geometry;
    const { top, bottom } = view();
    // The first row wholly inside the scroller's box (a row under the sticky
    // header counts, as the rules measure it). A sort may move a row that is
    // cut by the edge; the first whole row is where the user's place is.
    const point = Math.max(0, top);
    let hit =
      g
        .itemsInRange(point, Math.max(point + 1, bottom))
        .find((item) => item.kind === "row" && item.top >= point - 0.5) ??
      null;
    if (!hit) {
      const under = g.hitAt(point);
      hit = under && under.kind === "row" ? under : null;
    }
    g.setScrollAnchor(
      hit && hit.kind === "row" ? { path: hit.path, rowId: hit.rowId } : null,
    );
  }

  // ------------------------------------------------------------------
  // Windows
  // ------------------------------------------------------------------

  function levelOrigin(path: GridPath): number | null {
    const g = geometry();
    const top = g.levelTop(path);
    if (top === null) return null;
    return top + g.levelChrome(path).beforeRows;
  }

  function neededWindow(path: GridPath): {
    visible: LevelWindow;
    total: number;
  } {
    const g = geometry();
    const rows = g.levelRows(path);
    const total = rows?.totalHeight() ?? 0;
    const levelTop = levelOrigin(path);
    const v = view();
    if (levelTop === null) {
      // Not in the model yet (a level registering in this commit): draw
      // from its start, a viewport's worth.
      return { visible: { top: 0, bottom: viewportHeight }, total };
    }
    return {
      visible: { top: v.top - levelTop, bottom: v.bottom - levelTop },
      total,
    };
  }

  function computeWindow(path: GridPath): boolean {
    if (!ensureBinding()) return false;
    const { visible, total } = neededWindow(path);
    const top = clamp(visible.top, 0, total);
    const bottom = clamp(visible.bottom, 0, total);
    const current = windows.get(path);
    // The band moves once the view comes within half the overscan of its
    // edge, not once the view leaves it: each move then mounts about half
    // the overscan's rows, a few per frame while scrolling, instead of a
    // whole overscan's worth every few frames (r2-combine, T4).
    const margin = overscan() / 2;
    if (
      current &&
      current.top <= clamp(top - margin, 0, total) &&
      current.bottom >= clamp(bottom + margin, 0, total) &&
      current.bottom <= total + 0.5 &&
      // A window much larger than needed (after a jump) is cut back.
      current.bottom - current.top <= bottom - top + 4 * overscan()
    ) {
      return false;
    }
    const next: LevelWindow = {
      top: clamp(visible.top - overscan(), 0, total),
      bottom: clamp(visible.bottom + overscan(), 0, total),
    };
    if (current && current.top === next.top && current.bottom === next.bottom)
      return false;
    windows.set(path, next);
    return true;
  }

  function recomputeAll(): void {
    const changed: GridPath[] = [];
    for (const path of bodies.keys()) {
      if (computeWindow(path)) changed.push(path);
    }
    notifyWindows(changed);
  }

  // After the model changed: a level that drew while the model lagged the
  // runtime renders again, from the model, even when its band did not move
  // (a new window object with the same band). Only model changes call this,
  // so a model that stays behind cannot loop renders.
  function refreshLagging(): void {
    const changed: GridPath[] = [];
    for (const path of lagging) {
      const w = windows.get(path);
      if (w) windows.set(path, { top: w.top, bottom: w.bottom });
      changed.push(path);
    }
    lagging.clear();
    notifyWindows(changed);
  }

  function notifyWindows(changed: readonly GridPath[]): void {
    for (const path of changed) {
      const listeners = windowListeners.get(path);
      if (listeners) for (const listener of listeners) listener();
    }
  }

  // A `useSyncExternalStore` snapshot. A level seen for the first time gets
  // its window computed and cached here: the same window the next frame
  // would compute from the same state, so a discarded render changes
  // nothing that matters.
  function windowOf(path: GridPath): LevelWindow {
    if (!ensureBinding()) return UNBOUND_WINDOW;
    let w = windows.get(path);
    if (!w) {
      computeWindow(path);
      w = windows.get(path) ?? { top: 0, bottom: viewportHeight };
    }
    return w;
  }

  function subscribeWindow(path: GridPath, listener: () => void): () => void {
    let set = windowListeners.get(path);
    if (!set) {
      set = new Set();
      windowListeners.set(path, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  // ------------------------------------------------------------------
  // Pinned rows: mounted wherever the scroll position is
  // ------------------------------------------------------------------

  // The registered paths, rebuilt when the registry's snapshot changes.
  let registeredSnapshot: readonly GridLevelRuntime[] | null = null;
  let registeredPaths: ReadonlySet<GridPath> = new Set();
  function isRegistered(path: GridPath): boolean {
    if (stopped()) return false;
    const levels = runtime.registeredLevels();
    if (levels !== registeredSnapshot) {
      registeredSnapshot = levels;
      registeredPaths = new Set(levels.map((level) => level.path));
    }
    return registeredPaths.has(path);
  }

  // A level that is gone pins nothing. Its body can still be mounted, and
  // notified, until React unmounts it; its controller throws by then.
  function pinnedRowIds(path: GridPath): Set<RowId> {
    const out = new Set<RowId>();
    if (!isRegistered(path)) return out;
    const state = controllerFor(runtime, path).getState();
    // The same cells the column windows keep (pinned-cells.ts).
    for (const cell of pinnedCells(state)) out.add(cell.rowId);
    // The row cursor is the cursor only in a row list. In a cell grid it is
    // the row a row-selection gesture last touched, which is not pinned.
    if (state.liveRowFocus && runtime.interaction.mode === "row-list") {
      out.add(state.liveRowFocus);
    }
    // Ancestors of a pinned row in a deeper level: the parent row must be
    // mounted for the child level to be. The active level, and any
    // registered level that holds an editor or a range anchor while another
    // is active.
    addAncestorRow(out, path, cursorManagerFor(runtime).currentCursorPath());
    for (const deeper of levelsWithPins) addAncestorRow(out, path, deeper);
    addAncestorRow(out, path, focusedLevel);
    if (focusedRow) {
      if (focusedRow.path === path) out.add(focusedRow.rowId);
      addAncestorRow(out, path, focusedRow.path);
    }
    return out;
  }

  function addAncestorRow(
    out: Set<RowId>,
    path: GridPath,
    descendant: GridPath | null,
  ): void {
    for (
      let edge = descendant ? trailingEdge(descendant) : null;
      edge;
      edge = trailingEdge(edge.parentPath)
    ) {
      if (edge.parentPath === path) {
        out.add(makeRowId(path, edge.parentRowKey));
        return;
      }
    }
  }

  /**
   * Kept rows of a level (pinned or retained) that fall outside its window,
   * as a stable key.
   * Moves inside the window give the same key, so they do not render the
   * body. A `useSyncExternalStore` snapshot: it reads and changes nothing.
   */
  function keptOutsideKey(path: GridPath, win: LevelWindow): string {
    if (stopped()) return "";
    const rows = ensureBinding()?.geometry.levelRows(path);
    if (!rows) return "";
    const outside: number[] = [];
    const pins = pinnedRowIds(path);
    for (const rowId of retainedRows.get(path) ?? []) pins.add(rowId);
    for (const rowId of pins) {
      const index = rows.indexOf(rowId);
      if (index === undefined) continue;
      const p = rows.placementAt(index);
      const end = p.top + p.height + p.childLevelsHeight;
      if (end > win.top && p.top < win.bottom) continue;
      outside.push(index);
    }
    outside.sort((a, b) => a - b);
    return outside.join(",");
  }

  // Levels whose controller holds an editor or a range anchor. A level is
  // watched from its first commit until its path unregisters: controllers
  // outlive their DOM, and the pin must outlive it too, but a controller
  // ends with its registration. A path that registers again gets a new
  // controller, and its first commit watches that one.
  const levelsWithPins = new Set<GridPath>();
  const watchedLevels = new Map<GridPath, () => void>();
  let offRegistry: (() => void) | null = null;

  // The runtime announces each unregistration before the path can register
  // again. Geometry hears it first (it subscribed when the binding was made,
  // and a watch needs a binding), so the pin listeners notified here read
  // a model that no longer has the level.
  function endUnregisteredWatches(): void {
    let pinsChanged = false;
    for (const [path, off] of watchedLevels) {
      if (isRegistered(path)) continue;
      off();
      watchedLevels.delete(path);
      if (levelsWithPins.delete(path)) pinsChanged = true;
    }
    if (pinsChanged) for (const listener of pinListeners) listener();
  }

  function watchLevelPins(path: GridPath): void {
    if (watchedLevels.has(path) || !isRegistered(path)) return;
    offRegistry ??= runtime.subscribeLevels(endUnregisteredWatches);
    // Its subscriptions end when the level unregisters.
    const controller = controllerFor(runtime, path);
    const check = () => {
      const s = controller.getState();
      const has = !!(s.editing || s.cellSelection);
      if (has === levelsWithPins.has(path)) return;
      if (has) levelsWithPins.add(path);
      else levelsWithPins.delete(path);
      for (const listener of pinListeners) listener();
    };
    const offState = controller.subscribe(check);
    const offEffects = controller.effects.subscribe((queued, before) =>
      revealQueued(path, queued, before),
    );
    watchedLevels.set(path, () => {
      offState();
      offEffects();
    });
    check();
  }

  // A cursor move queues its scroll as an effect (EffectRunner runs it
  // after the commit). The move's render would plan the windows at the old
  // offset: after a change the windows did not follow (a child level opened
  // and measured above), rows at the band's edge drop out in that commit,
  // and the reveal's scroll, later in the same task, mounts them again as
  // new elements (f3b-scroll-tests, item 4; perfNoRemounts). So the row is
  // revealed from the model as soon as the effect is queued, before React
  // renders the move: the render plans the windows the reveal leaves.
  // EffectRunner's own reveal then finds the row in view and settles what
  // the commit's measurements moved.
  function revealQueued(
    path: GridPath,
    queued: readonly GridEffect[],
    before: readonly GridEffect[],
  ): void {
    if (stopped() || queued.length === 0) return;
    // The queue only appends until EffectRunner flushes it.
    const from =
      before.length > 0 && queued.length > before.length ? before.length : 0;
    for (let i = queued.length - 1; i >= from; i--) {
      const e = queued[i];
      if (e.type === "scrollFocusIntoView") {
        revealRow(path, e.coord.rowId);
        return;
      }
      if (e.type === "scrollRowIntoView") {
        revealRow(path, e.rowId);
        return;
      }
    }
  }

  /**
   * Calls `listener` when the kept rows of a level may have changed: the
   * cursor, the level's controller, the model, the row holding DOM focus,
   * or the end of a retention.
   * The subscription for `keptOutsideKey`.
   */
  //
  // A host may dispose the runtime in a layout cleanup, before React's
  // passive cleanups unsubscribe these observers, and a source answer that
  // lands afterwards can still move a cursor: the callbacks check `stopped()`
  // (in `endRetentionOfUnpinned` and `keptOutsideKey`) before they read.
  function subscribeKeptRows(path: GridPath, listener: () => void): () => void {
    const onChange = () => {
      endRetentionOfUnpinned(path);
      listener();
    };
    const offCursor = cursorManagerFor(runtime).subscribe(onChange);
    const offController = controllerFor(runtime, path).subscribe(onChange);
    pinListeners.add(onChange);
    return () => {
      offCursor();
      offController();
      pinListeners.delete(onChange);
    };
  }

  // A row retained that is no longer pinned: the level's retention ends at
  // the next frame (on a pin change, and at each commit before it retains
  // its new pins).
  function endRetentionOfUnpinned(path: GridPath): void {
    if (stopped() || retentionEnding.has(path)) return;
    const retained = retainedRows.get(path);
    if (!retained || retained.size === 0) return;
    const pins = pinnedRowIds(path);
    for (const rowId of retained) {
      if (pins.has(rowId)) continue;
      endRetentionAtNextFrame(path);
      return;
    }
  }

  // ------------------------------------------------------------------
  // The body plan
  // ------------------------------------------------------------------

  /**
   * The pieces of a level body: spacers and row indexes, in display order.
   * `ids` is the runtime's displayed order; when the model has not caught up
   * with it, a band is drawn by the row-height estimate.
   *
   * Called in render, so it changes nothing the virtualizer reads: what the
   * plan drew is recorded when it commits (`commitPlan`). A render React
   * throws away leaves no trace.
   */
  function plan(
    path: GridPath,
    ids: RowIdsInOrder,
    win: LevelWindow,
    keptKey: string,
  ): BodyPiece[] {
    const fromModel = planFromModel(path, ids, win, keptKey);
    const pieces =
      fromModel ??
      planWhileModelLags(path, ids) ??
      planByEstimate(ids.count, win);
    const drawn = new Set<RowId>();
    for (const piece of pieces) {
      if (piece.kind !== "row") continue;
      const id = ids.at(piece.index);
      if (id !== undefined) drawn.add(id);
    }
    // Keyed by the new pieces array: nothing can look it up unless the
    // render that made it commits.
    planFacts.set(pieces, { drawn, lagging: fromModel === null, modelVersion });
    return pieces;
  }

  /**
   * Records a plan once its render committed: the rows it drew (for the
   * next plan drawn while the model lags) and whether it was drawn while
   * the model lagged the runtime (such a level renders again once the model
   * changes, `refreshLagging`).
   */
  function commitPlan(path: GridPath, pieces: readonly BodyPiece[]): void {
    const facts = planFacts.get(pieces);
    if (!facts) return;
    lastDrawn.set(path, facts.drawn);
    if (!facts.lagging) {
      lagging.delete(path);
      return;
    }
    lagging.add(path);
    // The model changed between the render and this commit (a render that
    // yielded): its change found no lagging level to refresh, so refresh now.
    if (facts.modelVersion !== modelVersion) refreshLagging();
  }

  type PlanFacts = {
    readonly drawn: ReadonlySet<RowId>;
    readonly lagging: boolean;
    readonly modelVersion: number;
  };
  const planFacts = new WeakMap<readonly BodyPiece[], PlanFacts>();
  // The rows each level drew at its last commit, by id.
  const lastDrawn = new Map<GridPath, ReadonlySet<RowId>>();
  // Levels whose last committed plan was drawn while the model lagged the
  // runtime.
  const lagging = new Set<GridPath>();

  // For the render in which the model has not caught up with the runtime (a
  // sort, an insert, a REST page landing; the model catches up within the
  // update): the rows drawn last that are still displayed, and the pinned
  // rows, in the runtime's order, with spacers by the row-height estimate.
  // An estimate band would unmount rows on screen and pinned rows for one
  // render and mount them again (perfNoRemounts). Null when the level drew
  // nothing yet.
  function planWhileModelLags(
    path: GridPath,
    ids: RowIdsInOrder,
  ): BodyPiece[] | null {
    const before = lastDrawn.get(path);
    if (!before || before.size === 0) return null;
    const keep = new Set<RowId>(before);
    for (const id of pinnedRowIds(path)) keep.add(id);
    for (const id of retainedRows.get(path) ?? []) keep.add(id);
    const indexes = keptIndexes(ids, keep);
    if (indexes.length === 0) return null;
    const h = rowHeightEstimate();
    const pieces: BodyPiece[] = [];
    let pos = 0;
    for (const i of indexes) {
      pieces.push({ kind: "spacer", key: `before:${ids.at(i)}`, height: (i - pos) * h });
      pieces.push({ kind: "row", index: i });
      pos = i + 1;
    }
    pieces.push({ kind: "spacer", key: "end", height: (ids.count - pos) * h });
    return pieces;
  }

  // Null when the model has not caught up with the runtime: another row
  // count, or another row at an index the plan would draw.
  function planFromModel(
    path: GridPath,
    ids: RowIdsInOrder,
    win: LevelWindow,
    keptKey: string,
  ): BodyPiece[] | null {
    const rowCount = ids.count;
    const rows = ensureBinding()?.geometry.levelRows(path);
    if (!rows || rows.rowCount() !== rowCount) return null;
    const pieces: BodyPiece[] = [];
    if (rowCount === 0) return pieces;
    const modelRows = rows.rows();
    const total = rows.totalHeight();
    let start = rowCount;
    let end = -1;
    if (win.bottom > win.top && win.top < total) {
      start = rows.slotAt(win.top)?.index ?? 0;
      end =
        rows.slotAt(Math.min(win.bottom, total) - 0.001)?.index ?? rowCount - 1;
    }
    const pinned = keptKey
      ? keptKey
          .split(",")
          .map(Number)
          .filter((i) => i < start || i > end)
      : [];
    for (const i of pinned) if (modelRows[i]?.id !== ids.at(i)) return null;
    for (let i = start; i <= end; i++) {
      if (modelRows[i]?.id !== ids.at(i)) return null;
    }
    let pos = 0;
    const emitRow = (index: number) => {
      const p = rows.placementAt(index);
      pieces.push({
        kind: "spacer",
        key: `before:${p.rowId}`,
        height: p.top - pos,
      });
      pieces.push({ kind: "row", index });
      pos = p.top + p.height + p.childLevelsHeight;
    };
    let k = 0;
    while (k < pinned.length && pinned[k] < start) emitRow(pinned[k++]);
    if (end >= start) {
      const first = rows.placementAt(start);
      pieces.push({ kind: "spacer", key: "window", height: first.top - pos });
      for (let i = start; i <= end; i++) pieces.push({ kind: "row", index: i });
      const last = rows.placementAt(end);
      pos = last.top + last.height + last.childLevelsHeight;
    }
    while (k < pinned.length) emitRow(pinned[k++]);
    pieces.push({ kind: "spacer", key: "end", height: total - pos });
    return pieces;
  }

  // A bounded band by the row-height estimate, for the render in which the
  // model has not caught up with the runtime (it does within the update).
  function planByEstimate(rowCount: number, win: LevelWindow): BodyPiece[] {
    const h = rowHeightEstimate();
    const first = clamp(Math.floor(win.top / h), 0, rowCount);
    const last = clamp(Math.ceil(win.bottom / h), first, rowCount);
    const pieces: BodyPiece[] = [
      { kind: "spacer", key: "window", height: first * h },
    ];
    for (let i = first; i < last; i++) pieces.push({ kind: "row", index: i });
    pieces.push({ kind: "spacer", key: "end", height: (rowCount - last) * h });
    return pieces;
  }

  // ------------------------------------------------------------------
  // Measurement: after each commit of a body, and on resize
  // ------------------------------------------------------------------

  function setRowHeight(path: GridPath, rowId: RowId, el: Element): void {
    const height = el.getBoundingClientRect().height;
    if (height <= 0) return;
    const g = geometry();
    const placement = g.rowPlacement(path, rowId);
    if (!placement) return;
    if (placement.measured && Math.abs(placement.height - height) < 0.01)
      return;
    g.setRowHeight(path, rowId, height);
  }

  // A level's box: the root `Grid` element, or the child-level wrapper the
  // parent body draws (status band, `Grid`, empty state). Its rows are the
  // body the level registered in `afterCommit`; the rest of the box is
  // chrome. A level with no mounted `Grid` registered no body, so its whole
  // box is chrome. A body that is not in this box (detached) is no body.
  function measureLevelBox(path: GridPath, box: HTMLElement): void {
    if (!binding) return;
    const registered = bodies.get(path);
    const body = registered && box.contains(registered) ? registered : null;
    const boxRect = box.getBoundingClientRect();
    let chrome: LevelChrome;
    if (body) {
      const bodyRect = body.getBoundingClientRect();
      chrome = {
        beforeRows: bodyRect.top - boxRect.top,
        afterRows: boxRect.bottom - bodyRect.bottom,
      };
    } else {
      chrome = { beforeRows: boxRect.height, afterRows: 0 };
    }
    const current = binding.geometry.levelChrome(path);
    if (
      Math.abs(current.beforeRows - chrome.beforeRows) < 0.01 &&
      Math.abs(current.afterRows - chrome.afterRows) < 0.01
    ) {
      return;
    }
    binding.measureLevelChrome(path, chrome);
  }

  function observe(el: Element, info: ElementInfo): void {
    elementInfo.set(el, info);
    resizeObserver?.observe(el);
  }

  function unobserve(el: Element): void {
    elementInfo.delete(el);
    resizeObserver?.unobserve(el);
  }

  // Runs in a layout effect after every commit of a level body: the DOM is
  // final for this commit, and the browser lays it out once for all reads.
  // Measures new rows and the level's chrome, then writes the ARIA row
  // attributes (aria-rows.ts), then applies the scroll the anchor owes.
  function afterCommit(path: GridPath, body: HTMLElement): void {
    const gridRoot = body.parentElement;
    if (!gridRoot) return;
    disposed = false;
    if (!ensureBinding(gridRoot)) return;
    if (path === rootPath) attach(gridRoot);
    bodies.set(path, body);
    watchLevelPins(path);
    // A child level measures its own box too: its chrome changes (a loading
    // band giving way to the grid) without the parent body committing.
    const wrapper = gridRoot.parentElement;
    const ownBox =
      path === rootPath
        ? null
        : wrapper?.getAttribute("data-grid-level-path") === path
          ? wrapper
          : null;
    const g = geometry();
    const seen = observedRows.get(path) ?? new Map<Element, RowId>();
    observedRows.set(path, seen);
    const present = new Set<Element>();
    const rows = g.levelRows(path);
    const header = childByAttr(gridRoot, "data-grid-part", "header");
    const headerRows = header
      ? Array.from(header.children).filter((c) => c.getAttribute("role") === "row")
      : [];
    measuringCommit = true;
    try {
      g.batch(() => {
        for (const child of Array.from(body.children)) {
          const part = child.getAttribute("data-grid-part");
          if (part === "row") {
            const rowId = child.getAttribute("data-row-id") as RowId | null;
            if (!rowId) continue;
            present.add(child);
            if (seen.get(child) !== rowId) {
              seen.set(child, rowId);
              observe(child, { kind: "row", path, rowId });
              setRowHeight(path, rowId, child);
            }
          } else if (part === "child-level") {
            const childPath = child.getAttribute("data-grid-level-path") as
              | GridPath
              | null;
            if (!childPath) continue;
            present.add(child);
            if (!elementInfo.has(child)) observe(child, { kind: "box", path: childPath });
            measureLevelBox(childPath, child as HTMLElement);
          }
        }
        for (const el of seen.keys()) {
          if (!present.has(el)) {
            seen.delete(el);
            unobserve(el);
          }
        }
        if (ownBox) {
          if (!elementInfo.has(ownBox)) observe(ownBox, { kind: "box", path });
          measureLevelBox(path, ownBox);
        }
        if (path === rootPath) {
          if (!elementInfo.has(gridRoot)) observe(gridRoot, { kind: "box", path });
          measureLevelBox(path, gridRoot);
        }
      });
    } finally {
      measuringCommit = false;
    }
    writeLevelAriaRows({ gridRoot, headerRows, body, rows });
    if (path === rootPath) {
      readViewport();
      readOrigin();
    }
    applyPendingScroll();
    holdRevealed();
    scrollTop = currentScrollTop();
    // Retention ends only once the commit has read the offset: the
    // measurements above laid the commit out, so an offset that moved in
    // that layout (the browser's scroll anchoring) was just read, and the
    // render this commit asks for plans its windows there. From now on the
    // level retains the pins of this commit; a row it retained and no
    // longer pins leaves with the next frame's render.
    endRetentionOfUnpinned(path);
    retainOnlyPins(path);
    recomputeAll();
  }

  function bodyUnmounted(path: GridPath, body: HTMLElement): void {
    if (bodies.get(path) !== body) return;
    bodies.delete(path);
    windows.delete(path);
    retainedRows.delete(path);
    retentionEnding.delete(path);
    lastDrawn.delete(path);
    const seen = observedRows.get(path);
    if (seen) for (const el of seen.keys()) unobserve(el);
    observedRows.delete(path);
    if (path === rootPath) detach?.();
  }

  // ------------------------------------------------------------------
  // Keyboard: scroll from the model
  // ------------------------------------------------------------------

  /**
   * Scrolls the scroll element so a row is in view, from the model's
   * offsets, and updates the windows for the new position at once. Returns
   * false when the model does not show the row.
   */
  function revealRow(path: GridPath, rowId: RowId): boolean {
    if (!scroller || !binding) return false;
    if (!ensureRowVisible(path, rowId)) return false;
    // The target stays in view for the next few frames: rows drawn around it
    // for the first time are measured then, and the model's offsets move.
    // The revealed row is the anchor meanwhile, not the first row on screen.
    revealed = { path, rowId, scroll: currentScrollTop(), frames: 0 };
    updateAnchor();
    recomputeAll();
    scheduleFrame();
    return true;
  }

  function ensureRowVisible(path: GridPath, rowId: RowId): boolean {
    if (!scroller || !binding) return false;
    const g = binding.geometry;
    const top = g.rowTop({ path, rowId });
    const placement = g.rowPlacement(path, rowId);
    if (top === null || !placement) return false;
    applyPendingScroll();
    readViewport();
    readOrigin();
    const current = currentScrollTop();
    const rowTop = origin + top;
    const rowBottom = rowTop + placement.height;
    let target = current;
    if (rowTop < current + stickyTop) target = rowTop - stickyTop;
    else if (rowBottom > current + viewportHeight)
      target = Math.min(rowBottom - viewportHeight, rowTop - stickyTop);
    if (target !== current) scrollTo(target);
    scrollTop = currentScrollTop();
    return true;
  }

  // After measurements moved the model, keep a just-revealed row in view.
  function holdRevealed(): void {
    if (!revealed) return;
    if (Math.abs(currentScrollTop() - revealed.scroll) > 0.5) {
      // Someone else scrolled since: the user owns the view again.
      revealed = null;
      return;
    }
    ensureRowVisible(revealed.path, revealed.rowId);
    revealed.scroll = currentScrollTop();
  }

  /**
   * The root level's sticky header height. A row revealed from the model
   * is kept clear of it, at once when it changes.
   */
  function setStickyHeaderHeight(height: number): void {
    if (height === stickyTop) return;
    stickyTop = height;
    if (!disposed) holdRevealed();
  }

  /** Rows one PageUp or PageDown moves from `rowId`: one viewport. */
  function pageSize(path: GridPath, rowId: RowId | null, forward: boolean): number | undefined {
    if (!binding || !scroller || rowId === null) return undefined;
    const rows = binding.geometry.levelRows(path);
    const index = rows?.indexOf(rowId);
    if (!rows || index === undefined) return undefined;
    const p = rows.placementAt(index);
    const page = Math.max(1, viewportHeight - stickyTop);
    const offset = clamp(
      forward ? p.top + page : p.top - page,
      0,
      Math.max(0, rows.totalHeight() - 0.001),
    );
    const hit = rows.slotAt(offset);
    if (!hit) return undefined;
    return Math.max(1, Math.abs(hit.index - index));
  }

  return {
    /**
     * Releases the model, the scroll element and the observers. Not final:
     * the next body commit binds again (effects that are cleaned up and run
     * again, under StrictMode, Fast Refresh or <Activity>).
     */
    dispose() {
      disposed = true;
      offRegistry?.();
      offRegistry = null;
      for (const off of watchedLevels.values()) off();
      watchedLevels.clear();
      levelsWithPins.clear();
      detach?.();
      resizeObserver?.disconnect();
      observedRows.clear();
      elementInfo = new WeakMap();
      offBinding?.();
      offBinding = null;
      binding = null;
      windows.clear();
      lagging.clear();
      lastDrawn.clear();
      retainedRows.clear();
      retentionEnding.clear();
      pendingTarget = null;
      asked = null;
      revealed = null;
    },
    geometry,
    windowOf,
    subscribeWindow,
    keptOutsideKey,
    subscribeKeptRows,
    plan,
    commitPlan,
    afterCommit,
    bodyUnmounted,
    revealRow,
    pageSize,
    setStickyHeaderHeight,
    /** The rows' scroll element, once the root level's body attached. */
    scrollTarget: (): ScrollTarget | null => scroller?.target ?? null,
    /** Test and debug reads. */
    debugState: () => ({
      scrollTop,
      viewportHeight,
      origin,
      stickyTop,
      windows: new Map(windows),
    }),
  };
}

/**
 * The display indexes of the `keep` rows that `ids` shows, ascending. Looked
 * up by id (`ids.indexOf`), so a lagging render costs the kept rows, not
 * the level's whole row count (100k rows: 100k steps in render). Each
 * looked-up index is checked against `at`; if one disagrees, or there is no
 * `indexOf`, the displayed ids are scanned instead. Same result either way.
 */
export function keptIndexes(ids: RowIdsInOrder, keep: ReadonlySet<RowId>): number[] {
  if (ids.indexOf) {
    const out: number[] = [];
    let agrees = true;
    for (const id of keep) {
      const i = ids.indexOf(id);
      if (i === undefined) continue;
      if (i < 0 || i >= ids.count || ids.at(i) !== id) {
        agrees = false;
        break;
      }
      out.push(i);
    }
    if (agrees) return out.sort((a, b) => a - b);
  }
  const out: number[] = [];
  for (let i = 0; i < ids.count; i++) {
    const id = ids.at(i);
    if (id !== undefined && keep.has(id)) out.push(i);
  }
  return out;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function childByAttr(
  parent: Element,
  name: string,
  value: string,
): HTMLElement | null {
  for (const child of Array.from(parent.children)) {
    if (child.getAttribute(name) === value) return child as HTMLElement;
  }
  return null;
}
