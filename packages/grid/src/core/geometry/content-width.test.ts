import { describe, expect, it, vi } from "vitest";
import { makeRowId, rootPath } from "../types/identity";
import {
  cachedTextMeasurer,
  changeCanAffectWidth,
  contentWidth,
  createCanvasTextMeasurer,
  estimateTextWidth,
  sampleColumn,
  SAMPLE_SIZE,
} from "./content-width";
import type { ContentWidthRule, GeometryRow } from "./types";

const path = rootPath("rows");
const rowsWith = (values: readonly unknown[]): GeometryRow[] =>
  values.map((value, i) => ({
    id: makeRowId(path, `r${i}`),
    kind: "data",
    columns: { name: value },
  }));
const format = (value: unknown) => (value == null ? "" : String(value));

// 6px a character, 9px a capital.
const fakeMeasurer = {
  measure: (text: string) =>
    [...text].reduce((sum, ch) => sum + (/[A-Z]/.test(ch) ? 9 : 6), 0),
};

const rule = (overrides: Partial<ContentWidthRule> = {}): ContentWidthRule => ({
  format,
  paddingPx: 16,
  minPx: 0,
  maxPx: Infinity,
  ...overrides,
});

describe("content-sized column widths", () => {
  it("is the widest value plus padding", () => {
    const sample = sampleColumn(rowsWith(["ab", "abcd", "a"]), "name", format);
    expect(contentWidth(sample, rule(), fakeMeasurer)).toBe(24 + 16);
  });

  it("is at least as wide as the header", () => {
    const sample = sampleColumn(rowsWith(["ab"]), "name", format);
    expect(
      contentWidth(sample, rule({ headerText: "Name" }), fakeMeasurer),
    ).toBe(9 + 18 + 16);
  });

  it("clamps to the rule's floor and ceiling", () => {
    const sample = sampleColumn(rowsWith(["a".repeat(100)]), "name", format);
    expect(contentWidth(sample, rule({ maxPx: 300 }), fakeMeasurer)).toBe(300);
    const empty = sampleColumn(rowsWith([]), "name", format);
    expect(contentWidth(empty, rule({ minPx: 48 }), fakeMeasurer)).toBe(48);
  });

  it("finds a wide value far down a long column", () => {
    const values = Array.from({ length: 50_000 }, (_, i) => `v${i % 100}`);
    values[49_999] = "WIDE VALUE AT THE BOTTOM";
    const sample = sampleColumn(rowsWith(values), "name", format);
    expect(sample.texts[0]).toBe("WIDE VALUE AT THE BOTTOM");
  });

  it("prefers wide glyphs over narrow ones of the same length", () => {
    const sample = sampleColumn(
      rowsWith(["iiiiiiii", "MMMMMMMM", ...Array(40).fill("x")]),
      "name",
      format,
    );
    expect(sample.texts[0]).toBe("MMMMMMMM");
    expect(estimateTextWidth("MMMMMMMM")).toBeGreaterThan(
      estimateTextWidth("iiiiiiii"),
    );
  });

  it("measures at most SAMPLE_SIZE distinct texts", () => {
    const values = Array.from({ length: 1000 }, (_, i) => `${i}`.padStart(i % 9, "x"));
    const sample = sampleColumn(rowsWith(values), "name", format);
    expect(sample.texts.length).toBe(SAMPLE_SIZE);
    expect(new Set(sample.texts).size).toBe(SAMPLE_SIZE);
  });

  it("does not depend on row order", () => {
    const values = Array.from({ length: 500 }, (_, i) =>
      `${"ab".repeat(i % 13)}${i % 7}`,
    );
    const forward = sampleColumn(rowsWith(values), "name", format);
    const backward = sampleColumn(rowsWith(values.slice().reverse()), "name", format);
    expect(backward).toEqual(forward);
  });

  describe("whether a change can affect the width", () => {
    const values = Array.from({ length: 200 }, (_, i) => "y".repeat(1 + (i % 40)));
    const sample = sampleColumn(rowsWith(values), "name", format);

    it("is false for texts below the sample's floor", () => {
      expect(changeCanAffectWidth(sample, "y", "yy")).toBe(false);
      expect(changeCanAffectWidth(sample, null, "yyy")).toBe(false);
      expect(changeCanAffectWidth(sample, "y", null)).toBe(false);
    });

    it("is true when either text reaches the floor", () => {
      expect(changeCanAffectWidth(sample, "y", "y".repeat(60))).toBe(true);
      expect(changeCanAffectWidth(sample, "y".repeat(40), "y")).toBe(true);
    });

    it("is false when the text did not change", () => {
      expect(changeCanAffectWidth(sample, "y".repeat(40), "y".repeat(40))).toBe(
        false,
      );
    });

    it("is always true while the sample is not full", () => {
      const small = sampleColumn(rowsWith(["a", "b"]), "name", format);
      expect(changeCanAffectWidth(small, "a", "c")).toBe(true);
    });
  });

  it("caches measurements by text", () => {
    const measure = vi.fn((text: string) => text.length);
    const measurer = cachedTextMeasurer({ measure }, 2);
    measurer.measure("a");
    measurer.measure("a");
    expect(measure).toHaveBeenCalledTimes(1);
    measurer.measure("b");
    measurer.measure("c");
    measurer.measure("a");
    expect(measure).toHaveBeenCalledTimes(4);
  });

  it("has no canvas measurer outside the browser", () => {
    expect(createCanvasTextMeasurer("12px sans-serif")).toBeNull();
  });
});
