// Test-only page support for the virtualization properties
// (README, "Windowed rules" and "Virtualization"): the viewport scroller, the props a
// virtualizing grid will take, and an emulation of frozen columns for as long
// as the grid has none.
//
// Nothing here changes the grid. Later lanes wire the grid's own options in
// `gridVirtualizationProps` (one line each) and switch the frozen emulation
// off with `GRID_HAS_FROZEN_COLUMNS`.

import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { Scenario } from "./params";
import type { GridVirtualization } from "@nuagrid/grid";

/** The scroller's `data-testid`. Not `fixture-*`, so no spec clicks it as a control. */
export const SCROLLER_TEST_ID = "viewport-scroller";

/**
 * True once the grid draws frozen columns itself. Until then `frozen=N`
 * is emulated by the page (`installFrozenEmulation`).
 */
export const GRID_HAS_FROZEN_COLUMNS = true;

/**
 * The `virtualization` prop for `<GridLevel>` under the scenario. The grid
 * virtualizes by default, so `virtualize=0` passes `false`.
 * Otherwise the page names its scroll box when it has one, and leaves the
 * option out when it has none, so the grid's own default (the nearest
 * ancestors that scroll, else the window) is what runs.
 */
export function gridVirtualizationProps(
  scenario: Scenario,
  scroller: RefObject<HTMLDivElement | null>,
): { virtualization?: GridVirtualization | false } {
  if (!scenario.virtualize) return { virtualization: false };
  return hasViewport(scenario)
    ? { virtualization: { scrollElement: () => scroller.current } }
    : {};
}

/** Whether the grid sits in a scroll container (`vh` and `vw` both set). */
export function hasViewport(scenario: Scenario): boolean {
  return scenario.viewportHeight > 0 && scenario.viewportWidth > 0;
}

/**
 * The host-named scroll element of D2: a fixed-size box that scrolls on both
 * axes. Without `vh` and `vw` it renders its children unwrapped, so the page
 * is the scroller as before.
 */
export function ViewportScroller({
  scenario,
  scrollerRef,
  children,
}: {
  scenario: Scenario;
  scrollerRef: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const emulate = !GRID_HAS_FROZEN_COLUMNS && scenario.frozen > 0;
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el || !emulate) return;
    return installFrozenEmulation(el, scenario.frozen);
  }, [scrollerRef, emulate, scenario.frozen]);
  if (!hasViewport(scenario)) {
    return (
      <div ref={scrollerRef} data-testid={SCROLLER_TEST_ID} data-viewport="page">
        {children}
      </div>
    );
  }
  return (
    <div
      ref={scrollerRef}
      data-testid={SCROLLER_TEST_ID}
      data-viewport="box"
      style={{
        height: scenario.viewportHeight,
        width: scenario.viewportWidth,
        overflow: "auto",
        border: "1px solid var(--nua-border, #ccc)",
      }}
    >
      {children}
    </div>
  );
}

export function useScrollerRef() {
  return useRef<HTMLDivElement | null>(null);
}

// ---------------------------------------------------------------------------
// Frozen-column emulation

declare global {
  interface Window {
    /** The frozen column ids per level path, as the emulation drew them. */
    __nuagridFixtureFrozen?: () => Record<string, string[]>;
  }
}

