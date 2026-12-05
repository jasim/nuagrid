// Evidence that a rule's guard fired: a rule whose case never comes up in a
// run passes without checking anything. Each `reach*` rule says that, on a
// page query where the case should come up, it does come up within
// `REACH_SECONDS` of the start of the run; on any other query it holds at
// once. The rule files make them with `reach*` functions beside the rules
// they watch (functions, not `export const`, so the docs script, which lists
// every `export const` there as a property, leaves them out). The runnable
// specs leave them out too; `spec/reach/*.ts` run them beside a runnable
// spec's own rules and mix, so a reach run is that spec's run plus this
// evidence. Run them with a `--time-limit` longer than `REACH_SECONDS`
// (shared/reach.json): a shorter run ends before the bound and decides
// nothing.
//
// Runs in Boa (plain ES2021, no DOM), apart from the `query` reader.
import { eventually, type Formula } from "@antithesishq/bombadil";
import { extract, type State } from "@antithesishq/bombadil/browser";
import reachJson from "../../shared/reach.json";
import { PARENT_SHAPES, memoryLatencyOn, readPageSize, readShape, type Shape } from "../../shared/scenario.ts";

export const REACH_SECONDS: number = reachJson.reachSeconds;

export type Query = Record<string, string>;

/**
 * The page's URL query as name → value (the last value of a repeated name).
 * Iterates rather than `forEach` (README, "Spec structure and constraints").
 */
const query = extract((state: State): Query => {
  const out: Query = {};
  for (const [k, v] of new URLSearchParams(state.window.location.search)) out[k] = v;
  return out;
});

export function q(): Query {
  return query.current;
}

/** `source=rest` with a `latency` above zero: inserts and saves stay pending across states. */
export function slowRest(x: Query): boolean {
  return x.source === "rest" && Number(x.latency || 0) > 0;
}

/**
 * The query as the `get` of URL parameters, for shared/scenario.ts's
 * readers (Boa has no `URLSearchParams`).
 */
function paramsOf(x: Query): URLSearchParams {
  return { get: (name: string) => (name in x ? x[name] : null) } as unknown as URLSearchParams;
}

/**
 * The in-memory source with its latency on: its calls stay pending across
 * states. The rule is shared/scenario.ts `memoryLatencyOn`.
 */
export function slowMemory(x: Query): boolean {
  return memoryLatencyOn(paramsOf(x));
}

/** The page's shape (shared/scenario.ts `readShape`). */
export function shapeOf(x: Query): Shape {
  return readShape(paramsOf(x));
}

/** A shape whose rows can have open children (shared/scenario.ts `PARENT_SHAPES`). */
export function parentShape(x: Query): boolean {
  return PARENT_SHAPES.indexOf(shapeOf(x)) >= 0;
}

/** The root level pages (shared/scenario.ts `readPageSize`). */
export function paged(x: Query): boolean {
  return readPageSize(paramsOf(x)) !== null;
}

/** A source whose inserts and saves stay pending across states: `slowRest` or `slowMemory`. */
export function slowSource(x: Query): boolean {
  return slowRest(x) || slowMemory(x);
}

/** `failRate` above zero on the REST source: writes, inserts and refetches can fail. */
export function failingRest(x: Query): boolean {
  return x.source === "rest" && Number(x.failRate || 0) > 0;
}

/**
 * Within `REACH_SECONDS`, either the query does not call for the case
 * (`expected` false) or `fired` holds in some state. `fired` may return a
 * formula (for a case that spans two states, `next(...)`).
 */
export function reached(expected: (x: Query) => boolean, fired: () => boolean | Formula): Formula {
  return eventually(() => {
    if (!expected(q())) return true;
    return fired();
  }).within(REACH_SECONDS, "seconds");
}
