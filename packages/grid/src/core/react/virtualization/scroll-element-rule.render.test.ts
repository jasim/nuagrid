// @vitest-environment happy-dom
//
// The scroll element rule without a name, per axis (scroll-element.ts), and
// which elements a grid listens to under it. The rows follow the nearest
// ancestor that scrolls vertically and overflows (is height-bounded), else
// the window; the columns follow the nearest ancestor that scrolls
// sideways, else the window. A named element is the rows' as given.
//
// happy-dom has no layout, so each test gives the elements the sizes a
// browser would, from `data-size`: "bounded" overflows (content 5,000 px in
// a 300 px box), anything else fits its content. happy-dom also does not
// compute `overflow-y: auto` for an element with only `overflow-x: auto`,
// as CSS does, so the wrappers below set both, as a browser reports them.
// The fixture's scroll-layouts.html shows the same layouts in Chrome.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../../runtime/runtime";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import { rootPath } from "../../types/identity";
import type { GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";
import type { GridVirtualization } from "../column-layout/types";
import { columnScrollParentOf, rowScrollParentOf, scrollTargetOf } from "./scroll-element";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevel: "t",
  levels: {
    t: {
      name: "t",
      rowHeaderColumn: "none",
      columns: [{ id: "n", name: "N", renderCell: ({ value }) => String(value ?? "") }],
      options: {},
      childLevels: [],
    },
  },
};

const WRAPPER = `style="overflow-x: auto; overflow-y: auto"`;
const BOX = `data-size="bounded" ${WRAPPER}`;

// Fake sizes and count scroll listeners per target, for every test.
const saved = {
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight"),
  clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
  elementAdd: Element.prototype.addEventListener,
  elementRemove: Element.prototype.removeEventListener,
  windowAdd: window.addEventListener,
  windowRemove: window.removeEventListener,
};
const scrollListeners = new Map<EventTarget, number>();
const listening = (t: EventTarget) => scrollListeners.get(t) ?? 0;
const containers: HTMLElement[] = [];
let root: Root | null = null;

function counting<F extends (...a: never[]) => unknown>(original: F, delta: number): F {
  return function (this: EventTarget, type: string, ...rest: unknown[]) {
    if (type === "scroll") scrollListeners.set(this, listening(this) + delta);
    return (original as unknown as (...a: unknown[]) => unknown).call(this, type, ...rest);
  } as unknown as F;
}

beforeEach(() => {
  Object.defineProperty(Element.prototype, "scrollHeight", {
    configurable: true,
    get(this: Element) {
      return this.getAttribute("data-size") === "bounded" ? 5000 : 900;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: Element) {
      return this.getAttribute("data-size") === "bounded" ? 300 : 900;
    },
  });
  scrollListeners.clear();
  Element.prototype.addEventListener = counting(saved.elementAdd, 1);
  Element.prototype.removeEventListener = counting(saved.elementRemove, -1);
  window.addEventListener = counting(saved.windowAdd, 1);
  window.removeEventListener = counting(saved.windowRemove, -1);
});

