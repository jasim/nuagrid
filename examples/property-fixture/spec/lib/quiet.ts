// Helper (lib/): the quiet gate for rules checked only when the grid has
// nothing pending. `whenQuiet(age)` builds such a rule: it fails once a
// failure has lasted more than 1 s of quiet time (`age` comes from the rule's
// reader, timed by `failureAge` in extract/quiet.ts). `quietState()` reads the
// `quiet` cell for reach rules and action generators. What counts as quiet
// (extract/quiet.ts) rests partly on the grid's own status; the gate labels
// itself so: see that file's header.
//
// The quiet gate for quiet-only (Q) rules: the one place their grace is
// applied. Write a Q rule as `whenQuiet(age)`, where `age` reads from its
// reader the quiet time (ms) its oldest current failure has lasted
// (`failureAge`, extract/quiet.ts); never test `quiet` by hand in a rule.
//
// Runs in Boa (plain ES2021, no DOM), apart from the cells it reads.
import { always, type Formula } from "@antithesishq/bombadil";
import { quiet, type Quiet } from "../extract/quiet.ts";

/** How long, in quiet time, a Q rule's failure has to be put right. */
const QUIET_GRACE_MS = 1000;

/** The `quiet` reader's value in the current state (extract/quiet.ts), for reach rules and actions. */
export function quietState(): Quiet {
  return (quiet.current as unknown as Quiet | null) || { quiet: false, why: "no reading", stamp: "" };
}

/**
 * Every failure a Q rule finds is put right within the grace, counted in
 * quiet time (how it accrues: "Quiet time" in extract/quiet.ts). The grace
 * covers an answer the grid is still applying when the reader runs.
 */
export function whenQuiet(age: () => number): Formula {
  return always(() => age() <= QUIET_GRACE_MS);
}
