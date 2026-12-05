// The scroll element of a virtualized grid, and every read of its geometry.
//
// The row virtualizer, the column layouts and the scroll-frame hub all ask
// this module; none of them reads `scrollTop`, `clientWidth` or a bounding
// rectangle of the scroll element itself. The window (page scroll) and an
// element differ in where each number comes from, and that difference lives
// here only.
//
// Coordinates. "Content" coordinates are offsets in the scroll element's
// scrolled content: from the top-left corner of its content, inside the
// border, which is what `scrollTop = 0, scrollLeft = 0` shows. They do not
// change when the element scrolls. An element's position in them
// (`contentBoxOf`) is its *origin*: the root grid's origin is its top, a
// level's origin is its left. This is the only meaning of "origin" in the
// virtualization code.

/**
 * What scrolls a virtualized grid on one axis: an element, or the window.
 * The rows and the columns may have different ones (`rowScrollParentOf`,
 * `columnScrollParentOf`).
 */
export type ScrollTarget = HTMLElement | Window;

/** The scroll element's offsets and the size of its visible box. */
export type ScrollMetrics = {
  readonly scrollTop: number;
  readonly scrollLeft: number;
  /** The visible width, without a vertical scrollbar. */
  readonly viewportWidth: number;
  /** The visible height. For the window, `innerHeight`. */
  readonly viewportHeight: number;
};

/** An element's box in the scroll element's content coordinates. */
export type ContentBox = {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
};

/**
 * The scroll target an element stands for. `<html>` stands for the window:
 * the page scrolls through the window's offsets and events, not through
 * its. `<body>` does too, but only while it scrolls the viewport, which is
 * when `<html>`'s overflow is `visible` on both axes (CSS then applies
 * body's overflow to the viewport). In an app shell (`html { overflow:
 * hidden; height: 100% }`, `body { overflow: auto; height: 100% }`) body
 * scrolls itself: `window.scrollY` stays 0 and the scroll events fire on
 * body, so body is kept.
 */
export function scrollTargetOf(element: ScrollTarget | null): ScrollTarget {
  if (!element) return window;
  if (typeof document === "undefined") return element;
  if (element === document.documentElement) return window;
  if (element === document.body && bodyScrollsViewport()) return window;
  return element;
}

// An empty value (no computed style, as in DOM shims) is the initial
// `visible`.
function bodyScrollsViewport(): boolean {
  const style = getComputedStyle(document.documentElement);
  const visible = (v: string) => v === "" || v === "visible";
  return visible(style.overflowX) && visible(style.overflowY);
}

// Which element scrolls the grid, per axis. The host may name one
// (`scrollElement`); otherwise the rows and the columns each take the
// nearest ancestor that scrolls on their axis, so the two can differ.
//
// The common host layout that makes them differ: a table wrapped in an
// `overflow-x: auto` div for sideways scrolling, with no height bound, in a
// page that scrolls. CSS computes `overflow-y: auto` for that div too (one
// axis not `visible` makes the other `auto`), so its style cannot tell it
// from a bounded box. Its height is its content's, so its visible height is
// the whole grid's: rows windowed over it would all be drawn. The columns
// belong to it; the rows belong to the page.
//
// - Columns: the nearest ancestor whose `overflow-x` scrolls (`auto`,
//   `scroll`, `overlay`), else the window. A block's width is bounded by its
//   container, so a scrolling style is enough on this axis. Under a named
//   element, the search stops at it: a wrapper between the grid and the
//   named element scrolls the columns, not the named element.
// - Rows: the named element; else the nearest ancestor whose `overflow-y`
//   scrolls *and* whose content overflows it now (`scrollHeight >
//   clientHeight`), else the window. The grid's body is as tall as all its
//   rows from the first commit, so a height-bounded box around a grid
//   taller than it overflows, and a wrapper sized by its content does not.
//   A bounded box the grid does not fill yet (few rows, `max-height`) is
//   passed over while it does not overflow: every row of the grid fits in
//   it, and in the window, which is then the rows' scroll element. The
//   passed-over ancestors are kept (`RowScrollParent.skipped`) and checked
//   again when the grid's height changes, so the rows move to such a box
//   once the grid outgrows it.

const SCROLLING = /^(auto|scroll|overlay)$/;

function scrollsOn(node: Element, axis: "x" | "y"): boolean {
  const style = getComputedStyle(node);
  return SCROLLING.test(axis === "x" ? style.overflowX : style.overflowY);
}

/**
 * Whether an element's content overflows it vertically now, so it is
 * height-bounded and can scroll on that axis. 1 px of tolerance absorbs
 * rounding.
 */
export function overflowsVertically(element: HTMLElement): boolean {
  return element.scrollHeight - element.clientHeight > 1;
}

