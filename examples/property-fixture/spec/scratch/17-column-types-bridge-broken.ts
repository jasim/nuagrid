// Scratch spec (a deliberately broken variant; it fakes the bridge, not the
// grid). Shows the extractor behind the stored-value invariants of
// properties/column-types.ts reading what the bridge reports. Test code
// only. This spec replaces `window.__nuagridDebug` with a wrapper whose
// `levels()` reports, for the first data row of the root level, free text
// in `status` (a lookup column), the text "yes" in `done` and "31/02/2026"
// in `due`.
//
// It proves less than the other scratch specs: the grid never stored those
// values, so a failure here shows only that the rules read the bridge, not
// that the grid can break them. No input can make today's grid store free
// text in a choice column (its parsers return an entry's value or nothing)
// or a non-boolean in a boolean one (`parseBoolean` always returns a
// boolean), so `choiceHoldsEntry` and `booleanHoldsBoolean` are regression
// guards (the review of the specs kept them as guards, not tautologies:
// a grid that began to store such values would fail them). Bug 17 is fixed
// (216aa04): `dateHoldsCalendarDate` is a regression guard too.
//
//   node scripts/property.mjs test spec/scratch/17-column-types-bridge-broken.ts "?shape=flat&columns=extended" --port 4740 --time-limit 30s --keep-going
//
// Expected: `choiceHoldsEntry`, `booleanHoldsBoolean` and
// `dateHoldsCalendarDate` fail from the first state.
import { extract, weighted } from "@antithesishq/bombadil/browser";
import { plainKeys, wait } from "../lib/actions.ts";

export { choiceHoldsEntry, booleanHoldsBoolean, dateHoldsCalendarDate } from "../properties/column-types.ts";

type Row = { kind: string; raw: Record<string, unknown> };
type Bridge = { levels(): Array<{ path: string; rows: Row[] }> };

const tamper = extract((state) => {
  const w = state.window as unknown as { __nuagridDebug?: Bridge; __bridgeTampered?: boolean };
  const real = w.__nuagridDebug;
  if (!real || w.__bridgeTampered) return !!w.__bridgeTampered;
  w.__bridgeTampered = true;
  w.__nuagridDebug = {
    ...real,
    levels() {
      const levels = real.levels();
      const first = levels[0]?.rows.find((r) => r.kind === "data");
      if (first) first.raw = { ...first.raw, status: "free text", done: "yes", due: "31/02/2026" };
      return levels;
    },
  } as Bridge;
  return true;
});
void tamper;

export const brokenActions = weighted([
  [1, wait],
  [5, plainKeys],
]);
