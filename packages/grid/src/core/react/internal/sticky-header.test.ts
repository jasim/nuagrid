// @vitest-environment happy-dom
//
// The sticky header's height is measured only while the header sticks. A
// core-only grid with virtualization off has a header that scrolls away,
// so cells revealed under it keep no room for it (r3-review, finding 7).

import { afterEach, describe, expect, it } from "vitest";
import { watchStickyHeader } from "./sticky-header";

const PROPERTY = "--nua-grid-sticky-header-height";

afterEach(() => {
  document.body.innerHTML = "";
});

function level(position: string): { root: HTMLElement; header: HTMLElement } {
  const root = document.createElement("div");
  const header = document.createElement("div");
  header.style.position = position;
  header.getBoundingClientRect = () => ({ height: 36 }) as DOMRect;
  root.append(header);
  document.body.append(root);
  return { root, header };
}

describe("watchStickyHeader", () => {
  it("writes the header's height when the header sticks", () => {
    const { root, header } = level("sticky");
    const heights: number[] = [];
    const watch = watchStickyHeader(root, header, {
      setStickyHeaderHeight: (h) => heights.push(h),
    });
    expect(root.style.getPropertyValue(PROPERTY)).toBe("36px");
    expect(heights).toEqual([36]);
    watch.stop();
  });

  // A sticky header sticks in its nearest scroll container. In an
  // `overflow-x: auto` wrapper with no height bound, in a page that scrolls,
  // that is the wrapper, which never scrolls vertically: the header scrolls
  // away with the page. (happy-dom does not turn `overflow-x: auto` into
  // `overflow-y: auto` as CSS does, so the wrapper sets both.)
  function inWrapper(bounded: boolean) {
    const { root, header } = level("sticky");
    const wrapper = document.createElement("div");
    wrapper.style.overflowX = "auto";
    wrapper.style.overflowY = "auto";
    Object.defineProperty(wrapper, "clientHeight", { value: 300 });
    Object.defineProperty(wrapper, "scrollHeight", { value: bounded ? 5000 : 300 });
    root.replaceWith(wrapper);
    wrapper.append(root);
    return { root, header, wrapper };
  }

  it("keeps no room for a sticky header whose scroll container is not the rows' scroll element", () => {
    const { root, header } = inWrapper(false);
    root.style.setProperty(PROPERTY, "36px");
    const heights: number[] = [];
    const reader = { setStickyHeaderHeight: (h: number) => heights.push(h) };
    // The row virtualizer scrolls the rows with the page.
    watchStickyHeader(root, header, reader, window);
    // Without virtualization the rows scroll with the nearest ancestor that
    // scrolls vertically: the page too, the wrapper does not overflow.
    watchStickyHeader(root, header, reader, null);
    expect(root.style.getPropertyValue(PROPERTY)).toBe("");
    expect(heights).toEqual([0, 0]);
  });

  it("counts a sticky header whose scroll container scrolls the rows", () => {
    const named = inWrapper(false);
    const heights: number[] = [];
    const reader = { setStickyHeaderHeight: (h: number) => heights.push(h) };
    // The wrapper is the rows' scroll element (named, or scrolling both ways).
    watchStickyHeader(named.root, named.header, reader, named.wrapper).stop();
    named.wrapper.remove();
    // Without virtualization: a bounded box that overflows scrolls the rows.
    const box = inWrapper(true);
    watchStickyHeader(box.root, box.header, reader, null).stop();
    expect(heights).toEqual([36, 36]);
  });

  it("keeps no room for a header that scrolls away", () => {
    const { root, header } = level("static");
    root.style.setProperty(PROPERTY, "36px");
    const heights: number[] = [];
    watchStickyHeader(root, header, {
      setStickyHeaderHeight: (h) => heights.push(h),
    });
    expect(root.style.getPropertyValue(PROPERTY)).toBe("");
    expect(heights).toEqual([0]);
  });
});
