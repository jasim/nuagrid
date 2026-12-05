// Scratch spec (kind: scratch, deliberately broken variants of the page).
// Breaks the test page on purpose, one way per run, to show each
// virtualization rule (properties/virtualization.ts) can fail. The grid
// windows its rows and columns and draws frozen columns itself; each break
// plays a broken window or a broken frozen part from outside the grid, after
// React renders: rows and cells are taken out with `display: none` (so
// React's DOM stays intact and the run goes on), widths are pushed about,
// focus is dropped, the clipboard text is cut short, frozen cells lose their
// stickiness or their marks. The grid's source is unchanged. Every mode is
// a change of the DOM or of the page's input events: none replaces what the
// bridge reports.
//
// The break is chosen by the `break` URL parameter, which the page ignores,
// and is installed by the first extractor run in each document.
//
//   node scripts/property.mjs test spec/scratch/virt-broken.ts "?shape=flat&vh=300&vw=400&break=<kind>" --port 4830 --time-limit 1m --keep-going
//
// Kind, what it plays, the rule it must fail:
//
//   row-hole             a hole in the window: the 3rd row in view is hidden      windowContiguous
//   row-window-no-pin    a row window with right spacers that drops the cursor
//                        row when it scrolls away                                 pinnedRowsMounted
//   row-window-no-spacer a row window (keeping the cursor row) with no spacers    totalHeightTrue
//   cell-hole            the 4th cell of each row in view and the header hidden   columnWindowContiguous
//   col-window-no-pin    a column window over header and body that drops pinned
//                        columns (row header, cursor) when they scroll away       pinnedColumnsMounted
//   col-window-body-only a column window on the body only, with no placement      headerAlignsWithBody
//   width-jitter         the level's track list is rewritten on every scroll so
//                        the first track's floor follows the scroll position
//                        (widths "recomputed" as the window moves)               columnWidthsStable
//   focus-drop           every scroll blurs the focused element                    focusSurvivesScroll
//   no-scroll-into-view  `scrollIntoView` does nothing (a DOM-dependent scroll
//                        whose target is not mounted)                             cursorMoveScrollsIntoView
//   editor-drift         an open editor moves with the viewport, not its cell     editorFollowsCell
//   editor-close         every scroll presses Escape in an open editor            editorFollowsCell
//   anchor-off           `overflow-anchor: none` on the scroller                  scrollAnchorStable
//   copy-visible-only    the copied text keeps only as many lines as rows in view rangeCopyOffscreen
//   aria-off-by-one      every aria-rowindex the grid writes on a body row is
//                        raised by one (rows windowed, the default)               ariaIndexes
//   frozen-static        frozen cells lose `position: sticky` (use &frozen=2)      frozenColumnsStayInView
//   frozen-shift         frozen cells drawn 3 px below their row (&frozen=2)      frozenCellsAlignWithRows
//   frozen-no-padding    the scroller loses its frozen scroll padding (&frozen=2) cursorMoveScrollsIntoView
//   frozen-tab-skip      Tab or ArrowRight on the last frozen column skips one
//                        more column (&frozen=2)                                  frozenEdgeKeyMoves
//   frozen-range-marks   range marks are wiped from frozen cells (&frozen=2)       frozenRangeMarks
//
// The `frozen-*` modes need `&frozen=2` (or any N above 0) in the URL. They
// break the cells the grid itself froze, found by its own `data-frozen` and
// `data-frozen-edge` marks; the rules judge them against `frozenOf`
// (extract/virtualization.ts), which works the frozen set out independently.
import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
import { pageActionLog } from "../lib/custom.ts";

