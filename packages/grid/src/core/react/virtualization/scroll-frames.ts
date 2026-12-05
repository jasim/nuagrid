// One scroll frame per animation frame for one scroll element.
//
// One passive scroll listener, one size observer and one
// `requestAnimationFrame` per scroll element serve both axes and every level
// of a grid. A frame comes after a scroll, a window resize or a change of the
// element's size. It reads the offsets and the visible size once and hands
// them to the frame-start listeners (the host feeds the model's viewport
// width there); then it runs the vertical listeners (row windows) when the
// vertical offset or height changed or one of them asked for a frame, then
// the horizontal listeners (column windows) when the horizontal offset or
// width changed. Row windows move first, column windows second, and React
// renders both changes together.

import {
  readScrollMetrics,
  type ScrollMetrics,
  type ScrollTarget,
} from "./scroll-element";

export type ScrollFrames = {
  /** Called first in every frame, with the frame's metrics. */
  onFrameStart(listener: (metrics: ScrollMetrics) => void): () => void;
  /** Called in a frame after a sideways scroll or a width change. */
  onHorizontal(listener: () => void): () => void;
  /**
   * Called in a frame after a vertical scroll or a height change, or after
   * `request()`, before the horizontal listeners of that frame.
   */
  onVertical(listener: () => void): () => void;
  /** Asks for a frame that runs the vertical listeners. */
  request(): void;
  /** No listener left: the frames can be detached. */
  idle(): boolean;
  detach(): void;
};

export function createScrollFrames(target: ScrollTarget): ScrollFrames {
  const start = new Set<(metrics: ScrollMetrics) => void>();
  const horizontal = new Set<() => void>();
  const vertical = new Set<() => void>();
  let frame = 0;
  let requested = false;
  let lastLeft = Number.NaN;
  let lastWidth = Number.NaN;
  let lastTop = Number.NaN;
  let lastHeight = Number.NaN;
  const run = () => {
    frame = 0;
    const m = readScrollMetrics(target);
    for (const l of Array.from(start)) l(m);
    const rows =
      requested || m.scrollTop !== lastTop || m.viewportHeight !== lastHeight;
    const columns =
      m.scrollLeft !== lastLeft || m.viewportWidth !== lastWidth;
    requested = false;
    lastTop = m.scrollTop;
    lastHeight = m.viewportHeight;
    if (rows) for (const l of Array.from(vertical)) l();
    if (!columns) return;
    lastLeft = m.scrollLeft;
    lastWidth = m.viewportWidth;
    for (const l of Array.from(horizontal)) l();
  };
  const schedule = () => {
    if (!frame && typeof requestAnimationFrame !== "undefined") {
      frame = requestAnimationFrame(run);
    }
  };
  target.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  // A size change that is not a window resize: a container resized by the
  // page's layout, a scrollbar appearing. The window's is its root element's.
  const sizeObserver =
    typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
  sizeObserver?.observe(
    target instanceof HTMLElement ? target : document.documentElement,
  );
  return {
    onFrameStart(listener) {
      start.add(listener);
      return () => {
        start.delete(listener);
      };
    },
    onHorizontal(listener) {
      horizontal.add(listener);
      return () => {
        horizontal.delete(listener);
      };
    },
    onVertical(listener) {
      vertical.add(listener);
      return () => {
        vertical.delete(listener);
      };
    },
    request() {
      requested = true;
      schedule();
    },
    idle: () => start.size === 0 && horizontal.size === 0 && vertical.size === 0,
    detach() {
      target.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      sizeObserver?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
