// @vitest-environment happy-dom
//
// Row grouping drawn with the column preset: group rows with their caret,
// label, count and aggregate; the treegrid roles; the caret toggling the
// group; the header menu's grouping verbs; and the preset's per-kind group
// defaults.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../core/data-sources/memory/in-memory-grid-source";
import { createGridRuntime, type GridRuntime } from "../core/runtime/runtime";
import { CELL_EDITING_GRID } from "../core/types/interaction";
import { rootPath } from "../core/types/identity";
import type { GridSchema } from "../core/types/schema";
import { GridLevel } from "../core/react/GridLevel";
import { GridRuntimeProvider } from "../core/react/GridRuntimeProvider";
import { chrome } from "./header/chrome";
import {
  boolean,
  currency,
  date,
  identifier,
  number,
  select,
  text,
  timestamp,
} from "./columns";
import { setDisplayTimeZone } from "./display-zone";
import { parseTimeZone } from "./temporal";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { container: HTMLDivElement; root: Root } | null = null;

afterEach(async () => {
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

const schema = {
  rootLevel: "issues",
  levels: {
    issues: {
      name: "issues",
      rowHeaderColumn: "none",
      columns: [
        text({ id: "title", name: "Title" }),
        select({
          id: "status",
          name: "Status",
          options: [
            { value: "open", label: "Open" },
            { value: "done", label: "Done" },
          ],
        }),
        number({ id: "hours", name: "Hours", aggregate: "sum" }),
      ],
      options: {},
      childLevels: [],
    },
  },
} as GridSchema;

async function render(): Promise<{ runtime: GridRuntime; level: HTMLElement }> {
  const runtime = createGridRuntime({
    schema,
    interaction: CELL_EDITING_GRID,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: [
        { rowKey: "1", levelName: "issues", columns: { title: "Login", status: "open", hours: 3 } },
        { rowKey: "2", levelName: "issues", columns: { title: "Logout", status: "done", hours: 1 } },
        { rowKey: "3", levelName: "issues", columns: { title: "Search", status: "open", hours: 5 } },
      ],
      levels: {
        issues: {
          sortMode: "client",
          filterMode: "none",
          paginationMode: "none",
          groupMode: "client",
          initialGroupBy: ["status"],
        },
      },
    }),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(GridRuntimeProvider, {
        runtime,
        children: createElement(GridLevel, {
          path: rootPath("issues"),
          presentation: "tabular",
          chrome: chrome(),
          virtualization: false,
        }),
      }),
    ),
  );
  mounted = { container, root };
  const level = container.querySelector<HTMLElement>('[data-grid-depth="0"]');
  expect(level).not.toBeNull();
  return { runtime, level: level! };
}

function groupRows(level: HTMLElement): HTMLElement[] {
  return Array.from(
    level.querySelectorAll<HTMLElement>('[data-grid-part="row"][data-row-kind="group"]'),
  );
}

describe("grouped levels with the column preset", () => {
  it("draws each group row with its caret, label, count and aggregate", async () => {
    const { level } = await render();
    expect(level.getAttribute("role")).toBe("treegrid");
    const [done, open] = groupRows(level);
    expect(done.getAttribute("aria-level")).toBe("1");
    expect(done.getAttribute("aria-expanded")).toBe("true");
    expect(done.querySelector('[data-grid-part="group-label"]')?.textContent).toBe(
      "Status: Done",
    );
    expect(open.querySelector('[data-grid-part="group-count"]')?.textContent).toBe("2");
    expect(open.textContent).toContain("8");
    const dataRow = level.querySelector<HTMLElement>('[data-row-kind="data"]')!;
    expect(dataRow.getAttribute("aria-level")).toBe("2");
  });

  it("collapses a group from its caret", async () => {
    const { level } = await render();
    const [, open] = groupRows(level);
    const caret = open.querySelector<HTMLButtonElement>(
      '[data-grid-part="tree-chevron"]',
    )!;
    await act(async () => caret.click());
    expect(groupRows(level)[1].getAttribute("aria-expanded")).toBe("false");
    expect(level.querySelectorAll('[data-row-kind="data"]')).toHaveLength(1);
  });

  it("offers the grouping verbs in a column's header menu", async () => {
    const { runtime, level } = await render();
    const menuButton = (colId: string) =>
      level.querySelector<HTMLButtonElement>(
        `[data-grid-part="header-cell"][data-col-id="${colId}"] [data-grid-part="header-menu-button"]`,
      );
    // A number column is not groupable, but "Ungroup all" applies.
    expect(menuButton("hours")).not.toBeNull();
    await act(async () => menuButton("title")!.click());
    const items = () =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[data-grid-part="header-menu-item"]',
        ),
      );
    expect(items().map((item) => item.textContent)).toEqual([
      "Group by Title",
      "Ungroup all",
    ]);
    await act(async () => items()[0].click());
    expect(runtime.root.data.query?.group?.current()).toEqual([
      "status",
      "title",
    ]);
  });
});

describe("column preset group defaults", () => {
  it("lets text-like columns group and keeps numbers out", () => {
    expect(text({ id: "a", name: "A" }).groupable).toBe(true);
    expect(boolean({ id: "a", name: "A" }).groupable).toBe(true);
    expect(date({ id: "a", name: "A" }).groupable).toBe(true);
    expect(number({ id: "a", name: "A" }).groupable).toBe(false);
    expect(currency({ id: "a", name: "A" }).groupable).toBe(false);
    expect(identifier({ id: "a", name: "A" }).groupable).toBe(false);
    expect(number({ id: "a", name: "A", groupable: true }).groupable).toBe(true);
  });

  it("labels a key as the cell writes it", () => {
    const status = select({
      id: "s",
      name: "S",
      options: [{ value: "open", label: "Open" }],
    });
    expect(status.group?.label?.("open")).toBe("Open");
  });

  it("groups dates and timestamps by a calendar unit", () => {
    setDisplayTimeZone(parseTimeZone("Asia/Kolkata"));
    const keyOf = (column: ReturnType<typeof date>, value: unknown) =>
      column.group?.key?.(value);
    expect(keyOf(date({ id: "d", name: "D" }), "2024-02-29")).toBe("2024-02-29");
    expect(keyOf(date({ id: "d", name: "D", groupBy: "month" }), "2024-02-29")).toBe(
      "2024-02",
    );
    expect(
      keyOf(date({ id: "d", name: "D", groupBy: "quarter" }), "2024-08-01"),
    ).toBe("2024-Q3");
    expect(keyOf(date({ id: "d", name: "D", groupBy: "year" }), "2024-08-01")).toBe(
      "2024",
    );
    // 20:00 UTC is the next day in Kolkata.
    expect(
      keyOf(timestamp({ id: "t", name: "T" }), "2024-03-05T20:00:00Z"),
    ).toBe("2024-03-06");
  });

  it("orders a date column's keys as text, in calendar order", () => {
    const compare = date({ id: "d", name: "D", groupBy: "quarter" }).group
      ?.compare;
    expect(compare?.("2024-Q1", "2024-Q3")).toBeLessThan(0);
    expect(compare?.("2025-Q1", "2024-Q3")).toBeGreaterThan(0);
  });

  it("leaves the label and order of a host's own group key to the host", () => {
    const bucket = (value: unknown) => (Number(value) < 10 ? "small" : "large");
    const column = number({
      id: "n",
      name: "N",
      groupable: true,
      group: { key: bucket },
    });
    expect(column.group).toEqual({ key: bucket });
  });
});
