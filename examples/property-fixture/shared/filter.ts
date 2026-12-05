// The test page's one filter rule, shared by the in-memory root level and
// the fake REST server. Page: the in-memory source and the fake REST server
// compile it into the predicate the grid filters with (the server through the
// grid's `filterTreeSourceNodes`); App.tsx normalises the filter box with
// it. The sort, filter and paging rules do NOT use it: their oracle is the spec-local
// restatement `matcherFor` (extract/sort-filter.ts), so a fault here is not
// copied into those checks (mutant: spec/scratch/08-filter-mutant.mjs).
//
// A filter is a plain string. A row matches when any of its text columns
// contains the string, compared case-insensitively. An empty or
// whitespace-only string, or `undefined`, is "no filter": the predicate is
// `undefined`, which both sources read as "keep every row".
//
// No imports, so a Bombadil spec can import this file as it is.

export const FILTER_TEXT_COLUMNS: readonly string[] = ["name"];

export type FixtureFilter = string;

export function normaliseFilter(value: unknown): FixtureFilter | undefined {
  if (typeof value !== "string") return undefined;
  return value.trim() === "" ? undefined : value;
}

export function compileFixtureFilter(
  filter: unknown,
): ((columns: Readonly<Record<string, unknown>>) => boolean) | undefined {
  const normalised = normaliseFilter(filter);
  if (normalised === undefined) return undefined;
  const needle = normalised.trim().toLowerCase();
  return (columns) =>
    FILTER_TEXT_COLUMNS.some((colId) => {
      const value = columns[colId];
      return typeof value === "string" && value.toLowerCase().includes(needle);
    });
}
