// @vitest-environment happy-dom

// Retry on a level's error band starts a fetch, which swaps the band for the
// loading band or none, so the focused Retry button leaves the page. Focus
// then moves to that level's grid; a child level that has never loaded has
// no grid yet, so focus moves to its parent row's level. Focus elsewhere
// stays put. Bug row 09 of the property-testing plan (git history), owner
// question 14a.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { columnPreset } from "../../column-preset";
import type {
  AdapterLevel,
  FetchAnswer,
  RuntimeLevelDataSource,
} from "../data-sources/types";
import { createGridRuntime } from "../runtime/runtime";
import { syncGridDataSource } from "../sync/level";
import { childPath, rootPath, type GridPath } from "../types/identity";
import type { TreeNode } from "../types/level-row";
import type { ColumnSchema, GridSchema } from "../types/schema";
import { GridLevel, type GridLevelChrome } from "./GridLevel";
import { GridRuntimeProvider } from "./GridRuntimeProvider";
import { defaultGridLevelChrome } from "./default-grid-level-chrome";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { container: HTMLDivElement; root: Root } | null = null;
let outside: HTMLInputElement | null = null;

afterEach(async () => {
  outside?.remove();
  outside = null;
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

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

const journals = rootPath("journals");
const linesOf = (j: string) => childPath(journals, j, "lines");

const journalRows: TreeNode[] = [
  { rowKey: "J1", levelName: "journals", columns: { name: "J1" } },
];
const lineRows: TreeNode[] = [
  { rowKey: "J1-1", levelName: "lines", columns: { name: "J1 line" } },
];
const failure = new Error("connection refused");

// Lets every promise the test settled be handled, and the grid publish.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type Start = "ready" | "initialError" | "refreshError";

// A level whose fetches the test answers. `begin` brings it to its start
// state: its first fetch fails (`initialError`), or lands, and for
// `refreshError` a refetch then fails. Retry (`refetch`) sends a fetch, which
// moves the level to its loading phase, as a real source does when the fetch
// starts.
function controlledLevel(rows: readonly TreeNode[], start: Start) {
  const pending: {
    resolve: (answer: FetchAnswer) => void;
    reject: (error: Error) => void;
  }[] = [];
  const level = (): AdapterLevel => ({
    fetch: () => ({
      request: {},
      answer: new Promise<FetchAnswer>((resolve, reject) =>
        pending.push({ resolve, reject }),
      ),
    }),
  });
  let data: RuntimeLevelDataSource | undefined;
  return {
    level,
    async begin(source: RuntimeLevelDataSource) {
      data = source;
      if (start === "initialError") pending.shift()!.reject(failure);
      else pending.shift()!.resolve({ nodes: rows });
      await settle();
      if (start === "refreshError") {
        void source.query!.refetch!();
        pending.shift()!.reject(failure);
        await settle();
      }
      expect(source.state().status).toBe(start);
    },
    // Answers the fetch that is out with the level's rows.
    async answer() {
      pending.shift()!.resolve({ nodes: rows });
      await settle();
      expect(data!.state().status).toBe("ready");
    },
    // A fetch the level answers, which publishes it again.
    async refresh() {
      void data!.query!.refetch!();
      await this.answer();
    },
  };
}

type Controlled = ReturnType<typeof controlledLevel>;

async function journalsRuntime(
  root: Controlled,
  child: Controlled = controlledLevel(lineRows, "ready"),
) {
  const dataSource = syncGridDataSource({
    rootPath: journals,
    level: (path) => (path === journals ? root.level() : child.level()),
    canHaveChildRows: () => true,
  });
  const runtime = createGridRuntime({ schema, dataSource });
  await root.begin(runtime.root.data);
  if (runtime.root.data.state().status !== "initialError") {
    await child.begin(runtime.level(linesOf("J1")).data);
  }
  return runtime;
}

async function mount(
  runtime: Awaited<ReturnType<typeof journalsRuntime>>,
  chrome: GridLevelChrome,
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(GridRuntimeProvider, {
        runtime,
        children: createElement(GridLevel, {
          path: journals,
          presentation: "tabular",
          chrome,
        }),
      }),
    );
  });
  mounted = { container, root };
}

function retryButton(path: GridPath): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>(
    `[data-grid-part="level-status"][data-grid-path="${path}"] [data-grid-part="level-status-retry"]`,
  );
  if (!el) throw new Error(`no Retry for ${path}`);
  return el;
}

async function clickRetry(path: GridPath) {
  const button = retryButton(path);
  // A click focuses the button in a browser; happy-dom does not.
  button.focus();
  expect(document.activeElement).toBe(button);
  await act(async () => button.click());
}

// The grid path of the focused grid root, `<body>`, or the element's id.
function focused(): string | null {
  const a = document.activeElement;
  if (!a || a === document.body) return "<body>";
  if (a.getAttribute("data-grid-part") === "root") {
    return a.getAttribute("data-grid-path");
  }
  return a.id || a.tagName;
}

