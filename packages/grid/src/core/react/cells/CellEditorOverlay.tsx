import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useStore } from "zustand";
import type { ColumnSchema } from "../../types/schema";
import type { GridPresentation } from "../../types/presentation";
import type { ControllerState } from "../../types/controller-state";
import type { GridPath } from "../../types/identity";
import { useGridRuntime } from "../GridRuntimeProvider";
import { findGridCellElement } from "../internal/dom-targets";
import { controllerFor } from "../../runtime/runtime-controls";
import { useColumnLayout } from "../column-layout/context";

// Singleton per path. When `editing` is non-null, find the focused cell DOM
// node, position absolutely on top, and render the column's editor. When null,
// render nothing.
//
// Why an overlay, not a branch inside the cell? Starting an edit doesn't
// re-render the focused cell. The cell's `status` flips from "focus" to
// "editing" for class purposes (one selector flip → one re-render for CSS),
// and the overlay mounts in parallel on top. The visual cell underneath
// continues to display its normal value; the overlay floats on top with
// the editor. This avoids the cost of unmounting/remounting a cell's
// render tree just to swap in an editor.
//
// The only `useState` in the grid: `position` measures DOM geometry so the
// overlay tracks its anchor cell. This is local to the overlay, not grid
// state — it doesn't violate the no-`useState`-over-data rule.
export function CellEditorOverlay({
  containerRef,
  path,
  schema,
  presentation,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  path: GridPath;
  schema: readonly ColumnSchema[];
  presentation: GridPresentation;
}) {
  const runtime = useGridRuntime();
  const level = runtime.level(path);
  const controller = controllerFor(runtime, path);
  // Select the parts that identify the edit, not `editing` itself: the
  // pending value inside it changes on every keystroke.
  const coord = useStore(
    controller,
    (s: ControllerState) => s.editing?.coord ?? null,
  );
  const editId = useStore(
    controller,
    (s: ControllerState) => s.editing?.id ?? null,
  );
  const editStart = useStore(
    controller,
    (s: ControllerState) => s.editing?.editStart ?? null,
  );
  // On a level with frozen columns, an editor over a scrolling cell passes
  // under the frozen cells as its cell does; one over a frozen cell stays on
  // top of everything in the body.
  const columnLayout = useColumnLayout();
  const frozenLevel =
    columnLayout !== null &&
    (columnLayout.gutter !== null ||
      [...columnLayout.placement.values()].some((p) => p.frozenIndex !== null));
  const editingFrozen =
    coord !== null &&
    (columnLayout?.placement.get(coord.colId)?.frozenIndex ?? null) !== null;
  // A sort, filter or insert moves the editing row inside the container
  // without resizing the container or the cell, so no observer below fires.
  // The row order is an input of the position, so the overlay places itself
  // again when it changes.
  const rowOrder = useSyncExternalStore(
    level.subscribeDisplayedRowSequence,
    level.displayedRowSequence,
    level.displayedRowSequence,
  );
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  // Focus returns to the grid container when an edit closes. The overlay
  // holds the editor's DOM, so it does this as that DOM detaches, while focus
  // is still inside it; once the editor is gone the browser has already moved
  // focus to <body>. Focus that left the editor before it closed (the user
  // clicked elsewhere) stays where the user put it. Focus is returned only
  // when the overlay's last render had no edit open: a detach while an edit
  // is still open (StrictMode detaches and attaches it again on mount) leaves
  // focus in the editor, or its blur would close the edit the user just
  // opened. That render is recorded during render, not in an effect, because
  // the detach cleanup runs before the commit's layout effects. The runtime
  // is not read here, since the DOM also detaches after its level or the
  // runtime has gone.
  const renderedEditId = useRef(editId);
  renderedEditId.current = editId;
  const overlayRef = useCallback(
    (overlay: HTMLDivElement | null) => {
      if (!overlay) return;
      return () => {
        if (renderedEditId.current !== null) return;
        const active = overlay.ownerDocument.activeElement;
        if (!active || !overlay.contains(active)) return;
        containerRef.current?.focus({ preventScroll: true });
      };
    },
    [containerRef],
  );
  // Each edit gets its own editor instance (keyed by the edit's id), so it
  // mounts, takes focus and starts from its own state. Its callbacks are the
  // controller's for that edit.
  const callbacks = useMemo(
    () =>
      editId === null ? null : controller.editorCallbacks(editId, presentation),
    [controller, editId, presentation],
  );

  useEffect(() => {
    if (!coord || !containerRef.current) {
      setPosition(null);
      return;
    }
    const container = containerRef.current;
    // This effect follows one editing cell. When editing moves or closes,
    // React runs cleanup and starts a new effect, so scroll/resize callbacks use
    // the coordinate captured for this observer subscription.
    const cellCoord = coord;
    let observedCell: HTMLElement | null = null;
    let ro: ResizeObserver | null = null;

    function recompute() {
      const cell = findGridCellElement(container, cellCoord);
      if (!cell) return;
      if (ro && observedCell !== cell) {
        // The same logical cell can remount under the same row/column identity
        // after a structural change. Observe the live DOM node so editor chrome
        // tracks the current cell box.
        if (observedCell) ro.unobserve(observedCell);
        ro.observe(cell);
        observedCell = cell;
      }
      const cb = cell.getBoundingClientRect();
      const wrap = container.getBoundingClientRect();
      setPosition({
        left: cb.left - wrap.left + container.scrollLeft,
        top: cb.top - wrap.top + container.scrollTop,
        width: cb.width,
        height: cb.height,
      });
    }

    // Track scrolls inside the grid and viewport resizes so the overlay
    // tracks its anchor cell while editing.
    container.addEventListener("scroll", recompute, { passive: true });
    // A frozen cell stays put while its scroll element scrolls sideways,
    // and the overlay, placed in the level's own box, does not: follow it.
    const followsScroller =
      frozenLevel &&
      findGridCellElement(container, cellCoord)?.hasAttribute("data-frozen");
    const doc = container.ownerDocument;
    if (followsScroller) {
      doc.addEventListener("scroll", recompute, { passive: true, capture: true });
    }
    window.addEventListener("resize", recompute);
    ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(recompute)
        : null;
    // The first recompute positions the editor and starts observing the current
    // cell. Container observation catches track-size changes that move the cell
    // without changing the cell element itself.
    ro?.observe(container);
    recompute();
    return () => {
      container.removeEventListener("scroll", recompute);
      if (followsScroller) {
        doc.removeEventListener("scroll", recompute, { capture: true });
      }
      window.removeEventListener("resize", recompute);
      ro?.disconnect();
    };
  }, [coord, containerRef, frozenLevel, rowOrder]);

  if (!coord || editId === null || !editStart || !callbacks || !position)
    return null;

  const column = schema.find((c) => c.id === coord.colId);
  if (!column) return null;
  const Editor = column.edit?.editor;
  if (!Editor) return null;
  const row = level.displayedRow(coord.rowId);
  if (!row) return null;
  const value = row.columns[column.id];

  return (
    <div
      ref={overlayRef}
      data-grid-part="editor-overlay"
      style={{
        position: "absolute",
        left: position.left,
        top: position.top,
        width: position.width,
        height: position.height,
        zIndex:
          frozenLevel && !editingFrozen
            ? "calc(var(--nua-z-frozen, 5) - 1)"
            : "var(--nua-z-editor, 10)",
      }}
    >
      <Editor
        key={editId}
        editStart={editStart}
        value={value}
        row={row}
        column={column}
        path={path}
        anchor={containerRef.current as HTMLElement}
        {...callbacks}
      />
    </div>
  );
}
