import { useEffect } from "react";
import { useStore } from "zustand";
import type { GridController } from "../interaction/controller";
import type { GridEffect } from "../types/effects";
import type { GridPath } from "../types/identity";
import { useRowVirtualizer } from "./virtualization/context";
import type { RowVirtualizer } from "./virtualization/row-virtualizer";
import {
  findGridCellElement,
  findGridRowElement,
} from "./internal/dom-targets";
import { useLevelColumnLayout, type LevelColumnLayout } from "./column-layout";

// The single `useEffect` over data in the entire grid (per path).
//
// Subscribes to `controller.effects` (the sibling effect channel) and
// drains it after layout. This is the seam that lets reducers stay pure
// while still producing DOM side effects — focus, scroll, host
// notifications. See `types/effects.ts` for why the queue exists.
//
// The store's array reference only changes when new effects are queued or
// when flushEffects clears them, so this hook is naturally idle across
// no-op transitions (e.g., a selection move that doesn't produce effects
// won't fire this hook).
export function EffectRunner({
  controller,
  containerRef,
  path,
}: {
  controller: GridController;
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** The level's path; with a virtualized grid, scrolls use the model. */
  path?: GridPath;
}) {
  const pending = useStore(controller.effects, (s) => s);
  const columnLayout = useLevelColumnLayout();
  const virtualizer = useRowVirtualizer();

  useEffect(() => {
    if (pending.length === 0) return;
    const scope =
      virtualizer && path !== undefined ? { virtualizer, path } : null;
    for (const e of pending) runEffect(e, containerRef.current, scope, columnLayout);
    controller.flushEffects();
  }, [pending, controller, containerRef, virtualizer, path, columnLayout]);

  return null;
}

function runEffect(
  e: GridEffect,
  container: HTMLDivElement | null,
  virtual: { virtualizer: RowVirtualizer; path: GridPath } | null,
  columnLayout: LevelColumnLayout | null,
) {
  switch (e.type) {
    case "focusContainer": {
      container?.focus({ preventScroll: true });
      return;
    }
    case "focusCellEditor": {
      // The editor's own mount effect handles focus & cursor placement;
      // this effect is a no-op marker.
      return;
    }
    case "scrollFocusIntoView": {
      if (!container) return;
      // A virtualized level scrolls from the model, in one task: the row
      // first (vertical offset from the row model; the windows move to it at
      // once, and the cursor row is pinned), then the cell (horizontal offset
      // from the column model; the cursor column is pinned), so a cell whose
      // row and column are not mounted yet is reached too. When the row
      // model placed the row, the column layout settles the horizontal axis
      // only; otherwise the DOM cell settles the vertical one too.
      const rowRevealed =
        virtual?.virtualizer.revealRow(virtual.path, e.coord.rowId) ?? false;
      const axes = rowRevealed ? "horizontal" : "both";
      if (columnLayout?.revealCell(e.coord, axes)) return;
      if (rowRevealed) {
        const cell = findGridCellElement(container, e.coord);
        if (cell) revealInline(cell);
        return;
      }
      // Scroll effects carry path-local coordinates. The grid root supplies the
      // path scope, and the DOM helper resolves the current cell node only if it
      // is mounted for this paint.
      const cell = findGridCellElement(container, e.coord);
      cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    case "scrollRowIntoView": {
      if (!container) return;
      // Boundary navigation can queue a row scroll before the target grid is
      // visible. A missing row is a valid one-shot no-op; the controller keeps
      // logical focus independently of DOM presence.
      if (virtual?.virtualizer.revealRow(virtual.path, e.rowId)) return;
      const row = findGridRowElement(container, e.rowId);
      row?.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
  }
}

// Scrolls the nearest horizontally scrolling ancestor so `cell` is in view,
// without touching the vertical offset.
function revealInline(cell: HTMLElement) {
  for (let el = cell.parentElement; el; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth) continue;
    const overflowX = getComputedStyle(el).overflowX;
    if (overflowX !== "auto" && overflowX !== "scroll") continue;
    const cellRect = cell.getBoundingClientRect();
    const boxRect = el.getBoundingClientRect();
    const left = boxRect.left + el.clientLeft;
    const right = left + el.clientWidth;
    if (cellRect.left < left) el.scrollLeft -= left - cellRect.left;
    else if (cellRect.right > right)
      el.scrollLeft += Math.min(cellRect.right - right, cellRect.left - left);
    return;
  }
  const vw = cell.ownerDocument.documentElement.clientWidth;
  const rect = cell.getBoundingClientRect();
  if (rect.left < 0) window.scrollBy(rect.left, 0);
  else if (rect.right > vw) window.scrollBy(Math.min(rect.right - vw, rect.left), 0);
}