export { virtualizationActions } from "../virtualization.ts";
export { noActionErrors } from "../lib/formulas.ts";
export {
  windowContiguous, columnWindowContiguous, pinnedRowsMounted, pinnedColumnsMounted, headerAlignsWithBody,
  focusSurvivesScroll, cursorMoveScrollsIntoView, editorFollowsCell, editorStaysOnCell, columnWidthsStable, scrollAnchorStable,
  totalHeightTrue, rangeCopyOffscreen, ariaIndexes, frozenColumnsStayInView, frozenCellsAlignWithRows,
  frozenEdgeKeyMoves, frozenRangeMarks, virtStatesCaptured,
} from "../properties/virtualization.ts";

type W = Window & { __virtBreak?: string };

const ROOT0 = '[data-grid-part="root"][data-grid-depth="0"]';
const HIDDEN = "data-virt-hidden";

function scroller(document: Document): HTMLElement {
  return (document.querySelector('[data-testid="viewport-scroller"][data-viewport="box"]') as HTMLElement | null) ??
    (document.scrollingElement as HTMLElement);
}

function viewBox(document: Document, window: Window): { top: number; bottom: number; left: number; right: number } {
  const s = scroller(document);
  if (s === document.scrollingElement) return { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
  const r = s.getBoundingClientRect();
  return { top: r.top + s.clientTop, bottom: r.top + s.clientTop + s.clientHeight, left: r.left + s.clientLeft, right: r.left + s.clientLeft + s.clientWidth };
}

function rootRows(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-grid-part="row"]')).filter((r) => r.closest('[data-grid-part="root"]') === root);
}

function cellsOf(row: Element): HTMLElement[] {
  return Array.from(row.children).filter((c) => c.getAttribute("data-grid-part") === "cell" || c.getAttribute("data-grid-part") === "header-cell") as HTMLElement[];
}

function holdsCursor(row: Element): boolean {
  return !!row.querySelector('[data-cell-status="focus"],[data-cell-status="editing"]');
}

function hide(el: HTMLElement): void {
  el.style.display = "none";
  el.setAttribute(HIDDEN, "");
}

function unhideAll(document: Document): void {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[" + HIDDEN + "]"))) {
    el.style.display = "";
    el.removeAttribute(HIDDEN);
  }
}

function cursorColId(window: Window): string | null {
  const d = (window as unknown as { __nuagridDebug?: { interaction(): { cellCursor: { colId: string } | null } } }).__nuagridDebug;
  try {
    return d?.interaction().cellCursor?.colId ?? null;
  } catch {
    return null;
  }
}

function addStyle(document: Document, css: string): void {
  const s = document.createElement("style");
  s.textContent = css;
  document.head.appendChild(s);
}

