// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { RowId } from "../../types/identity";
import { writeLevelAriaRows } from "./aria-rows";

function el(html: string): HTMLElement {
  const box = document.createElement("div");
  box.innerHTML = html;
  return box.firstElementChild as HTMLElement;
}

describe("writeLevelAriaRows", () => {
  it("numbers header rows first, then mounted rows by display index", () => {
    const gridRoot = el(`
      <div>
        <div data-grid-part="header"><div role="row"></div><div role="row"></div></div>
        <div data-grid-part="body">
          <div data-grid-part="spacer"></div>
          <div data-grid-part="row" data-row-id="b"></div>
          <div data-grid-part="row" data-row-id="c"></div>
        </div>
      </div>`);
    const header = gridRoot.children[0];
    const body = gridRoot.children[1] as HTMLElement;
    const order = ["a", "b", "c", "d"] as RowId[];
    writeLevelAriaRows({
      gridRoot,
      headerRows: Array.from(header.children),
      body,
      rows: {
        indexOf: (id) => {
          const i = order.indexOf(id);
          return i < 0 ? undefined : i;
        },
        rowCount: () => order.length,
      },
    });
    expect(Array.from(header.children).map((r) => r.getAttribute("aria-rowindex"))).toEqual(["1", "2"]);
    expect(
      Array.from(body.querySelectorAll('[data-grid-part="row"]')).map((r) =>
        r.getAttribute("aria-rowindex"),
      ),
    ).toEqual(["4", "5"]);
    expect(gridRoot.getAttribute("aria-rowcount")).toBe("6");
  });
});
