import { describe, expect, it } from "vitest";
import { assertIntegerAtLeast } from "./integer-at-least";

describe("assertIntegerAtLeast", () => {
  it("accepts integers at or above the minimum", () => {
    expect(() => assertIntegerAtLeast(0, "page", 0)).not.toThrow();
    expect(() => assertIntegerAtLeast(10, "pageSize", 1)).not.toThrow();
  });

  it("rejects integers below the minimum, naming the argument", () => {
    expect(() => assertIntegerAtLeast(-1, "page", 0)).toThrow(
      "page must be an integer in [0, +Infinity), got -1",
    );
    expect(() => assertIntegerAtLeast(0, "pageSize", 1)).toThrow(
      /pageSize must be an integer/,
    );
  });

  it("rejects fractions, NaN and infinity", () => {
    expect(() => assertIntegerAtLeast(1.5, "page", 0)).toThrow();
    expect(() => assertIntegerAtLeast(Number.NaN, "page", 0)).toThrow();
    expect(() =>
      assertIntegerAtLeast(Number.POSITIVE_INFINITY, "page", 0),
    ).toThrow();
  });
});
