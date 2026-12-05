// Helper (lib/; no extractor cells): what a windowed grid may leave out of
// the DOM, and `windowOffence`, the check that what it did mount is a proper
// window of the whole list. `indexIn` maps ids to list positions so a rule can
// tell real neighbours from window edges. It does not decide which rows the
// window should hold. Used by extract/core.ts, extract/structure.ts and
// properties/tree.ts.
//
// Under row virtualization a level mounts one contiguous run of its displayed
// rows plus its pinned rows (the cursor, editing and selection-anchor rows,
// and the rows needed to reach a pinned row in a tree or a child level).
// Under column virtualization a row, and the header, mount one contiguous
// run of the level's columns plus its pinned columns (the cursor, editing and
// selection-anchor columns, the row-selection column, and any the page
// declares, such as frozen columns). Both are listed in the bridge digest
// (`windowFacts` in extract/debug.ts).
//
// The grid windows its rows and columns by default (`virtualize` is on unless
// `virtualize=0`). With `virtualize=0` the bridge reports `windowing()` as off
// and `windowOffence` asks for the whole list, so every rule written over the
// mounted slice is exactly as strong as the full-list rule it replaced.
//
// Plain functions over strings and arrays: they run in Boa (properties) and
// in the page (extractors) alike.

/**
 * Why `mounted` is not a window of `full`, or null when it is.
 *
 * A window: every mounted id is in `full`, once, in `full`'s order; the
 * mounted ids that are not pinned span one contiguous run of `full` with
 * nothing in that run left out. With `windowed` false the window must be all
 * of `full`. Pinned ids outside the run are allowed anywhere in order; a
 * pinned id need not be mounted (that is `pinnedRowsMounted`'s claim, not
 * this one's).
 */
export function windowOffence(
  mounted: readonly string[],
  full: readonly string[],
  pinned: readonly string[],
  windowed: boolean,
): string | null {
  const at = new Map<string, number>();
  full.forEach((id, i) => {
    if (!at.has(id)) at.set(id, i);
  });
  const pin = new Set(pinned);
  let prev = -1;
  let lo = Infinity;
  let hi = -Infinity;
  const seen = new Set<string>();
  for (const id of mounted) {
    const i = at.get(id);
    if (i === undefined) return "mounted " + id + " is not in the list";
    if (seen.has(id)) return "mounted " + id + " twice";
    seen.add(id);
    if (i < prev) return "mounted " + id + " out of order";
    prev = i;
    if (pin.has(id)) continue;
    if (i < lo) lo = i;
    if (i > hi) hi = i;
  }
  if (!windowed) {
    if (mounted.length !== full.length) {
      const missing = full.filter((id) => !seen.has(id));
      return "no window, but " + missing.length + " of " + full.length + " not mounted (first " + missing[0] + ")";
    }
    return null;
  }
  for (let i = lo; i <= hi; i++) {
    if (!seen.has(full[i])) return "gap in the mounted run: " + full[i] + " (between " + full[lo] + " and " + full[hi] + ")";
  }
  return null;
}

/**
 * For each mounted id, its index in `full` (undefined when absent). Rules
 * that compare a row with its neighbour use it to tell real neighbours from
 * the edges of a window: two mounted rows are neighbours only when their
 * indices differ by one.
 */
export function indexIn(full: readonly string[]): Map<string, number> {
  const at = new Map<string, number>();
  full.forEach((id, i) => {
    if (!at.has(id)) at.set(id, i);
  });
  return at;
}