// Status chrome an app supplies. Its Retry calls `ctx.retry`; with `keep`,
// the button stays on the page through the fetch.
function appChrome(keep: boolean): GridLevelChrome {
  return {
    renderStatus: ({ path, state, retry }) =>
      keep || state.status === "initialError" || state.status === "refreshError"
        ? createElement(
            "div",
            { "data-grid-part": "level-status", "data-grid-path": path },
            createElement(
              "button",
              {
                type: "button",
                "data-grid-part": "level-status-retry",
                onClick: () => void retry?.(),
              },
              "Try again",
            ),
          )
        : null,
  };
}

const chromes: [string, GridLevelChrome][] = [
  ["core chrome", defaultGridLevelChrome],
  ["column-preset chrome", columnPreset.chrome()],
  ["app renderStatus calling ctx.retry", appChrome(false)],
];

describe.each(chromes)("Retry on a level's error band (%s)", (_, chrome) => {
  it("focuses the root level's grid after an initial error", async () => {
    const root = controlledLevel(journalRows, "initialError");
    await mount(await journalsRuntime(root), chrome);

    await clickRetry(journals);
    expect(focused()).toBe(journals);

    await act(async () => root.answer());
    expect(focused()).toBe(journals);
  });

  it("focuses the level's grid after a refresh error", async () => {
    const root = controlledLevel(journalRows, "refreshError");
    await mount(await journalsRuntime(root), chrome);

    await clickRetry(journals);
    expect(focused()).toBe(journals);

    await act(async () => root.answer());
    expect(focused()).toBe(journals);
  });

  it("focuses a loaded child level's own grid after its refresh error", async () => {
    const root = controlledLevel(journalRows, "ready");
    const child = controlledLevel(lineRows, "refreshError");
    await mount(await journalsRuntime(root, child), chrome);

    await clickRetry(linesOf("J1"));
    expect(focused()).toBe(linesOf("J1"));
  });

  it("focuses the parent row's level when the child level has never loaded", async () => {
    const root = controlledLevel(journalRows, "ready");
    const child = controlledLevel(lineRows, "initialError");
    await mount(await journalsRuntime(root, child), chrome);

    await clickRetry(linesOf("J1"));
    expect(focused()).toBe(journals);

    // Focus stays on the parent level when the child level loads.
    await act(async () => child.answer());
    expect(focused()).toBe(journals);
  });

  it("leaves focus outside the grid when the band leaves without it", async () => {
    const root = controlledLevel(journalRows, "refreshError");
    const runtime = await journalsRuntime(root);
    await mount(runtime, chrome);
    outside = document.createElement("input");
    outside.id = "outside";
    document.body.appendChild(outside);
    outside.focus();

    // A retry made from outside the band, such as a toolbar's refresh.
    await act(async () => {
      void runtime.root.data.query!.refetch!();
    });
    expect(runtime.root.data.state().status).toBe("refreshing");
    expect(focused()).toBe("outside");
  });
});

describe("ctx.retry from a control that stays on the page", () => {
  it("leaves focus on the control", async () => {
    const root = controlledLevel(journalRows, "refreshError");
    await mount(await journalsRuntime(root), appChrome(true));
    const button = retryButton(journals);

    await clickRetry(journals);
    expect(document.activeElement).toBe(button);

    await act(async () => root.answer());
    expect(document.activeElement).toBe(button);
  });

  it("keeps its identity across re-renders", async () => {
    const root = controlledLevel(journalRows, "refreshError");
    const seen: unknown[] = [];
    const keep = appChrome(true);
    const chrome: GridLevelChrome = {
      renderStatus: (ctx) => {
        if (ctx.path === journals) seen.push(ctx.retry);
        return keep.renderStatus!(ctx);
      },
    };
    await mount(await journalsRuntime(root), chrome);
    await act(async () => root.refresh());

    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(typeof seen[0]).toBe("function");
    for (const retry of seen) expect(retry).toBe(seen[0]);
  });

  it("does not move focus when the control leaves after its fetch settled", async () => {
    const root = controlledLevel(journalRows, "refreshError");
    // The app's Retry stays on the page until `hidden` is set, then leaves
    // on the level's next render for a reason of its own.
    let hidden = false;
    const keep = appChrome(true);
    const chrome: GridLevelChrome = {
      renderStatus: (ctx) => (hidden ? null : keep.renderStatus!(ctx)),
    };
    await mount(await journalsRuntime(root), chrome);
    const button = retryButton(journals);

    await clickRetry(journals);
    await act(async () => root.answer());
    expect(document.activeElement).toBe(button);
    // The fetch has settled; give the grid the task it waits before dropping
    // its record of the control.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    button.blur();
    expect(focused()).toBe("<body>");
    hidden = true;
    await act(async () => root.refresh());
    expect(button.isConnected).toBe(false);
    expect(focused()).toBe("<body>");
  });
});
