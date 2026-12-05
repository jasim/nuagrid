import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { ColumnSchema, RowHeaderColumn } from "../types/schema";
import type { GridPresentation } from "../types/presentation";
import { decomposePath, type GridPath } from "../types/identity";
import type { GridController } from "../interaction/controller";
import { GridHeader } from "./GridHeader";
import { CellEditorOverlay } from "./cells/CellEditorOverlay";
import { EffectRunner } from "./EffectRunner";
import { useGridRuntime } from "./GridRuntimeProvider";
import {
  eventBelongsToGridRoot,
  gridRootIdentityAttrs,
} from "./internal/dom-targets";
import styles from "./grid.module.css";
import { cn } from "./internal/class-names";
import { cursorManagerFor } from "../runtime/runtime-controls";
import {
  keepFocusInGridOnUnmount,
  registerLevelRoot,
} from "./internal/level-roots";
import { useGridClipboard } from "./internal/use-grid-clipboard";
import { watchStickyHeader, type StickyHeaderWatch } from "./internal/sticky-header";
import { useLevelColumnLayout } from "./column-layout";
import { useRowVirtualizer } from "./virtualization/context";
import { probeStyles } from "./column-layout/measure";
import { headerWidthOf } from "./column-layout/level-columns";
import type { Px } from "../geometry";

export type GridChromeContext = {
  path: GridPath;
  levelName: string;
  presentation: GridPresentation;
  schema: readonly ColumnSchema[];
  rowHeaderColumn: RowHeaderColumn;
  /**
   * Width a header label needs, padding and header controls included, in
   * the level's own header font. Given to `levelContainerStyle` and
   * `renderHeader` when the level is not virtualized, once its root has
   * been measured (the first commit renders without it, before paint). A
   * chrome floors its `fill` tracks with it, so no column is ever 0 px
   * wide; a virtualized level gets the same floor from the geometry model.
   */
  headerWidth?: (text: string) => Px;
};

export type { GridPresentation } from "../types/presentation";