function attrValue(text: string): string {
  return '"' + text.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

/**
 * Freezes the row-header column and the first `count` columns of every
 * level by making their header and body cells `position: sticky` at their
 * track's offset, and sets the scroller's `scroll-padding-left` to the root
 * level's frozen width so `scrollIntoView` clears the frozen part. This is
 * a "sticky lanes" layout, drawn from outside the grid: a
 * stand-in for the feature so the frozen-column properties have something
 * to pass and break against. It is recomputed after every DOM change and
 * resize, because the tracks it reads can change width.
 *
 * Known limit of the stand-in (not of the grid): the editor overlay is
 * placed when it opens and follows the root's own scroll, not the
 * scroller's, so an editor on a frozen cell does not stay with its cell
 * while the scroller scrolls sideways. `editorFollowsCell` reports that.
 */
export function installFrozenEmulation(scroller: HTMLElement, count: number): () => void {
  const style = document.createElement("style");
  style.setAttribute("data-fixture", "frozen-emulation");
  document.head.appendChild(style);
  let frozenByPath: Record<string, string[]> = {};
  window.__nuagridFixtureFrozen = () => frozenByPath;
  let disposed = false;

  const recompute = () => {
    if (disposed) return;
    const rules: string[] = [];
    const next: Record<string, string[]> = {};
    // The x a cell would have at scroll 0, measured from the scroll
    // element's visible left edge: the scroller box, or the page.
    const pageScrolls = scroller.getAttribute("data-viewport") === "page";
    const sLeft = pageScrolls
      ? -window.scrollX
      : scroller.getBoundingClientRect().left + scroller.clientLeft - scroller.scrollLeft;
    let rootFrozenRight = 0;
    const roots = Array.from(scroller.querySelectorAll<HTMLElement>('[data-grid-part="root"][data-grid-presentation="tabular"]'));
    for (const root of roots) {
      const path = root.getAttribute("data-grid-path") ?? "";
      const headerRow = root.querySelector<HTMLElement>(':scope > [data-grid-part="header"] > [data-grid-part="header-row"]');
      if (!headerRow) continue;
      const ids = Array.from(headerRow.children)
        .map((c) => c.getAttribute("data-col-id"))
        .filter((id): id is string => id !== null);
      const hasRowHeader = root.getAttribute("data-row-header-kind") === "column";
      const frozen = ids.slice(0, Math.min(ids.length, count + (hasRowHeader ? 1 : 0)));
      next[path] = frozen;
      const tracks = getComputedStyle(root).gridTemplateColumns.split(" ").map((t) => Number.parseFloat(t));
      const rootLeft = root.getBoundingClientRect().left + root.clientLeft - sLeft;
      let offset = rootLeft;
      const p = attrValue(path);
      frozen.forEach((id, i) => {
        const c = attrValue(id);
        rules.push(
          `[data-grid-path=${p}] > [data-grid-part="header"] > [data-grid-part="header-row"] > [data-col-id=${c}],` +
            `[data-grid-path=${p}] > [data-grid-part="body"] > [data-grid-part="row"] > [data-col-id=${c}]` +
            ` { position: sticky; left: ${offset}px; z-index: 3; background: var(--nua-surface, #fff); }`,
        );
        offset += Number.isFinite(tracks[i]) ? tracks[i]! : 0;
      });
      if (root.getAttribute("data-grid-depth") === "0") rootFrozenRight = offset;
    }
    rules.push(`[data-testid="${SCROLLER_TEST_ID}"] { scroll-padding-left: ${rootFrozenRight}px; }`);
    const text = rules.join("\n");
    if (style.textContent !== text) style.textContent = text;
    frozenByPath = next;
  };
  // DOM changes recompute at once (mutation observers run before paint), so
  // no frame shows stale offsets; resizes do too (resize observers also run
  // before paint).
  const schedule = () => recompute();
  recompute();
  const mo = new MutationObserver(schedule);
  mo.observe(scroller, { childList: true, subtree: true });
  const ro = new ResizeObserver(schedule);
  ro.observe(scroller);
  for (const root of Array.from(scroller.querySelectorAll('[data-grid-part="root"]'))) ro.observe(root);
  const moRoots = new MutationObserver(() => {
    for (const root of Array.from(scroller.querySelectorAll('[data-grid-part="root"]'))) ro.observe(root);
  });
  moRoots.observe(scroller, { childList: true, subtree: true });
  return () => {
    disposed = true;
    mo.disconnect();
    moRoots.disconnect();
    ro.disconnect();
    style.remove();
    delete window.__nuagridFixtureFrozen;
  };
}
