// @vitest-environment happy-dom
//
// A child level whose path unregisters and registers again gets a new
// controller. The row virtualizer watches each level's controller, from the
// level's first commit until its path unregisters: for an editor or a range
// (the level's parent row stays mounted), and for queued scrolls (the row is
// revealed as soon as the effect is queued). It must watch the reborn
// level's new controller, not the dead one it subscribed to first.
//
// happy-dom has no layout: the scroll box gets a browser's sizes (below);
// rows keep the 33 px estimate.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GridDataSource } from "../../data-sources/types";
import { syncGridDataSource } from "../../sync/level";
import { createGridRuntime } from "../../runtime/runtime";
import { controllerFor } from "../../runtime/runtime-controls";
import {
  childPath,
  decomposePath,
  makeRowId,
  rootPath,
  type GridPath,
} from "../../types/identity";
import { CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION } from "../../types/interaction";
import type { TreeNode } from "../../types/level-row";
import type { ColumnSchema, GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const nameColumn: ColumnSchema = {
  id: "name",
  name: "Name",
  renderCell: ({ value }) => String(value ?? ""),
};

const schema: GridSchema = {
  rootLevel: "journals",
  levels: {
    journals: {
      name: "journals",
      rowHeaderColumn: "none",
      columns: [nameColumn],
      options: {},
      childLevels: ["lines"],
      defaultExpanded: true,
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      columns: [nameColumn],
      options: {},
      childLevels: [],
    },
  },
};

const ROWS = 60;
const VIEWPORT = 300;
// The journal whose child level goes away and comes back.
const KEY = "J40";

// Journals whose `lineCount` column says whether their source has lines;
// only KEY has any.
function journals(lineCount: number): TreeNode[] {
  return Array.from({ length: ROWS }, (_, i) => ({
    rowKey: `J${i}`,
    levelName: "journals",
    columns: { name: `J${i}`, lineCount: `J${i}` === KEY ? lineCount : 0 },
  }));
}

// The journals' rows change when the test publishes them: the adapter says
// so, and the grid fetches them again.
function journalsDataSource() {
  let lineCount = 1;
  let rowsChanged: ((path: GridPath) => void) | undefined;
  const dataSource: GridDataSource = syncGridDataSource({
    rootPath: journalsPath,
    level: (path) => {
      if (path === journalsPath) {
        return {
          fetch: () => ({ request: {}, answer: { nodes: journals(lineCount) } }),
        };
      }
      const parentRowKey = decomposePath(path).edges.at(-1)!.rowKey;
      const lines: TreeNode[] = [
        {
          rowKey: `${parentRowKey}-1`,
          levelName: "lines",
          columns: { name: `${parentRowKey} line` },
        },
      ];
      return { fetch: () => ({ request: {}, answer: { nodes: lines } }) };
    },
    canHaveChildRows: (_path, node) => (node.columns.lineCount as number) > 0,
    onRowsChanged: (notify) => {
      rowsChanged = notify;
      return () => {
        rowsChanged = undefined;
      };
    },
  });
  return {
    dataSource,
    publish(next: number) {
      lineCount = next;
      rowsChanged?.(journalsPath);
    },
  };
}

const saved = {
  clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight"),
  rect: Element.prototype.getBoundingClientRect,
};
let mounted: { root: Root; container: HTMLElement } | null = null;

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: Element) {
      return this.id === "box" ? VIEWPORT : 0;
    },
  });
  Object.defineProperty(Element.prototype, "scrollHeight", {
    configurable: true,
    get(this: Element) {
      return this.id === "box" ? 100_000 : 0;
    },
  });
  // Everything in the box moves up as it scrolls, so the grid's origin
  // stays 0.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = this.closest("#box");
    const top = box && box !== this ? -box.scrollTop : 0;
    return new DOMRect(0, top, 0, 0);
  };
});

afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted;
    await act(async () => root.unmount());
    container.remove();
    mounted = null;
  }
  if (saved.clientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", saved.clientHeight);
  if (saved.scrollHeight) Object.defineProperty(Element.prototype, "scrollHeight", saved.scrollHeight);
  Element.prototype.getBoundingClientRect = saved.rect;
});

const journalsPath = rootPath("journals");

function childGridMounted(path: string): boolean {
  return !!document.querySelector(
    `[data-grid-part="root"][data-grid-path="${path}"]`,
  );
}

function rootRowMounted(key: string): boolean {
  return !!document.querySelector(
    `[data-grid-path="${journalsPath}"] > [data-grid-part="body"] > [data-grid-part="row"][data-row-id="${makeRowId(journalsPath, key)}"]`,
  );
}

describe("a child level that unregisters and registers again", () => {
  it("reveals a row the reborn level queues a scroll to", async () => {
    const source = journalsDataSource();
    const runtime = createGridRuntime({
      schema,
      interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
      dataSource: source.dataSource,
    });
    const container = document.createElement("div");
    container.innerHTML = `<div id="box" style="overflow-y: auto"><div id="grid"></div></div>`;
    document.body.append(container);
    const box = container.querySelector<HTMLElement>("#box")!;
    const root = createRoot(container.querySelector("#grid")!);
    mounted = { root, container };
    await act(async () =>
      root.render(
        createElement(GridRuntimeProvider, {
          runtime,
          children: createElement(GridLevel, {
            path: journalsPath,
            presentation: "tabular",
            virtualization: { scrollElement: box },
          }),
        }),
      ),
    );
    const scrollTo = async (top: number) => {
      await act(async () => {
        box.scrollTop = top;
        box.dispatchEvent(new Event("scroll"));
      });
      await act(async () => {});
    };
    const lines = childPath(journalsPath, KEY, "lines");

    // Bring KEY's child level into view, so it commits and is watched.
    await scrollTo(38 * 33);
    expect(rootRowMounted(KEY)).toBe(true);
    expect(childGridMounted(lines)).toBe(true);

    // The level goes away and comes back with a new controller.
    await act(async () => source.publish(0));
    expect(childGridMounted(lines)).toBe(false);
    await act(async () => source.publish(1));
    expect(childGridMounted(lines)).toBe(true);

    // Scrolled to the top, the reborn level unmounts with its parent row.
    // A reveal it queues now reaches the virtualizer only through the watch
    // on its controller: no EffectRunner of the level is mounted to run it.
    await scrollTo(0);
    expect(rootRowMounted(KEY)).toBe(false);
    await act(async () => {
      controllerFor(runtime, lines).revealRow(makeRowId(lines, `${KEY}-1`));
    });
    await act(async () => {});
    expect(box.scrollTop).toBeGreaterThan(0);
    expect(rootRowMounted(KEY)).toBe(true);
  });
});