function install(document: Document, window: Window, kind: string): void {
  let busy = false;
  let rowH = 0;
  let trackWidths: number[] | null = null;
  // aria-off-by-one: the value this break last wrote on each row, so a row is
  // raised once per value the grid writes, not on every pass.
  const raised = new WeakMap<Element, string>();
  const apply = () => {
    if (busy) return;
    busy = true;
    try {
      run();
    } finally {
      busy = false;
    }
  };
  const run = () => {
    const root = document.querySelector<HTMLElement>(ROOT0);
    if (!root) return;
    const view = viewBox(document, window);
    const s = scroller(document);
    switch (kind) {
      case "row-hole": {
        unhideAll(document);
        const inView = rootRows(root).filter((r) => {
          const b = r.getBoundingClientRect();
          return b.height > 0 && b.top >= view.top && b.bottom <= view.bottom;
        });
        const target = inView.filter((r) => !holdsCursor(r))[2];
        if (target && inView.indexOf(target) < inView.length - 1) hide(target);
        return;
      }
      case "row-window-no-pin":
      case "row-window-no-spacer": {
        unhideAll(document);
        const body = root.querySelector<HTMLElement>('[data-grid-part="body"]');
        const rows = rootRows(root);
        if (!body || rows.length === 0) return;
        if (!rowH) rowH = rows[0]!.getBoundingClientRect().height || 32;
        const start = Math.max(0, Math.floor(s.scrollTop / rowH) - 2);
        const end = start + Math.ceil(s.clientHeight / rowH) + 4;
        let above = 0;
        let below = 0;
        rows.forEach((r, i) => {
          if (i >= start && i <= end) return;
          if (kind === "row-window-no-spacer" && holdsCursor(r)) return;
          hide(r);
          if (i < start) above += 1;
          else below += 1;
        });
        if (kind === "row-window-no-pin") {
          body.style.paddingTop = above * rowH + "px";
          body.style.paddingBottom = below * rowH + "px";
        }
        return;
      }
      case "cell-hole": {
        unhideAll(document);
        const cur = cursorColId(window);
        const header = root.querySelector('[data-grid-part="header-row"]');
        const rows: Element[] = header ? [header] : [];
        for (const r of rootRows(root)) {
          const b = r.getBoundingClientRect();
          if (b.bottom > view.top && b.top < view.bottom) rows.push(r);
        }
        for (const r of rows) {
          const c = cellsOf(r)[3];
          if (c && c.getAttribute("data-col-id") !== cur) hide(c);
        }
        return;
      }
      case "col-window-no-pin":
      case "col-window-body-only": {
        unhideAll(document);
        if (!trackWidths) {
          trackWidths = window.getComputedStyle(root).gridTemplateColumns.split(" ").map((t) => Number.parseFloat(t) || 0);
        }
        const offsets: number[] = [];
        let x = 0;
        for (const w of trackWidths) {
          offsets.push(x);
          x += w;
        }
        const lo = s.scrollLeft - 40;
        const hi = s.scrollLeft + s.clientWidth + 40;
        const outside = (i: number) => offsets[i]! + (trackWidths![i] ?? 0) < lo || offsets[i]! > hi;
        const cur = cursorColId(window);
        const rows: Element[] = rootRows(root);
        const header = root.querySelector('[data-grid-part="header-row"]');
        if (kind === "col-window-no-pin" && header) rows.push(header);
        for (const r of rows) {
          cellsOf(r).forEach((c, i) => {
            if (!outside(i)) return;
            if (kind === "col-window-body-only" && (i === 0 || c.getAttribute("data-col-id") === cur)) return;
            hide(c);
          });
        }
        return;
      }
      case "width-jitter": {
        const w = 60 + (Math.round(s.scrollTop + s.scrollLeft) % 60);
        const base = root.dataset.virtTemplate ?? root.style.getPropertyValue("--nua-grid-template-columns");
        root.dataset.virtTemplate = base;
        const tracks = base.trim().split(/ (?![^(]*\))/);
        tracks[0] = "minmax(" + w + "px, max-content)";
        root.style.setProperty("--nua-grid-template-columns", tracks.join(" "));
        return;
      }
      case "aria-off-by-one": {
        for (const row of Array.from(document.querySelectorAll('[data-grid-part="row"][aria-rowindex]'))) {
          const v = row.getAttribute("aria-rowindex") ?? "";
          if (raised.get(row) === v) continue;
          const up = String(Number(v) + 1);
          row.setAttribute("aria-rowindex", up);
          raised.set(row, up);
        }
        return;
      }
      case "frozen-range-marks": {
        for (const c of Array.from(document.querySelectorAll('[data-grid-part="cell"][data-frozen="true"][data-cell-status="in-selection"]'))) {
          c.setAttribute("data-cell-status", "none");
        }
        return;
      }
    }
  };

  // One-off breaks.
  switch (kind) {
    case "no-scroll-into-view":
      (window as unknown as { Element: typeof Element }).Element.prototype.scrollIntoView = function () {};
      return;
    case "anchor-off":
      addStyle(document, '[data-testid="viewport-scroller"], html { overflow-anchor: none !important; }');
      return;
    case "frozen-static":
      addStyle(document, '[data-testid="viewport-scroller"] [data-col-id] { position: static !important; }');
      return;
    case "frozen-no-padding":
      addStyle(document, '[data-testid="viewport-scroller"] { scroll-padding-left: 0 !important; }');
      return;
    case "frozen-shift":
      addStyle(document, '[data-grid-part="row"] > [data-frozen="true"] { transform: translateY(3px); }');
      return;
    case "focus-drop":
      window.addEventListener("scroll", () => {
        const a = document.activeElement as HTMLElement | null;
        if (a && a !== document.body) a.blur();
      }, { capture: true, passive: true });
      return;
    case "editor-close":
      window.addEventListener("scroll", () => {
        const input = document.querySelector('[data-grid-part="editor-overlay"] input, [data-grid-part="editor-overlay"] textarea');
        if (input) input.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      }, { capture: true, passive: true });
      return;
    case "editor-drift":
      window.addEventListener("scroll", () => {
        const ov = document.querySelector<HTMLElement>('[data-grid-part="editor-overlay"]');
        if (!ov) return;
        const s = scroller(document);
        if (!ov.dataset.virtTop) ov.dataset.virtTop = String(s.scrollTop);
        ov.style.transform = "translateY(" + (s.scrollTop - Number(ov.dataset.virtTop)) + "px)";
      }, { capture: true, passive: true });
      return;
    case "frozen-tab-skip":
      document.addEventListener("keydown", (e) => {
        if (!e.isTrusted || e.shiftKey || e.ctrlKey || e.metaKey || (e.key !== "Tab" && e.key !== "ArrowRight")) return;
        const last = document.querySelector(ROOT0 + ' [data-frozen-edge="true"][data-col-id]')?.getAttribute("data-col-id");
        const target = e.target as HTMLElement;
        if (!last || cursorColId(window) !== last || !target.matches('[data-grid-part="root"]')) return;
        setTimeout(() => {
          target.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
        }, 0);
      }, true);
      return;
    case "copy-visible-only": {
      const clip = navigator.clipboard as unknown as { writeText(t: string): Promise<void> };
      const writeText = clip.writeText.bind(clip);
      const visibleRows = () => {
        const root = document.querySelector(ROOT0);
        const v = viewBox(document, window);
        return root ? rootRows(root).filter((r) => {
          const b = r.getBoundingClientRect();
          return b.height > 0 && b.bottom > v.top && b.top < v.bottom;
        }).length : 1;
      };
      const cut = (t: string) => {
        const lines = t.replace(/\n$/, "").split("\n");
        return lines.slice(0, Math.max(1, Math.min(lines.length, visibleRows() - 2))).join("\n") + "\n";
      };
      Object.defineProperty(clip, "write", {
        configurable: true,
        writable: true,
        value: async (items: Array<{ getType(t: string): Promise<Blob> }>) => {
          const blob = await items[0]!.getType("text/plain");
          return writeText(cut(await blob.text()));
        },
      });
      return;
    }
  }

  // Breaks that follow every render and scroll.
  const MO = (window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver;
  new MO(apply).observe(document.body, { childList: true, subtree: true, ...(kind === "frozen-range-marks" ? { attributes: true, attributeFilter: ["data-cell-status"] } : {}),
    // The grid puts its own value back after each body commit; raise it again.
    ...(kind === "aria-off-by-one" ? { attributes: true, attributeFilter: ["aria-rowindex"] } : {}) });
  window.addEventListener("scroll", apply, { capture: true, passive: true });
  apply();
}

/** Installs the break once per document; reports which. */
const virtBreak = extract((state) => {
  const { document, window } = state;
  try {
    const w = window as W;
    const kind = new URLSearchParams(window.location.search).get("break") ?? "";
    if (!document.body || !document.querySelector(ROOT0)) return w.__virtBreak ?? "";
    if (w.__virtBreak === undefined) {
      w.__virtBreak = kind;
      if (kind) install(document, window, kind);
    }
    return w.__virtBreak;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("virtBreak: " + String(e));
    } catch {
      // nothing left to do
    }
    return "error";
  }
});

/** The break was installed without an error (and keeps the extractor in the run). */
export const virtBreakInstalled = always(() => virtBreak.current !== "error");
