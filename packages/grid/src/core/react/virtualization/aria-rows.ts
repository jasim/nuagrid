// The ARIA row attributes of a virtualized level: `aria-rowcount` on the
// level root, `aria-rowindex` on each header row and each mounted body row.
// They are written here and nowhere else, after each commit of the level's
// body (`RowVirtualizer.afterCommit`). Without virtualization every row is in
// the DOM and the grid sets none of them.
//
// Why the DOM and not React props. A row's index is its display index, and
// passing it to `GridRow` as a prop re-renders every mounted row whose index
// moved. Measured (c2-consolidate, happy-dom, 400 rows, 38 mounted): a row
// inserted at the top rendered 38 rows with the prop, 1 with these writes.
// The header rows come from the chrome, so the body does not render them,
// and their count is only known from the DOM.

import type { RowId } from "../../types/identity";

/** One level's rows, as the geometry model has them. */
export type LevelRowIndex = {
  indexOf(rowId: RowId): number | undefined;
  rowCount(): number;
};

/**
 * Writes the level's ARIA row attributes. Header rows come first (1 to h),
 * then the body rows by display index (h + index + 1); the count is h plus
 * every row of the level, mounted or not. Unchanged values are not written.
 */
export function writeLevelAriaRows(args: {
  gridRoot: HTMLElement;
  headerRows: readonly Element[];
  body: HTMLElement;
  rows: LevelRowIndex | null;
}): void {
  const { gridRoot, headerRows, body, rows } = args;
  const h = headerRows.length;
  if (rows) {
    for (const child of Array.from(body.children)) {
      if (child.getAttribute("data-grid-part") !== "row") continue;
      const rowId = child.getAttribute("data-row-id") as RowId | null;
      const index = rowId ? rows.indexOf(rowId) : undefined;
      if (index !== undefined) setIfChanged(child, "aria-rowindex", String(h + index + 1));
    }
  }
  headerRows.forEach((row, i) => setIfChanged(row, "aria-rowindex", String(i + 1)));
  setIfChanged(gridRoot, "aria-rowcount", String(h + (rows?.rowCount() ?? 0)));
}

function setIfChanged(el: Element, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}
