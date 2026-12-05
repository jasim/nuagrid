// @vitest-environment happy-dom
//
// What a boolean cell draws: `true` a check, `false` a cross, a cleared value
// (`null`, `undefined`, `""`, as the core counts empty) nothing, and any
// other value its text.

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { makeRowId, rootPath } from "../../core/types/identity";
import { boolean } from "../columns";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

async function drawn(value: unknown): Promise<string> {
  const column = boolean({ id: "done", name: "Done" });
  const columns = { done: value };
  const cell: ReactNode = column.renderCell({
    value,
    column,
    path: rootPath("tasks"),
    row: {
      kind: "data",
      id: makeRowId(rootPath("tasks"), "1"),
      rowSelectable: true,
      columns,
      source: { rowKey: "1", levelName: "tasks", columns },
    },
    activation: null,
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(cell));
  const icon = container.querySelector("[data-value]");
  const out = icon
    ? `icon ${icon.getAttribute("data-value")}`
    : container.textContent === ""
      ? "blank"
      : `text ${container.textContent}`;
  await act(async () => root.unmount());
  return out;
}

it("a boolean cell draws true and false as icons, a cleared value blank and other values as text", async () => {
  const out: string[] = [];
  for (const value of [true, false, null, undefined, "", 1, "t"]) {
    out.push(await drawn(value));
  }
  expect(out).toEqual([
    "icon true",
    "icon false",
    "blank",
    "blank",
    "blank",
    "text 1",
    "text t",
  ]);
});
