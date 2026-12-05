// Library (lib/): the screen's rule for tree parentage, shared by the tree
// rules (properties/tree.ts) and the grouped reader (extract/grouped.ts).
// Pure, with no DOM, so it runs both in Boa (rules) and in the page
// (readers).
//
// A row's parent is the nearest row above it that is shallower: what
// indentation shows, and what a treegrid's `aria-level` means. It is not the
// grid's own `parentId`, which comes from the same tree facts as the
// numbering and expansion the rules judge.

/**
 * For each row of a displayed list, given its depths in order, the index of
 * its parent (the nearest shallower row above), or -1 when it has none. A row
 * whose depth is negative (no `aria-level`) has no parent and is no row's
 * parent.
 */
export function parentIndexes(depths: readonly number[]): number[] {
  const out: number[] = [];
  const open: number[] = [];
  for (let i = 0; i < depths.length; i++) {
    const d = depths[i];
    if (d < 0) {
      out.push(-1);
      continue;
    }
    while (open.length > 0 && depths[open[open.length - 1]] >= d) open.pop();
    out.push(open.length > 0 ? open[open.length - 1] : -1);
    open.push(i);
  }
  return out;
}
