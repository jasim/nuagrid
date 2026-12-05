// Hand cases for `windowOffence` (spec/lib/window.ts), the mounted-slice
// check every windowed rule rests on. Run from examples/property-fixture:
//
//   node --experimental-strip-types scripts/window-check.mts
//
// Exits 1 if any case disagrees.
import { windowOffence } from "../spec/lib/window.ts";

const full = ["a", "b", "c", "d", "e", "f", "g"];
// [mounted, pinned, windowed, is a window]
const cases: Array<[string[], string[], boolean, boolean]> = [
  [full, [], false, true], // no window: everything mounted
  [["a", "b", "c"], [], false, false], // no window: rows missing
  [full, [], true, true], // a window may be the whole list
  [["b", "c", "d"], [], true, true], // one run
  [["a", "d", "e", "f"], ["a"], true, true], // a pinned row before the run
  [["b", "c", "g"], ["g"], true, true], // a pinned row after the run
  [["a", "d", "f"], ["a"], true, false], // a gap inside the run
  [["a", "d", "f"], ["a", "f"], true, true], // pinned on both sides of a one-row run
  [["c", "b"], [], true, false], // out of order
  [["b", "x"], [], true, false], // not in the list
  [["b", "b"], [], true, false], // twice
  [[], [], true, true], // nothing mounted
  [["d", "a"], ["a"], true, false], // a pinned row out of order
];
let bad = 0;
for (const [mounted, pinned, windowed, ok] of cases) {
  const why = windowOffence(mounted, full, pinned, windowed);
  if ((why === null) !== ok) {
    bad += 1;
    console.log("FAIL", JSON.stringify({ mounted, pinned, windowed }), "->", why);
  }
}
console.log(bad === 0 ? `windowOffence: all ${cases.length} cases agree` : `windowOffence: ${bad} of ${cases.length} cases disagree`);
process.exit(bad === 0 ? 0 : 1);
