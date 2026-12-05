// Widths of content-sized columns, computed from data (FC-1).
//
// Today `compact`, `content` and `enum` columns end in `max-content`, so the
// browser sizes them from the cells that are mounted. Under a window that
// would change widths as rows scroll in and out. Here a width is a function
// of the column's values instead: format every value, pick the few that are
// likely the widest, measure those with a real text measurer, take the
// widest, add padding and clamp.
//
// What is sampled, and why:
//
// - Which rows. Up to `EXACT_WIDTH_ROWS` rows, every row. Above that, the
//   rows whose id hashes into a fixed fraction (`widthSampleShift`: a power
//   of two that keeps between `SAMPLED_WIDTH_ROWS` and twice that many
//   rows), plus every row the user edited or the host wrote since the level
//   loaded (the caller's `written` set), so an edited value never clips.
//   The choice depends on row ids, not on positions, so a sort keeps the
//   same rows and so the same width. A "first N, last N, every k-th" rule
//   would not: a sort moves other rows into those positions. Formatting
//   every value of 1,000 columns over 10,000 rows was most of the grid's
//   mount (bench wide-1000x10k: 773 ms mount; 155 ms with the sample, lane
//   f3a). The sample stays near 1,000 to 2,000 rows however long the
//   level is. The price: a wide value in a row outside the sample that
//   nobody wrote can be clipped (drawn with an ellipsis) until the idle
//   exact pass (exact-width-pass.ts) has read every value and widened the
//   column.
// - Each sampled row's value is formatted and given a cheap width estimate: the
//   sum of a per-character weight (narrow glyphs such as `i` and `.` count
//   less, capitals and `m`/`w` more). This is O(rows) string work and no
//   DOM.
// - The `SAMPLE_SIZE` distinct texts with the highest estimate are measured
//   with the measurer (canvas `measureText` in the browser). Ties break by
//   text, so the sample, and so the width, does not depend on row order: a
//   sort never changes a width.
// - The header label is always measured.
// - With every row sampled (a short level), a wide value far down a long
//   column is found.
//
// A write keeps the width when neither the old nor the new text could enter
// the sample (`changeCanAffectWidth`). Otherwise the column is recomputed.

import type { ColId } from "../types/identity";
import type { ContentWidthRule, GeometryRow, Px } from "./types";

/** Measures the rendered width of a text in the cells' font. */
export type TextMeasurer = {
  measure(text: string): Px;
};

/** How many distinct texts are measured per column. */
export const SAMPLE_SIZE = 24;

/** Up to this many rows, a content width reads every row. */
export const EXACT_WIDTH_ROWS = 2_000;

/** Above `EXACT_WIDTH_ROWS`, a width reads between this and twice this many rows. */
export const SAMPLED_WIDTH_ROWS = 1_000;

/**
 * How many low bits of a row id's hash must be zero for the row to be in
 * the width sample: 0 (every row) up to `EXACT_WIDTH_ROWS` rows, else the
 * shift that leaves `SAMPLED_WIDTH_ROWS` to twice that many. It changes
 * only when the row count crosses a power of two, and a row sampled at a
 * shift is sampled at every lower one.
 */
export function widthSampleShift(rowCount: number): number {
  if (rowCount <= EXACT_WIDTH_ROWS) return 0;
  return Math.max(1, Math.floor(Math.log2(rowCount / SAMPLED_WIDTH_ROWS)));
}

/**
 * The rows a content width is computed from: the rows whose id hash has
 * `shift` low zero bits, and every row in `written`. Keeps row order, which
 * the width does not depend on.
 */
export function widthSampleRows(
  rows: readonly GeometryRow[],
  shift: number,
  written: ReadonlySet<string>,
): readonly GeometryRow[] {
  if (shift === 0) return rows;
  const mask = (1 << shift) - 1;
  const out: GeometryRow[] = [];
  for (const row of rows) {
    if ((hashId(row.id) & mask) === 0 || written.has(row.id)) out.push(row);
  }
  return out;
}

/** FNV-1a over the id's UTF-16 code units: cheap, stable, well spread. */
function hashId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // Fold the high bits into the low ones the mask reads.
  return (h ^ (h >>> 16)) >>> 0;
}

/** The texts a width was computed from. */
export type ContentSample = {
  /** Distinct texts, highest estimate first. At most `SAMPLE_SIZE`. */
  readonly texts: readonly string[];
  /**
   * The lowest estimate in a full sample. A text whose estimate is below it
   * cannot enter the sample. `-Infinity` when the sample is not full: then
   * the column has fewer distinct texts than the sample holds, and any new
   * text can enter.
   */
  readonly floor: number;
};

export const EMPTY_SAMPLE: ContentSample = Object.freeze({
  texts: [],
  floor: -Infinity,
});

