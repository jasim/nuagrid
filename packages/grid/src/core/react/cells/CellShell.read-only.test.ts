// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryGridDataSource } from "../../data-sources/memory/in-memory-grid-source";
import { createGridRuntime } from "../../runtime/runtime";
import { makeRowId, rootPath } from "../../types/identity";
import type { CellEditor, GridSchema } from "../../types/schema";
import { GridLevel } from "../GridLevel";
import { GridRuntimeProvider } from "../GridRuntimeProvider";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const path = rootPath("items");
const editor: CellEditor = () => null;

let mounted: { container: HTMLDivElement; root: Root } | null = null;

afterEach(async () => {
  if (!mounted) return;
  const { root, container } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

async function renderItems(): Promise<HTMLElement> {
  const schema: GridSchema = {
    rootLevel: "items",
    levels: {
      items: {
        name: "items",
        rowHeaderColumn: "none",
        columns: [
          {
            id: "name",
            name: "Name",
            renderCell: ({ value }) => String(value ?? ""),
          },
          {
            id: "qty",
            name: "Qty",
            renderCell: ({ value }) => String(value ?? ""),
            edit: { editor, startsOn: ["enter", "type"] },
          },
        ],
        options: {},
        childLevels: [],
      },
    },
  };
  const runtime = createGridRuntime({
    schema,
    dataSource: inMemoryGridDataSource({
      schema,
      tree: [
        { rowKey: "1", levelName: "items", columns: { name: "Bolt", qty: 4 } },
      ],
      levels: {
        items: {
          sortMode: "none",
          filterMode: "none",
          paginationMode: "none",
          footerRows: [{ rowKey: "total", columns: { name: "Total", qty: 4 } }],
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
          virtualization: false,
          path,
          presentation: "tabular",
        }),
      }),
    ),
  );
  mounted = { container, root };
  return container;
}

function readOnly(
  container: HTMLElement,
  rowSelector: string,
  colId: string,
): string | null {
  const row = container.querySelector(rowSelector);
  if (!row) throw new Error(`no row ${rowSelector}`);
  const cell = [...row.querySelectorAll('[data-grid-part="cell"]')].find(
    (el) => el.getAttribute("data-col-id") === colId,
  );
  if (!cell) throw new Error(`no cell ${colId} in ${rowSelector}`);
  return cell.getAttribute("aria-readonly");
}

describe("CellShell aria-readonly", () => {
  it("marks cells of a column without an editor", async () => {
    const container = await renderItems();
    const dataRow = `[data-row-id="${makeRowId(path, "1")}"]`;
    expect(readOnly(container, dataRow, "name")).toBe("true");
    expect(readOnly(container, dataRow, "qty")).toBeNull();
  });

  it("marks every cell of a row that cannot take writes", async () => {
    const container = await renderItems();
    const footer = '[data-row-kind="footer"]';
    expect(readOnly(container, footer, "qty")).toBe("true");
  });
});
