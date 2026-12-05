// The bench page's parameters, read once from the URL. Unknown or malformed
// values fall back to their defaults.
//
// | Parameter   | Values                                                        | Default |
// | ----------- | ------------------------------------------------------------- | ------- |
// | `dataset`   | `flat`, `tree-mixed`, `nested`, `wide`, `nested-wide`,        | `flat`  |
// |             | `expand` (one collapsed row with `children` children),        |         |
// |             | `cells` (flat, sized to about `cells` cells)                  |         |
// | `rows`      | Row count (nodes for trees and nested), up to 2,000,000        | `1000`  |
// | `cols`      | Data columns for `wide`, and for the child level of           | `200`   |
// |             | `nested-wide`, up to 20,000                                   |         |
// | `children`  | Children of the collapsed row (`expand`)                      | `1000`  |
// | `cells`     | Target cell count (`cells`)                                   | `1000`  |
// | `seed`      | Integer                                                       | `1`     |
// | `plain`     | `1`: cells render their value as plain text, no preset chrome | `0`     |
// | `noRange`   | `1`: range marks (selected cell backgrounds) not drawn         | `0`     |
// | `noBorders` | `1`: no borders on rows, cells or headers                     | `0`     |
// | `noRowBg`   | `1`: no row or row-header backgrounds                          | `0`     |
// | `noRowHeader` | `1`: no row-header checkbox column (the `CELL_EDITING_GRID`  | `0`     |
// |             | preset, which stores no row selection)                        |         |
// | `staticInputs` | `1`: the checkbox's hidden native input is `position:     | `0`     |
// |             | absolute` instead of `fixed` (page CSS)                       |         |
// | `container` | `1`: the grid sits in a fixed-height scroll container instead | `0`     |
// |             | of the page scrolling                                         |         |
// | `virtualize` | `0`: `virtualization={false}`, every row and column rendered. | `1`     |
// |             | Otherwise the grid virtualizes (its default), with the scroll  |         |
// |             | container (`container=1`) or the window as scroller. `1` is   |         |
// |             | still accepted                                                |         |
// | `frozen`    | Every level's `frozenColumns` (omitted when not given)        | none    |
//
// The bench raises the property fixture's MAX_ROWS (20,000) to 2,000,000 for
// this page only: finding where the grid falls over is part of the job.

export const DATASETS = [
  "flat",
  "tree-mixed",
  "nested",
  "wide",
  "nested-wide",
  "expand",
  "cells",
] as const;
export type DatasetKind = (typeof DATASETS)[number];

export const MAX_ROWS = 2_000_000;
export const MAX_COLS = 20_000;

export type BenchParams = {
  readonly dataset: DatasetKind;
  readonly rows: number;
  readonly cols: number;
  readonly children: number;
  readonly cells: number;
  readonly seed: number;
  readonly plain: boolean;
  readonly noRange: boolean;
  readonly noBorders: boolean;
  readonly noRowBg: boolean;
  readonly noRowHeader: boolean;
  readonly staticInputs: boolean;
  readonly container: boolean;
  readonly virtualize: boolean;
  readonly frozen: number | undefined;
};

export function readParams(search: string): BenchParams {
  const p = new URLSearchParams(search);
  const datasetParam = p.get("dataset") ?? "";
  const dataset: DatasetKind = (DATASETS as readonly string[]).includes(datasetParam)
    ? (datasetParam as DatasetKind)
    : "flat";
  return {
    dataset,
    rows: clampInt(p.get("rows"), 1000, 0, MAX_ROWS),
    cols: clampInt(p.get("cols"), 200, 1, MAX_COLS),
    children: clampInt(p.get("children"), 1000, 0, MAX_ROWS),
    cells: clampInt(p.get("cells"), 1000, 1, MAX_ROWS),
    seed: clampInt(p.get("seed"), 1, -2147483648, 2147483647),
    plain: p.get("plain") === "1",
    noRange: p.get("noRange") === "1",
    noBorders: p.get("noBorders") === "1",
    noRowBg: p.get("noRowBg") === "1",
    noRowHeader: p.get("noRowHeader") === "1",
    staticInputs: p.get("staticInputs") === "1",
    container: p.get("container") === "1",
    // On unless `virtualize=0`, as in the grid. `virtualize=1`
    // is still accepted.
    virtualize: p.get("virtualize") !== "0",
    frozen: p.has("frozen") ? clampInt(p.get("frozen"), 0, 0, 50) : undefined,
  };
}

function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || !/^-?\d+$/.test(raw.trim())) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}
