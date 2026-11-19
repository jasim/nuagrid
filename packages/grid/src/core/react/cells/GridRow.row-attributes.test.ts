// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../../runtime/runtime";
import { makeRowId, rootPath } from "../../types/identity";
import type { FooterRow, TreeNode } from "../../types/level-row";
import type { GridSchema, LevelSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const path = rootPath("invoices");

const nodes: TreeNode[] = [
  { rowKey: "1", levelName: "invoices", columns: { status: "overdue" } },
  { rowKey: "2", levelName: "invoices", columns: { status: "paid" } },
  { rowKey: "3", levelName: "invoices", columns: {} },
];
const footerRows: readonly FooterRow[] = [
  { rowKey: "total", columns: { status: "Total" } },
];

let mounted: { container: HTMLDivElement; root: Root } | null = null;

afterEach(async () => {
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

async function renderInvoices(
  rowAttributes: LevelSchema["rowAttributes"],
): Promise<HTMLElement> {
  const schema: GridSchema = {
    rootLevel: "invoices",
    levels: {
      invoices: {
        name: "invoices",
        rowHeaderColumn: "none",
        columns: [
          {
            id: "status",
            name: "Status",
            renderCell: ({ value }) => String(value ?? ""),
          },
        ],
        options: {},
        childLevels: [],
        rowAttributes,
      },
    },
  };
  const runtime = createGridRuntime({
    schema,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: nodes,
      levels: {
        invoices: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
          footerRows,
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
        children: createElement(GridLevel, { path, presentation: "tabular" }),
      }),
    ),
  );
  mounted = { container, root };
  return container;
}

function row(container: HTMLElement, rowKey: string): HTMLElement {
  const el = container.querySelector(
    `[data-row-id="${makeRowId(path, rowKey)}"]`,
  );
  if (!(el instanceof HTMLElement)) throw new Error(`no row ${rowKey}`);
  return el;
}

describe("LevelSchema.rowAttributes", () => {
  it("renders data-row facts under data-app- and skips undefined values", async () => {
    const container = await renderInvoices((r) => ({
      status: r.columns.status as string | undefined,
      "row-kind": "host",
    }));

    expect(row(container, "1").getAttribute("data-app-status")).toBe("overdue");
    expect(row(container, "2").getAttribute("data-app-status")).toBe("paid");
    expect(row(container, "3").hasAttribute("data-app-status")).toBe(false);
    // A host key named like a grid attribute cannot replace it.
    expect(row(container, "1").getAttribute("data-row-kind")).toBe("data");
    expect(row(container, "1").getAttribute("data-app-row-kind")).toBe("host");
  });

  it("is not called for footer rows", async () => {
    const seen: string[] = [];
    const container = await renderInvoices((r) => {
      seen.push(r.kind);
      return {};
    });
    expect(
      container.querySelectorAll('[data-row-kind="footer"]').length,
    ).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(["data"]));
  });

  it("throws for a key that is not a valid attribute name", async () => {
    await expect(
      renderInvoices(() => ({ "is overdue": "yes" })),
    ).rejects.toThrow(/key "is overdue" must use lowercase letters/);
  });
});
