import { describe, expect, it } from "vitest";
import type { ColumnSchema } from "../core/types/schema";
import {
  boolean,
  currency,
  date,
  identifier,
  number,
  percentage,
  select,
  text,
} from "./index";

// The order each preset kind sorts by. The property tests in
// examples/property-fixture no longer copy these comparators (see the
// reimplementation audit in git history); the exact rules live here.

function sorted(column: ColumnSchema, values: readonly unknown[]): unknown[] {
  const compare = column.compare;
  if (!compare) throw new Error(`column ${column.id} has no compare`);
  return [...values].sort(compare);
}

const numeric = [
  ["number", number({ id: "n", name: "N" })],
  ["currency", currency({ id: "c", name: "C" })],
  ["percentage", percentage({ id: "p", name: "P" })],
] as const;

const textual = [
  ["identifier", identifier({ id: "i", name: "I" })],
  ["text", text({ id: "t", name: "T" })],
  ["date", date({ id: "d", name: "D" })],
  ["boolean", boolean({ id: "b", name: "B" })],
  ["select", select({ id: "s", name: "S", options: ["a", "b"] })],
] as const;

describe("preset comparators", () => {
  it.each(numeric)("%s orders numbers by value, not by text", (_, column) => {
    expect(sorted(column, [10, 9, -1.5, 2, 0])).toEqual([-1.5, 0, 2, 9, 10]);
  });

  it.each(textual)("%s orders values by text", (_, column) => {
    expect(sorted(column, ["9", "10", "2"])).toEqual(["10", "2", "9"]);
  });

  it("text order follows the locale, not code points", () => {
    const column = text({ id: "t", name: "T" });
    expect(sorted(column, ["banana", "Apple", "cherry"])).toEqual([
      "Apple",
      "banana",
      "cherry",
    ]);
  });

  it("date order puts earlier ISO dates first", () => {
    const column = date({ id: "d", name: "D" });
    expect(sorted(column, ["2024-10-01", "2023-12-31", "2024-01-02"])).toEqual(
      ["2023-12-31", "2024-01-02", "2024-10-01"],
    );
  });

  it.each([...numeric, ...textual])(
    "%s treats equal values as equal and is antisymmetric",
    (_, column) => {
      const compare = column.compare!;
      const samples: unknown[] = [0, 1, 25, "a", "b", true, false, null];
      for (const a of samples) {
        expect(compare(a, a)).toBe(0);
        for (const b of samples) {
          expect(Math.sign(compare(a, b)) + Math.sign(compare(b, a))).toBe(0);
        }
      }
    },
  );
});
