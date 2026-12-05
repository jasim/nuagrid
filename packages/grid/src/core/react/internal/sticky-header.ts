// The height of the root level's sticky header, measured in one place.
//
// The root level's header part sticks to the top of the scroll element
// (G1) when the grid's CSS makes it sticky: always with the column preset,
// and under virtualization with the core stylesheet alone. Two things keep
// clear of it, and both read this measurement:
//
// - cells scrolled into view by the browser, through `scroll-margin-top`,
//   which reads the `--nua-grid-sticky-header-height` custom property on
//   the level root;
// - rows the row virtualizer reveals from the model on a key press, and its
//   page size (`RowVirtualizer.setStickyHeaderHeight`).
//
// A `position: sticky` header sticks in its nearest scroll container. That
// is not always the element the rows scroll in: in an `overflow-x: auto`
// wrapper with no height bound, in a page that scrolls, the wrapper is the
// header's scroll container, it never scrolls vertically, and the header
// scrolls away with the page. Such a header is not counted as sticky.

import {
  rowScrollParentOf,
  scrollTargetOf,
  stickyScrollTargetOf,
  type ScrollTarget,
} from "../virtualization/scroll-element";

const PROPERTY = "--nua-grid-sticky-header-height";

/** Something that wants the header's height when it changes. */
export type StickyHeaderReader = {
  setStickyHeaderHeight(height: number): void;
};

export type StickyHeaderWatch = {
  readonly header: HTMLElement | null;
  readonly reader: StickyHeaderReader | null;
  /** The rows' scroll element the watch was made for (null: found here). */
  readonly rowScroller: ScrollTarget | null;
  stop(): void;
};

/**
 * Whether `header` sticks while the rows scroll: its computed `position` is
 * `sticky` and its nearest scroll container is the rows' scroll element.
 * `rowScroller` is the row virtualizer's; without virtualization (null) it
 * is the nearest ancestor of `root` that scrolls vertically.
 */
export function headerSticks(
  root: HTMLElement,
  header: HTMLElement,
  rowScroller: ScrollTarget | null,
): boolean {
  if (getComputedStyle(header).position !== "sticky") return false;
  const rows = scrollTargetOf(rowScroller ?? rowScrollParentOf(root).target);
  return stickyScrollTargetOf(header) === rows;
}

/**
 * Measures `header` now and after every size change, writing the custom
 * property on `root` and telling `reader`. With no header, or a header
 * that does not stick (a core-only grid with virtualization off, or a
 * header whose scroll container is not the rows' scroll element), the
 * reader is told 0, the property is removed and nothing is watched: a
 * header that scrolls away needs no room kept for it (r3-review, finding 7).
 */
export function watchStickyHeader(
  root: HTMLElement,
  header: HTMLElement | null,
  reader: StickyHeaderReader | null,
  rowScroller: ScrollTarget | null = null,
): StickyHeaderWatch {
  if (!header || !headerSticks(root, header, rowScroller)) {
    root.style.removeProperty(PROPERTY);
    reader?.setStickyHeaderHeight(0);
    return { header, reader, rowScroller, stop: () => {} };
  }
  const measure = () => {
    const height = header.getBoundingClientRect().height;
    root.style.setProperty(PROPERTY, `${height}px`);
    reader?.setStickyHeaderHeight(height);
  };
  measure();
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
  ro?.observe(header);
  return { header, reader, rowScroller, stop: () => ro?.disconnect() };
}
