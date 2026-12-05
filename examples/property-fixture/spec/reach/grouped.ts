// Reach spec (reach/): the `grouped` runnable spec (../grouped.ts: its rules
// and its action mix, unchanged) plus evidence that its rules judged
// something, so a passing run is not a run in which the grouping rules never
// had a case to check. Actions: those of spec/grouped.ts (group by a column,
// two columns, none; collapse and expand all; carets; header sorts; edits to
// grouped values, Delete included), acting on the grid through
// `window.__nuagridHost` and on the rows it draws. Reach rules
// (properties/grouped.ts):
//
// - `reachGroupCountJudged`: `groupCountsMatchRows` compared a group's count
//   in full with the rows under it (the group fully expanded and all its rows
//   on screen);
// - `reachGroupOrderJudged`: `groupsInColumnOrder` compared two sibling
//   groups;
// - `reachBlankGroupOrdered`: `groupsInColumnOrder` compared the blank group
//   with a sibling (the fixture's data has no blank grouped value, so this
//   needs an edit that clears one, such as Delete on a grouped cell);
// - `reachNestedGroupingJudged`: `groupedRowsUnderTheirGroups` compared a
//   row's values with the labels of two groups above it.
//
// Each holds at once on a query that is not `shape=grouped`. Use a small
// `rows` count: under the default row window a group of more than about
// thirty rows is never on screen whole, so its count is checked only for not
// being outnumbered by the rows shown, and `reachGroupCountJudged` would not
// be reached. The `virtualize=0` run shows the rules judge a level with no
// row window, where the grid writes no `aria-rowindex`. Run it with
// `--time-limit 4m` or longer (the reach bound is 200 seconds):
//
//   pnpm property:test spec/reach/grouped.ts "?shape=grouped&rows=60" --port 4630 --time-limit 4m
//   pnpm property:test spec/reach/grouped.ts "?shape=grouped&rows=60&virtualize=0" --port 4630 --time-limit 4m
export * from "../grouped.ts";
import * as rules from "../properties/grouped.ts";

export const reachGroupCountJudged = rules.reachGroupCountJudged();
export const reachGroupOrderJudged = rules.reachGroupOrderJudged();
export const reachBlankGroupOrdered = rules.reachBlankGroupOrdered();
export const reachNestedGroupingJudged = rules.reachNestedGroupingJudged();
