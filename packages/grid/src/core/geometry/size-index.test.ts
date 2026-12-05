import { describe, expect, it } from "vitest";
import { createSizeIndex } from "./size-index";

const index = (...sizes: number[]) => createSizeIndex(Float64Array.from(sizes));

describe("size index", () => {
  it("gives the offset of each slot and the total", () => {
    const sizes = index(10, 20, 30, 40);
    expect([0, 1, 2, 3, 4].map((i) => sizes.offsetOf(i))).toEqual([
      0, 10, 30, 60, 100,
    ]);
    expect(sizes.total()).toBe(100);
  });

  it("finds the slot that holds an offset", () => {
    const sizes = index(10, 20, 30, 40);
    expect(sizes.indexAt(0)).toBe(0);
    expect(sizes.indexAt(9.99)).toBe(0);
    expect(sizes.indexAt(10)).toBe(1);
    expect(sizes.indexAt(59)).toBe(2);
    expect(sizes.indexAt(60)).toBe(3);
  });

  it("clamps offsets outside the list to its ends", () => {
    const sizes = index(10, 20);
    expect(sizes.indexAt(-5)).toBe(0);
    expect(sizes.indexAt(30)).toBe(1);
    expect(sizes.indexAt(1e9)).toBe(1);
  });

  it("skips empty slots when finding an offset", () => {
    const sizes = index(10, 0, 0, 5);
    expect(sizes.indexAt(10)).toBe(3);
    expect(sizes.indexAt(9)).toBe(0);
  });

  it("answers -1 for an empty list", () => {
    const sizes = index();
    expect(sizes.indexAt(0)).toBe(-1);
    expect(sizes.total()).toBe(0);
  });

  it("updates offsets after a size changes", () => {
    const sizes = index(10, 20, 30);
    expect(sizes.setSize(0, 15)).toBe(true);
    expect(sizes.setSize(0, 15)).toBe(false);
    expect(sizes.offsetOf(2)).toBe(35);
    expect(sizes.total()).toBe(65);
    expect(sizes.indexAt(34)).toBe(1);
    expect(sizes.sizeAt(0)).toBe(15);
  });

  it("matches a running sum on a long list after many updates", () => {
    const count = 1000;
    const plain = Array.from({ length: count }, (_, i) => 20 + (i % 7));
    const sizes = createSizeIndex(Float64Array.from(plain));
    for (let step = 0; step < 500; step++) {
      const i = (step * 7919) % count;
      plain[i] = 10 + ((step * 31) % 50);
      sizes.setSize(i, plain[i]);
    }
    let sum = 0;
    for (let i = 0; i < count; i++) {
      expect(sizes.offsetOf(i)).toBe(sum);
      expect(sizes.indexAt(sum)).toBe(i);
      sum += plain[i];
    }
    expect(sizes.total()).toBe(sum);
  });
});