afterEach(async () => {
  if (root) {
    const r = root;
    await act(async () => r.unmount());
    root = null;
  }
  for (const c of containers.splice(0)) c.remove();
  Element.prototype.addEventListener = saved.elementAdd;
  Element.prototype.removeEventListener = saved.elementRemove;
  window.addEventListener = saved.windowAdd;
  window.removeEventListener = saved.windowRemove;
  if (saved.scrollHeight) Object.defineProperty(Element.prototype, "scrollHeight", saved.scrollHeight);
  if (saved.clientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", saved.clientHeight);
});

function layout(html: string) {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  containers.push(container);
  return {
    grid: container.querySelector<HTMLElement>("#grid")!,
    byId: (id: string) => container.querySelector<HTMLElement>(`#${id}`)!,
  };
}

describe("the scroll element rule", () => {
  it("gives a bounded box both axes", () => {
    const { grid, byId } = layout(`<div id="box" ${BOX}><div id="grid"></div></div>`);
    expect(rowScrollParentOf(grid)).toEqual({ target: byId("box"), skipped: [] });
    expect(columnScrollParentOf(grid)).toBe(byId("box"));
  });

  it("gives an unbounded overflow-x wrapper the columns and the page the rows", () => {
    const { grid, byId } = layout(`<div id="wrapper" ${WRAPPER}><div id="grid"></div></div>`);
    expect(rowScrollParentOf(grid)).toEqual({ target: window, skipped: [byId("wrapper")] });
    expect(columnScrollParentOf(grid)).toBe(byId("wrapper"));
  });

  it("passes the wrapper over for the rows, to a bounded box above it", () => {
    const { grid, byId } = layout(
      `<div id="box" ${BOX}><div id="wrapper" ${WRAPPER}><div id="grid"></div></div></div>`,
    );
    expect(rowScrollParentOf(grid)).toEqual({ target: byId("box"), skipped: [byId("wrapper")] });
    expect(columnScrollParentOf(grid)).toBe(byId("wrapper"));
  });

  it("gives the window both axes when no ancestor scrolls", () => {
    const { grid } = layout(`<div><div id="grid"></div></div>`);
    expect(rowScrollParentOf(grid)).toEqual({ target: window, skipped: [] });
    expect(columnScrollParentOf(grid)).toBe(window);
  });

  it("stops the columns' search at a named element", () => {
    const { grid, byId } = layout(
      `<div id="outer" ${WRAPPER}><div id="box" ${BOX}>` +
        `<div id="wrapper" ${WRAPPER}><div id="grid"></div></div>` +
        `</div></div><div id="elsewhere"></div>`,
    );
    // A wrapper between the grid and the named element scrolls the columns.
    expect(columnScrollParentOf(grid, byId("box"))).toBe(byId("wrapper"));
    // Nothing between them scrolls sideways: the named element.
    expect(columnScrollParentOf(byId("wrapper"), byId("box"))).toBe(byId("box"));
    // A named element that does not contain the grid is taken as it is.
    expect(columnScrollParentOf(grid, byId("elsewhere"))).toBe(byId("elsewhere"));
  });
});

describe("a grid under the scroll element rule", () => {
  const runtime = () =>
    createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: inMemoryGridDataSource({
        schema,
        tree: Array.from({ length: 50 }, (_, i) => ({
          rowKey: `r${i}`,
          levelName: "t",
          columns: { n: i },
        })),
        levels: { t: { sortMode: "none", filterMode: "none", paginationMode: "none" } },
      }),
    });

  async function render(
    html: string,
    options?: (byId: (id: string) => HTMLElement) => GridVirtualization,
  ) {
    const { grid, byId } = layout(html);
    const rt = runtime();
    const element = () =>
      createElement(GridRuntimeProvider, {
        runtime: rt,
        children: createElement(GridLevel, {
          path: rootPath("t"),
          presentation: "tabular",
          ...(options ? { virtualization: options(byId) } : {}),
        }),
      });
    const r = createRoot(grid);
    root = r;
    await act(async () => r.render(element()));
    return { byId, rerender: () => act(async () => r.render(element())) };
  }

  it("listens to a bounded box only", async () => {
    const { byId } = await render(`<div id="box" ${BOX}><div id="grid"></div></div>`);
    expect(listening(byId("box"))).toBeGreaterThan(0);
    expect(listening(window)).toBe(0);
  });

  it("listens to the page for rows and to an unbounded wrapper for columns", async () => {
    const { byId } = await render(`<div id="wrapper" ${WRAPPER}><div id="grid"></div></div>`);
    expect(listening(window)).toBeGreaterThan(0);
    expect(listening(byId("wrapper"))).toBeGreaterThan(0);
  });

  it("listens to the window only when no ancestor scrolls", async () => {
    const { byId } = await render(`<div id="outer"><div id="grid"></div></div>`);
    expect(listening(window)).toBeGreaterThan(0);
    expect(listening(byId("outer"))).toBe(0);
  });

  it("takes a named element as given, bounded or not", async () => {
    const { byId } = await render(
      `<div id="wrapper" ${WRAPPER}><div id="grid"></div></div>`,
      (byId) => ({ scrollElement: byId("wrapper") }),
    );
    expect(listening(byId("wrapper"))).toBeGreaterThan(0);
    expect(listening(window)).toBe(0);
  });

  it("listens to <body> when an app shell makes body scroll itself", async () => {
    // html { overflow: hidden } body { overflow: auto; height: 100% }: body
    // has its own scroll box, `window.scrollY` stays 0 and the scroll events
    // fire on body. Both axes must follow body, not the window.
    const html = document.documentElement;
    const body = document.body;
    html.style.overflowX = "hidden";
    html.style.overflowY = "hidden";
    body.style.overflowX = "auto";
    body.style.overflowY = "auto";
    body.setAttribute("data-size", "bounded");
    try {
      expect(scrollTargetOf(body)).toBe(body);
      expect(scrollTargetOf(html)).toBe(window);
      await render(`<div id="outer"><div id="grid"></div></div>`);
      expect(listening(body)).toBeGreaterThan(0);
      expect(listening(window)).toBe(0);
    } finally {
      html.style.overflowX = "";
      html.style.overflowY = "";
      body.style.overflowX = "";
      body.style.overflowY = "";
      body.removeAttribute("data-size");
    }
    // With html's overflow visible, body's overflow scrolls the viewport.
    expect(scrollTargetOf(body)).toBe(window);
  });

  it("moves the rows to a box it passed over once the grid overflows it", async () => {
    const { byId, rerender } = await render(
      `<div id="box" ${WRAPPER}><div id="grid"></div></div>`,
    );
    // The box fits the grid: the rows follow the window, the columns the box.
    expect(listening(window)).toBeGreaterThan(0);
    expect(listening(byId("box"))).toBeGreaterThan(0);
    // The grid grows past the box (more rows arrived); the next commit
    // checks the box again.
    byId("box").setAttribute("data-size", "bounded");
    await rerender();
    expect(listening(byId("box"))).toBeGreaterThan(0);
    expect(listening(window)).toBe(0);
  });
});
