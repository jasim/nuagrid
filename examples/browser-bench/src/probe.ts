// `window.__bench`: what the driver (scripts/bench.mjs) calls inside the page.
// Every timing here is `performance.now()`, whose origin is the navigation
// start. "Painted" means a task that runs after the next animation frame
// callback, which the browser runs after that frame's style, layout and
// paint: the usual in-page stand-in for "the frame is on screen".

import type { GridRuntime } from "@nuagrid/grid";
import { takeCensus } from "./census";

export type Marks = {
  scriptStart: number;
  dataStart: number;
  dataEnd: number;
  /**
   * The dataset is built and the grid starts: the runtime is created next,
   * then the grid mounts. `painted - gridStart` is the grid's own time to
   * ready, without the page's dataset build (most of "ready" for
   * wide-1000x10k, whose 10M values the page builds first).
   */
  gridStart: number;
  runtimeEnd: number;
  mountStart: number;
  mountEnd: number;
  painted: number;
};

export type InteractionResult = {
  ok: boolean;
  /** From the event's own timestamp to painted. */
  fromEventMs: number;
  /** From the first JS listener seeing the event to painted. */
  fromListenerMs: number;
  /** From the first listener to the end of the event's task (approximate). */
  taskMs: number;
  /** Animation frames until the condition held. */
  frames: number;
  detail?: unknown;
  /** The interaction window, for lining up a trace. */
  window?: { origin: number; stamps: number[] };
};

export function nextFrame(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

/** Resolves in a task after the next frame has been produced. */
export function afterPaint(): Promise<number> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => setTimeout(() => resolve(performance.now()), 0)),
  );
}

function scroller(container: HTMLElement | null): Element {
  return container ?? document.scrollingElement ?? document.documentElement;
}

const FOCUS_CELL = '[data-grid-part="cell"][data-cell-status="focus"]';

/** The cursor cell, by a document scan. Used outside timed windows only. */
function cursorCell(): HTMLElement | null {
  return document.querySelector<HTMLElement>(FOCUS_CELL);
}

/**
 * Watches for the cell that becomes the cursor cell, without scanning the
 * document: an attribute change to `data-cell-status="focus"`, or a newly
 * mounted subtree holding one (a windowed grid may mount the cursor cell).
 */
function watchCursor() {
  let latest: HTMLElement | null = null;
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "attributes") {
        const el = r.target as HTMLElement;
        if (el.getAttribute("data-cell-status") === "focus") latest = el;
      } else {
        r.addedNodes.forEach((node) => {
          if (!(node instanceof HTMLElement)) return;
          const hit = node.matches(FOCUS_CELL) ? node : node.querySelector<HTMLElement>(FOCUS_CELL);
          if (hit) latest = hit;
        });
      }
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-cell-status"],
  });
  return {
    current: () => (latest && latest.isConnected && latest.matches(FOCUS_CELL) ? latest : null),
    stop: () => observer.disconnect(),
  };
}

function cellKey(cell: HTMLElement | null): string | null {
  if (!cell) return null;
  const row = cell.closest<HTMLElement>('[data-grid-part="row"]');
  return `${row?.dataset.rowId ?? "?"}|${cell.dataset.colId ?? "?"}`;
}

function inViewport(el: Element, container: HTMLElement | null): boolean {
  const r = el.getBoundingClientRect();
  const v = container
    ? container.getBoundingClientRect()
    : { top: 0, left: 0, bottom: innerHeight, right: innerWidth };
  return r.bottom > v.top && r.top < v.bottom && r.right > v.left && r.left < v.right;
}

function editorOpen(): boolean {
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  return (
    tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (active as HTMLElement).isContentEditable
  );
}

type Condition = "cursorMoved" | "editorOpen" | "widthChanged";