// Rough advance widths relative to a lowercase letter. Only the ranking
// matters: the real measurer decides the width.
function charWeight(code: number): number {
  // i j l t f r I ! | . , : ; ' space
  if (
    code === 105 ||
    code === 106 ||
    code === 108 ||
    code === 116 ||
    code === 102 ||
    code === 114 ||
    code === 73 ||
    code === 33 ||
    code === 124 ||
    code === 46 ||
    code === 44 ||
    code === 58 ||
    code === 59 ||
    code === 39 ||
    code === 32
  ) {
    return 0.5;
  }
  // m w M W @ %
  if (
    code === 109 ||
    code === 119 ||
    code === 77 ||
    code === 87 ||
    code === 64 ||
    code === 37
  ) {
    return 1.6;
  }
  if (code >= 65 && code <= 90) return 1.3;
  // Wide scripts (CJK and beyond) take about two Latin letters.
  if (code >= 0x2e80) return 2;
  return 1;
}

/** A cheap, DOM-free estimate of how wide `text` renders. */
export function estimateTextWidth(text: string): number {
  let sum = 0;
  for (let i = 0; i < text.length; i++) sum += charWeight(text.charCodeAt(i));
  return sum;
}

/** Whether `a` ranks above `b` in a sample: higher estimate, then text. */
function ranksAbove(
  aEstimate: number,
  a: string,
  bEstimate: number,
  b: string,
): boolean {
  return aEstimate > bEstimate || (aEstimate === bEstimate && a > b);
}

/**
 * A sample built a few texts at a time: the same texts `sampleColumn`
 * picks from the same values, in any order and any number of steps (the
 * idle exact-width pass, exact-width-pass.ts).
 */
export type SampleBuilder = {
  add(text: string): void;
  result(): ContentSample;
};

export function createSampleBuilder(): SampleBuilder {
  const texts: string[] = [];
  const estimates: number[] = [];
  return {
    add(text) {
      const estimate = estimateTextWidth(text);
      const full = texts.length === SAMPLE_SIZE;
      if (
        full &&
        !ranksAbove(estimate, text, estimates[SAMPLE_SIZE - 1], texts[SAMPLE_SIZE - 1])
      ) {
        return;
      }
      if (texts.includes(text)) return;
      // Insert in rank order; drop the lowest when full.
      let at = full ? SAMPLE_SIZE - 1 : texts.length;
      while (at > 0 && ranksAbove(estimate, text, estimates[at - 1], texts[at - 1])) {
        at--;
      }
      if (full) {
        texts.pop();
        estimates.pop();
      }
      texts.splice(at, 0, text);
      estimates.splice(at, 0, estimate);
    },
    result() {
      return {
        texts: texts.slice(),
        floor:
          texts.length === SAMPLE_SIZE ? estimates[SAMPLE_SIZE - 1] : -Infinity,
      };
    },
  };
}

/** Picks the texts of one column that are measured. */
export function sampleColumn(
  rows: readonly GeometryRow[],
  colId: ColId,
  format: (value: unknown) => string,
): ContentSample {
  const builder = createSampleBuilder();
  for (let i = 0; i < rows.length; i++) {
    builder.add(format(rows[i].columns?.[colId]));
  }
  return builder.result();
}

/** The pixel width of a content-sized column from its sample. */
export function contentWidth(
  sample: ContentSample,
  rule: ContentWidthRule,
  measurer: TextMeasurer,
): Px {
  let widest = rule.headerText ? measurer.measure(rule.headerText) : 0;
  for (const text of sample.texts) {
    widest = Math.max(widest, measurer.measure(text));
  }
  const width = Math.ceil(widest) + rule.paddingPx;
  return Math.min(rule.maxPx, Math.max(rule.minPx, width));
}

/**
 * Whether replacing `before` with `after` in one cell can change the sample,
 * and so the width. `null` stands for no text: an added or removed row.
 */
export function changeCanAffectWidth(
  sample: ContentSample,
  before: string | null,
  after: string | null,
): boolean {
  if (before === after) return false;
  if (sample.floor === -Infinity) return true;
  return (
    (before !== null && estimateTextWidth(before) >= sample.floor) ||
    (after !== null && estimateTextWidth(after) >= sample.floor)
  );
}

/**
 * Wraps a measurer with a cache by text. Measuring the same texts again,
 * as a recompute after a write does, costs a map lookup.
 */
export function cachedTextMeasurer(
  measurer: TextMeasurer,
  maxEntries = 10_000,
): TextMeasurer {
  const cache = new Map<string, Px>();
  return {
    measure(text) {
      const hit = cache.get(text);
      if (hit !== undefined) return hit;
      const width = measurer.measure(text);
      if (cache.size >= maxEntries) cache.clear();
      cache.set(text, width);
      return width;
    },
  };
}

/**
 * A measurer backed by canvas `measureText`, in the CSS `font` the cells
 * use (read it from a cell's computed style). Null where no 2D canvas is
 * available, such as in Node.
 */
export function createCanvasTextMeasurer(font: string): TextMeasurer | null {
  const context = canvasContext();
  if (!context) return null;
  context.font = font;
  return cachedTextMeasurer({
    measure: (text) => context.measureText(text).width,
  });
}

function canvasContext():
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D
  | null {
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      return new OffscreenCanvas(1, 1).getContext("2d");
    }
    const canvas = globalThis.document?.createElement("canvas");
    return canvas?.getContext("2d") ?? null;
  } catch {
    return null;
  }
}
