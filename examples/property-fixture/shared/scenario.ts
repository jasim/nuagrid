// The parts of the scenario URL that both the test page (src/params.ts) and
// the spec readers must read the same way: the shape and the shape lists,
// the data source, the latency and the in-memory latency gate, what they
// make of when a call answers, and when the root level pages.
//
// Which shapes exist and what each holds is shared/columns.json's rule; the
// lists here are read from it. No code imports, so a Bombadil spec can import
// this file as it is.

import columnsJson from "./columns.json";

/** An integer parameter, clamped; the fallback when absent or malformed. */
export function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || !/^-?\d+$/.test(raw.trim())) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** Every shape the test page builds, as `shared/columns.json` declares them. */
export type Shape = keyof typeof columnsJson.shapes;
type ShapeSpec = { treeColumn?: string; childLevels?: Record<string, string[]>; groupBy?: string[] };
const SHAPE_SPECS = columnsJson.shapes as Record<Shape, ShapeSpec>;
export const SHAPES = Object.keys(SHAPE_SPECS) as Shape[];

/** The shapes whose level is a tree (a `treeColumn`). */
export const TREE_SHAPES: readonly Shape[] = SHAPES.filter((s) => SHAPE_SPECS[s].treeColumn !== undefined);

/**
 * The shapes whose data rows can have children: a tree row's children in
 * its own level, or child levels (`childLevels`). Only on these can a row's
 * children be open.
 */
export const PARENT_SHAPES: readonly Shape[] = SHAPES.filter(
  (s) => SHAPE_SPECS[s].treeColumn !== undefined || SHAPE_SPECS[s].childLevels !== undefined,
);

/** The shapes whose rows sit in groups (`groupBy`). */
export const GROUPED_SHAPES: readonly Shape[] = SHAPES.filter((s) => SHAPE_SPECS[s].groupBy !== undefined);

/** Upper bound on `rows` and `pageSize`, so a typo cannot hang the page. */
export const MAX_ROWS = 20000;

/** `shape`: one of `SHAPES`, else `flat`. */
export function readShape(params: URLSearchParams): Shape {
  const raw = params.get("shape") ?? "";
  return (SHAPES as readonly string[]).indexOf(raw) >= 0 ? (raw as Shape) : "flat";
}

/** `pageSize` as the URL asks it: 0 when absent or malformed. */
export function askedPageSize(params: URLSearchParams): number {
  return clampInt(params.get("pageSize"), 0, 0, MAX_ROWS);
}

/**
 * The root level's page size when paging is on: `source=rest`, a shape that
 * is not a tree, and a `pageSize` above 0. `null` otherwise: one page holds
 * every row (the in-memory source never pages).
 */
export function readPageSize(params: URLSearchParams): number | null {
  const asked = askedPageSize(params);
  return readSource(params) === "rest" && asked > 0 && TREE_SHAPES.indexOf(readShape(params)) < 0 ? asked : null;
}

/** `source`: `rest`, or else `memory`. */
export function readSource(params: URLSearchParams): "memory" | "rest" {
  return params.get("source") === "rest" ? "rest" : "memory";
}

/** `latency`: milliseconds per call, 0 to 60000. */
export function readLatency(params: URLSearchParams): number {
  return clampInt(params.get("latency"), 0, 0, 60000);
}

/**
 * Whether the in-memory source waits (`memoryLatency=1` with `source=memory`
 * and `latency` above 0). What waits and how is src/sources/memory.ts's rule.
 */
export function memoryLatencyOn(params: URLSearchParams): boolean {
  return readSource(params) === "memory" && readLatency(params) > 0 && params.get("memoryLatency") === "1";
}

/**
 * Whether every data source call (load, query, write, insert, removal) has
 * answered by the end of the step that made it: the in-memory source without
 * its latency. A REST call answers in a later task even with no latency.
 */
export function callsAnswerAtOnce(params: URLSearchParams): boolean {
  return readSource(params) === "memory" && !memoryLatencyOn(params);
}
