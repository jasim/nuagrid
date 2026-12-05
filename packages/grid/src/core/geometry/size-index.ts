// Offsets over a list of sizes: a Fenwick (binary indexed) tree.
//
// The geometry model holds one of these per level for row slots. It answers
// three questions in O(log n): where does slot `i` start, which slot holds
// offset `y`, and what is the total. Changing one slot's size is also
// O(log n), which is what measuring rows as they are drawn needs: a frame
// that draws 40 rows makes 40 point updates, not 40 passes over 100,000
// sizes. Building from scratch is O(n), with no allocation beyond the tree.
//
// Inserting or removing slots is not supported; the caller rebuilds. Every
// structural change in the runtime (a sort, a filter, an insert, a tree
// collapse) already re-derives the level's whole displayed-row list, so a
// linear rebuild here matches the cost already paid upstream.

import type { Px } from "./types";

export type SizeIndex = {
  /** Number of slots. */
  readonly count: number;
  /** The size of slot `index`. */
  sizeAt(index: number): Px;
  /** Sets the size of slot `index`. Returns whether it changed. */
  setSize(index: number, size: Px): boolean;
  /** Sum of the sizes of slots `0 .. index - 1`. `offsetOf(count)` is the total. */
  offsetOf(index: number): Px;
  /** Sum of every slot. */
  total(): Px;
  /**
   * The slot that holds `offset`: the slot `i` with
   * `offsetOf(i) <= offset < offsetOf(i + 1)`. Empty slots are skipped, so
   * the answer is the first non-empty slot at that offset. Offsets below 0
   * give slot 0 and offsets past the end give the last slot. -1 when there
   * are no slots.
   */
  indexAt(offset: Px): number;
};

export function createSizeIndex(sizes: Float64Array): SizeIndex {
  const count = sizes.length;
  // `tree[k]` (1-based) holds the sum of the `k & -k` sizes ending at k.
  const tree = new Float64Array(count + 1);
  for (let k = 1; k <= count; k++) {
    tree[k] += sizes[k - 1];
    const parent = k + (k & -k);
    if (parent <= count) tree[parent] += tree[k];
  }
  // Highest power of two <= count, for the descent in `indexAt`.
  let topBit = 1;
  while (topBit * 2 <= count) topBit *= 2;
  let cachedTotal = prefix(count);

  function prefix(end: number): Px {
    let sum = 0;
    for (let k = end; k > 0; k -= k & -k) sum += tree[k];
    return sum;
  }

  return {
    count,
    sizeAt(index) {
      return sizes[index];
    },
    setSize(index, size) {
      const delta = size - sizes[index];
      if (delta === 0) return false;
      sizes[index] = size;
      for (let k = index + 1; k <= count; k += k & -k) tree[k] += delta;
      cachedTotal = prefix(count);
      return true;
    },
    offsetOf(index) {
      if (index <= 0) return 0;
      if (index >= count) return cachedTotal;
      return prefix(index);
    },
    total() {
      return cachedTotal;
    },
    indexAt(offset) {
      if (count === 0) return -1;
      if (offset < 0) return 0;
      // Largest p with sum(sizes[0 .. p - 1]) <= offset: slot p holds offset.
      let position = 0;
      let remaining = offset;
      for (let step = topBit; step > 0; step >>= 1) {
        const next = position + step;
        if (next <= count && tree[next] <= remaining) {
          position = next;
          remaining -= tree[next];
        }
      }
      return Math.min(position, count - 1);
    },
  };
}