/** The element that scrolls the rows, and the ancestors passed over. */
export type RowScrollParent = {
  readonly target: ScrollTarget;
  /**
   * Ancestors below `target` with a scrolling `overflow-y` that did not
   * overflow: an unbounded wrapper, or a bounded box the grid does not fill
   * yet. When one of them overflows later, resolve again.
   */
  readonly skipped: readonly HTMLElement[];
};

/**
 * The rows' scroll element when the host names none: the nearest ancestor
 * of `root` with a scrolling `overflow-y` that overflows, else the window.
 * It may be `<body>` or `<html>`; `scrollTargetOf` maps those to the window
 * when they scroll the page.
 */
export function rowScrollParentOf(root: HTMLElement): RowScrollParent {
  const skipped: HTMLElement[] = [];
  for (let node = root.parentElement; node; node = node.parentElement) {
    if (!scrollsOn(node, "y")) continue;
    if (overflowsVertically(node)) return { target: node, skipped };
    skipped.push(node);
  }
  return { target: window, skipped };
}

/**
 * The columns' scroll element: the nearest ancestor of `root` with a
 * scrolling `overflow-x`, else the window. With a `named` element that
 * contains `root`, the search ends there and gives `named` when nothing
 * nearer scrolls sideways. A named element that does not contain `root` is
 * taken as it is. It may be `<body>` or `<html>`; `scrollTargetOf` maps
 * those to the window when they scroll the page.
 */
export function columnScrollParentOf(
  root: HTMLElement,
  named: HTMLElement | null = null,
): ScrollTarget {
  if (named && !named.contains(root)) return named;
  for (let node = root.parentElement; node; node = node.parentElement) {
    if (node === named) return named;
    if (scrollsOn(node, "x")) return node;
  }
  return window;
}

const SCROLL_CONTAINER = /^(auto|scroll|overlay|hidden)$/;

/**
 * The scroll container a `position: sticky` element sticks in: its nearest
 * ancestor whose overflow is not `visible` (or `clip`) on either axis, as
 * the target that ancestor stands for (`scrollTargetOf`); the window when
 * there is none.
 */
export function stickyScrollTargetOf(element: HTMLElement): ScrollTarget {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (SCROLL_CONTAINER.test(style.overflowX) || SCROLL_CONTAINER.test(style.overflowY)) {
      return scrollTargetOf(node);
    }
  }
  return window;
}

function elementOf(target: ScrollTarget): HTMLElement | null {
  return target instanceof HTMLElement ? target : null;
}

export function readScrollTop(target: ScrollTarget): number {
  const el = elementOf(target);
  return el ? el.scrollTop : window.scrollY;
}

export function readScrollLeft(target: ScrollTarget): number {
  const el = elementOf(target);
  return el ? el.scrollLeft : window.scrollX;
}

export function readViewportWidth(target: ScrollTarget): number {
  const el = elementOf(target);
  return el ? el.clientWidth : document.documentElement.clientWidth;
}

export function readViewportHeight(target: ScrollTarget): number {
  const el = elementOf(target);
  return el ? el.clientHeight : window.innerHeight;
}

export function readScrollMetrics(target: ScrollTarget): ScrollMetrics {
  return {
    scrollTop: readScrollTop(target),
    scrollLeft: readScrollLeft(target),
    viewportWidth: readViewportWidth(target),
    viewportHeight: readViewportHeight(target),
  };
}

/** The height of the whole scrolled content. */
export function readContentHeight(target: ScrollTarget): number {
  const el = elementOf(target);
  return el ? el.scrollHeight : document.documentElement.scrollHeight;
}

/**
 * Where `element` sits in the scroll element's content (its origin, with
 * its size). One `getBoundingClientRect` of each.
 */
export function contentBoxOf(element: Element, target: ScrollTarget): ContentBox {
  const rect = element.getBoundingClientRect();
  const el = elementOf(target);
  if (el) {
    const box = el.getBoundingClientRect();
    return {
      top: rect.top - box.top - el.clientTop + el.scrollTop,
      left: rect.left - box.left - el.clientLeft + el.scrollLeft,
      width: rect.width,
      height: rect.height,
    };
  }
  return {
    top: rect.top + window.scrollY,
    left: rect.left + window.scrollX,
    width: rect.width,
    height: rect.height,
  };
}

export function writeScrollTop(target: ScrollTarget, top: number): void {
  const el = elementOf(target);
  if (el) el.scrollTop = top;
  else window.scrollTo(window.scrollX, top);
}

export function writeScrollLeft(target: ScrollTarget, left: number): void {
  const el = elementOf(target);
  if (el) el.scrollLeft = left;
  else window.scrollTo({ left, top: window.scrollY });
}