export function installProbe(options: {
  marks: Marks;
  info: Record<string, unknown>;
  runtime: GridRuntime;
  container: () => HTMLElement | null;
  remount: () => { unmountMs: number; mountMs: number };
  expandRowKey: string | null;
}) {
  const { marks, runtime } = options;
  let pending: Promise<InteractionResult> | null = null;

  /**
   * Arms a one-shot measurement for the next event of `type`: from the
   * event to the first painted frame in which `condition` holds.
   */
  function arm(type: "keydown" | "pointermove", condition: Condition, colId?: string) {
    const before = cellKey(cursorCell());
    const header = colId
      ? document.querySelector<HTMLElement>(`[data-grid-part="header-cell"][data-col-id="${colId}"]`)
      : null;
    const widthBefore = header?.getBoundingClientRect().width ?? 0;
    const watcher = condition === "cursorMoved" ? watchCursor() : null;
    pending = new Promise<InteractionResult>((resolve) => {
      const onEvent = (event: Event) => {
        window.removeEventListener(type, onEvent, true);
        performance.mark("bench-interaction-start");
        const t0 = performance.now();
        const tEvent = event.timeStamp;
        let taskEnd = t0;
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          taskEnd = performance.now();
        };
        channel.port2.postMessage(null);
        let frames = 0;
        const deadline = t0 + 30_000;
        const check = () => {
          frames++;
          let ok = false;
          let detail: unknown;
          if (condition === "cursorMoved") {
            const cell = watcher!.current();
            const key = cellKey(cell);
            ok = key !== null && key !== before && inViewport(cell!, options.container());
            detail = { from: before, to: key };
          } else if (condition === "editorOpen") {
            ok = editorOpen();
          } else {
            const w = header?.getBoundingClientRect().width ?? 0;
            ok = Math.abs(w - widthBefore) >= 1;
            detail = { from: widthBefore, to: w };
          }
          if (ok || performance.now() > deadline) {
            watcher?.stop();
            setTimeout(() => {
              const t1 = performance.now();
              resolve({
                ok,
                fromEventMs: t1 - tEvent,
                fromListenerMs: t1 - t0,
                taskMs: taskEnd - t0,
                frames,
                detail,
                // For the driver's trace split of this one interaction.
                window: { origin: t0, stamps: [t0, t1] },
              });
            }, 0);
            return;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      };
      window.addEventListener(type, onEvent, true);
    });
  }

  const bench = {
    marks,
    info: options.info,
    runtime,
    afterPaint,
    census: takeCensus,
    dom() {
      const s = scroller(options.container());
      return {
        elements: document.getElementsByTagName("*").length,
        rows: document.querySelectorAll('[data-grid-part="row"]').length,
        cells: document.querySelectorAll('[data-grid-part="cell"]').length,
        headerCells: document.querySelectorAll('[data-grid-part="header-cell"]').length,
        levels: document.querySelectorAll("[data-grid-path]").length,
        scrollWidth: s.scrollWidth,
        scrollHeight: s.scrollHeight,
        viewportWidth: s === document.scrollingElement ? innerWidth : s.clientWidth,
        viewportHeight: s === document.scrollingElement ? innerHeight : s.clientHeight,
      };
    },
    /** Element count under one cell, and per cell over the first 200 cells. */
    nodesPerCell() {
      const cells = Array.from(document.querySelectorAll('[data-grid-part="cell"]')).slice(0, 200);
      if (cells.length === 0) return null;
      let elements = 0;
      let nodes = 0;
      for (const cell of cells) {
        elements += 1 + cell.getElementsByTagName("*").length;
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_ALL);
        let n = 1;
        while (walker.nextNode()) n++;
        nodes += n;
      }
      return { sampled: cells.length, elements: elements / cells.length, nodes: nodes / cells.length };
    },
    scrollable() {
      const s = scroller(options.container());
      return { x: s.scrollWidth - s.clientWidth, y: s.scrollHeight - s.clientHeight };
    },
    async resetScroll() {
      const s = scroller(options.container());
      s.scrollTo(0, 0);
      await nextFrame();
      await nextFrame();
      await afterPaint();
      return { x: s.scrollLeft, y: s.scrollTop };
    },
    /**
     * Scrolls by (dx, dy) on each of `frames` animation frames and records
     * the time between frames. Places user-timing marks around the run so
     * the driver can line the trace up with the frames.
     */
    async scroll(dx: number, dy: number, frames: number, maxMs = Infinity) {
      const s = scroller(options.container());
      const startX = s.scrollLeft;
      const startY = s.scrollTop;
      await nextFrame();
      const stamps: number[] = [];
      performance.mark("bench-scroll-start");
      const origin = performance.now();
      await new Promise<void>((resolve) => {
        let i = 0;
        const step = (ts: number) => {
          stamps.push(ts);
          if (i >= frames || ts - stamps[0]! > maxMs) {
            resolve();
            return;
          }
          i++;
          s.scrollBy(dx, dy);
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      await afterPaint();
      performance.mark("bench-scroll-end");
      const deltas = stamps.slice(1).map((t, i) => t - stamps[i]!);
      return {
        origin,
        stamps,
        frameTimes: deltas,
        cappedByTime: deltas.length < frames,
        moved: { x: s.scrollLeft - startX, y: s.scrollTop - startY },
        max: { x: s.scrollWidth - s.clientWidth, y: s.scrollHeight - s.clientHeight },
      };
    },
    /** A cell's rectangle in the viewport, by row position among mounted rows. */
    cellRect(rowIndex: number, colId: string) {
      const rows = document.querySelectorAll('[data-grid-part="row"]');
      const row = rows[rowIndex];
      const cell = row?.querySelector(`[data-grid-part="cell"][data-col-id="${colId}"]`);
      if (!cell) return null;
      cell.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = cell.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    resizeHandleRect(colId: string) {
      const handle = document.querySelector(
        `[data-grid-part="header-cell"][data-col-id="${colId}"] [data-grid-part="column-resize-handle"]`,
      );
      if (!handle) return null;
      const r = handle.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    cursor() {
      const cell = cursorCell();
      return {
        key: cellKey(cell),
        inView: cell ? inViewport(cell, options.container()) : false,
        editor: editorOpen(),
        active: document.activeElement?.getAttribute("data-grid-part") ?? document.activeElement?.tagName,
      };
    },
    armKey(condition: "cursorMoved" | "editorOpen") {
      arm("keydown", condition);
    },
    armResize(colId: string) {
      arm("pointermove", "widthChanged", colId);
    },
    result(): Promise<InteractionResult> | null {
      const p = pending;
      pending = null;
      return p;
    },
    /** Unmounts and remounts the grid (same runtime) and times the mount. */
    async remount() {
      const r = options.remount();
      const t0 = performance.now();
      const painted = await afterPaint();
      return { ...r, paintAfterMountMs: painted - t0 };
    },
    /** Expands the expand dataset's row and times it to painted. */
    async expand() {
      const key = options.expandRowKey;
      const level = runtime.root;
      const tree = level.tree;
      if (!key || !tree) return null;
      const row = level.displayedRows().rows.find(
        (r) => r.kind === "data" && r.source.rowKey === key,
      );
      if (!row) return null;
      // Done when the runtime displays the children and the expanded row, if
      // it is mounted, says so (aria-expanded), and a frame has painted after
      // that. This holds under a row window too, where the DOM row count
      // need not grow.
      const displayedBefore = level.displayedRows().rows.length;
      const rowsBefore = document.querySelectorAll('[data-grid-part="row"]').length;
      const rowEl = () =>
        document.querySelector(`[data-grid-part="row"][data-row-id="${CSS.escape(String(row.id))}"]`);
      const done = () => {
        if (level.displayedRows().rows.length <= displayedBefore) return false;
        const el = rowEl();
        return el === null || el.getAttribute("aria-expanded") === "true";
      };
      const t0 = performance.now();
      tree.expand(row.id);
      const tCall = performance.now();
      // React may commit in a later task; wait for a painted frame in which
      // the expansion shows.
      let painted = await afterPaint();
      let frames = 1;
      while (!done() && painted - t0 < 60_000) {
        painted = await afterPaint();
        frames++;
      }
      const ok = done();
      const displayedAfter = level.displayedRows().rows.length;
      const rowsAfter = document.querySelectorAll('[data-grid-part="row"]').length;
      return {
        ok,
        callMs: tCall - t0,
        toPaintedMs: painted - t0,
        displayedBefore,
        displayedAfter,
        rowsBefore,
        rowsAfter,
        frames,
      };
    },
  };
  (window as unknown as { __bench: typeof bench }).__bench = bench;
  return bench;
}