// Paint-only chrome wrapper. Body composition belongs to GridLevel — Grid
// renders whatever `children` it is handed inside its container so the
// caller can interleave child levels under the rows that own them.
//
// Five things and nothing else:
//   1. Attach a native keydown listener bound to controller.handleKey,
//      guarded so only the innermost grid containing the event target
//      acts. Bubbling still wakes ancestor grids; the guard ensures only
//      the right one consumes the key.
//   1a. Attach copy and paste listeners (useGridClipboard) for keyboard
//      copy and paste in a cell grid.
//   2. Render <GridHeader>.
//   3. Render `children` (rows + interleaved child level mounts).
//   4. Render <CellEditorOverlay> for this path (singleton overlay).
//   5. Register its container as the level's root, and hand on focus inside
//      it when it unmounts (internal/level-roots).
//
// Grid also decorates its container with `data-grid-path` and
// `data-active` (whether the cursor is on this path). The
// active/ghost distinction is level-scoped state that preset or app CSS can
// style through the root attribute, not via per-cell subscriptions.
//
// Grid also mounts EffectRunner (drains the controller's effects channel)
// and the overlay portal slot (`data-grid-overlay`) that editors portal
// dropdowns/calendars into. Cursor movement queues focus effects through
// the cursor manager, so EffectRunner drains the target path's queue on the
// next paint — including when this Grid is mounting for the first time,
// since controllers outlive DOM presence and the queue persists across
// mounts.
//
// The single useEffect here is for DOM wiring only — it doesn't subscribe
// to data. The keydown listener is native (not React's synthetic) so it
// fires before React's event delegation and can preventDefault reliably.
export function Grid({
  path,
  schema,
  rowHeaderColumn,
  controller,
  renderHeader,
  levelContainerClassName,
  levelContainerStyle,
  presentation,
  refreshing = false,
  children,
}: {
  path: GridPath;
  schema: readonly ColumnSchema[];
  rowHeaderColumn: RowHeaderColumn;
  controller: GridController;
  presentation: GridPresentation;
  /**
   * The level's source is reloading rows it already shows. The root carries
   * `aria-busy="true"` and `data-grid-status="refreshing"`; the stale rows
   * stay rendered.
   */
  refreshing?: boolean;
  renderHeader?: (ctx: GridChromeContext) => ReactNode;
  levelContainerClassName?: (ctx: GridChromeContext) => string | undefined;
  levelContainerStyle?: (ctx: GridChromeContext) => CSSProperties | undefined;
  children?: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const runtime = useGridRuntime();
  const virtualizer = useRowVirtualizer();
  const cursor = cursorManagerFor(runtime);
  const isActiveNow = () => cursor.currentCursorPath() === path;
  const isActive = useSyncExternalStore(
    cursor.subscribe,
    isActiveNow,
    isActiveNow,
  );
  // Without virtualization the chrome's CSS track list floors `fill`
  // columns at their header width, measured in the root's header font
  // (the same measure the geometry model uses when virtualized).
  const measureHeaders = !virtualizer && presentation === "tabular";
  const [headerWidth, setHeaderWidth] = useState<
    ((text: string) => Px) | undefined
  >(undefined);
  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node || !measureHeaders) return;
    setHeaderWidth(() => headerWidthOf(probeStyles(node)));
  }, [measureHeaders]);
  const chromeContext: GridChromeContext = {
    path,
    levelName: levelNameFromPath(path),
    presentation,
    schema,
    rowHeaderColumn,
    headerWidth: measureHeaders ? headerWidth : undefined,
  };
  const header = renderHeader?.(chromeContext);
  const className = levelContainerClassName?.(chromeContext);
  const style = levelContainerStyle?.(chromeContext);
  const depth = decomposePath(path).edges.length;
  // A tree level, and a level that can group, show their rows as a tree.
  const isTreeLevel =
    runtime.schemaAt(path).tree !== undefined ||
    runtime.level(path).groups !== null;

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    // Capture the element used for this effect. The same root receives the
    // native listener and later removes it during cleanup, even if React writes
    // a new ref value before the cleanup runs.
    const root = node;
    function onKeyDown(e: KeyboardEvent) {
      // With nested grids, every ancestor grid sees the bubbling event.
      // Only the innermost grid containing the event target should act —
      // otherwise a key inside a child grid would also move the parent.
      if (!eventBelongsToGridRoot(e.target, root)) return;
      // This native listener runs before React delegates the row-header
      // control's onKeyDown handler. Yield by DOM identity rather than waiting
      // for propagation to stop: structural controls have no cell coordinate,
      // and their React handler owns Shift+Space and Escape.
      if (
        e.target instanceof Element &&
        e.target.closest('[data-grid-part="row-header-control"]')
      ) {
        return;
      }
      // handleKey returns true iff it consumed the event — that's the only
      // signal we need to decide whether to suppress browser defaults.
      // A virtualized grid pages by one viewport: the rows between the
      // cursor row and the row one viewport away, from the geometry model.
      let pageSize: number | undefined;
      if (virtualizer && (e.key === "PageDown" || e.key === "PageUp")) {
        const state = controller.getState();
        pageSize = virtualizer.pageSize(
          path,
          state.liveCellFocus?.rowId ?? state.liveRowFocus,
          e.key === "PageDown",
        );
      }
      if (controller.handleKey(e, presentation, pageSize)) {
        e.preventDefault();
      }
    }
    root.addEventListener("keydown", onKeyDown);
    return () => {
      root.removeEventListener("keydown", onKeyDown);
    };
  }, [controller, presentation, virtualizer, path]);

  const latest = useRef({ runtime, path });
  useLayoutEffect(() => {
    latest.current = { runtime, path };
    const node = containerRef.current;
    if (!node) return;
    return registerLevelRoot(runtime, path, node);
  }, [runtime, path]);

  // Frozen columns and virtualization: the level's column layout writes its
  // track list and frozen offsets to the root and computes the first window
  // here, before the first paint.
  const columnLayout = useLevelColumnLayout();
  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node || !columnLayout) return;
    return columnLayout.attach(node);
  }, [columnLayout]);

  // The root level's header part is sticky (G1) with the column preset, and
  // under virtualization with the core stylesheet alone. Its height is
  // measured here only (internal/sticky-header.ts), for `scroll-margin-top`
  // and for the row virtualizer, and only while it sticks. Checked after every commit, so a header element the
  // chrome replaces is watched too; a ResizeObserver reports size changes.
  const stickyHeader = useRef<StickyHeaderWatch | null>(null);
  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node || depth !== 0) return;
    const header = node.querySelector<HTMLElement>(
      ':scope > [data-grid-part="header"]',
    );
    // The header sticks only in the rows' scroll element (the body's own
    // layout effects attached the virtualizer to it before this one runs).
    const rowScroller = virtualizer?.scrollTarget() ?? null;
    const watch = stickyHeader.current;
    if (
      watch &&
      watch.header === header &&
      watch.reader === virtualizer &&
      watch.rowScroller === rowScroller
    ) {
      return;
    }
    watch?.stop();
    stickyHeader.current = watchStickyHeader(node, header, virtualizer, rowScroller);
  });
  useLayoutEffect(
    () => () => {
      stickyHeader.current?.stop();
      stickyHeader.current = null;
    },
    [],
  );

  // Unmount only, so a re-render never moves focus. Layout cleanups of a
  // removed subtree run while its DOM is still attached and focused, outer
  // levels first, so the outermost leaving root sees the focus and moves it.
  useLayoutEffect(() => {
    const node = containerRef.current;
    return () => {
      if (!node) return;
      const { runtime, path } = latest.current;
      // A host can dispose the runtime before this cleanup runs, and its
      // reads throw then. A disposed grid has no cursor to keep focus on.
      keepFocusInGridOnUnmount(
        runtime,
        path,
        node,
        runtime.isDisposed()
          ? null
          : cursorManagerFor(runtime).currentCursorPath(),
      );
    };
  }, []);

  useGridClipboard(containerRef, runtime, path, presentation);

  return (
    <div
      ref={containerRef}
      className={cn(styles.root, className)}
      tabIndex={0}
      role={isTreeLevel ? "treegrid" : "grid"}
      {...gridRootIdentityAttrs(path)}
      data-grid-presentation={presentation}
      data-grid-interaction={runtime.interaction.mode}
      data-grid-depth={depth}
      data-row-header-kind={rowHeaderKind(rowHeaderColumn)}
      data-active={String(isActive)}
      data-grid-virtualized={virtualizer ? "rows" : undefined}
      aria-colcount={
        columnLayout?.windowed ? columnLayout.getSnapshot().colCount : undefined
      }
      aria-busy={refreshing || undefined}
      data-grid-status={refreshing ? "refreshing" : undefined}
      style={{ position: "relative", outline: "none", ...style }}
    >
      {header ??
        (presentation === "tabular" ? (
          <GridHeader schema={schema} rowHeaderColumn={rowHeaderColumn} />
        ) : null)}
      {children}
      <CellEditorOverlay
        containerRef={containerRef}
        path={path}
        schema={schema}
        presentation={presentation}
      />
      <EffectRunner
        controller={controller}
        containerRef={containerRef}
        path={path}
      />
      <div
        data-grid-overlay
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      />
    </div>
  );
}

function rowHeaderKind(
  rowHeaderColumn: RowHeaderColumn,
): "column" | "empty-selectable-cell" | undefined {
  if (typeof rowHeaderColumn === "object") return "column";
  return rowHeaderColumn === "empty-selectable-cell"
    ? rowHeaderColumn
    : undefined;
}

export function levelNameFromPath(path: GridPath): string {
  const decomp = decomposePath(path);
  return decomp.edges.length === 0
    ? decomp.rootLevelName
    : decomp.edges[decomp.edges.length - 1].levelName;
}
