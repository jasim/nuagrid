import { describe, expect, it } from "vitest";
import { createLevelColumnGeometry } from "./level-columns";

// Row header (40, frozen), a (100, frozen), b 50, c 200, d 80.
function columns() {
  const geometry = createLevelColumnGeometry();
  geometry.setColumns(
    [
      { colId: "#", width: 40 },
      { colId: "a", width: 100 },
      { colId: "b", width: 50 },
      { colId: "c", width: 200 },
      { colId: "d", width: 80 },
    ],
    2,
  );
  return geometry;
}

describe("level column geometry", () => {
  it("lays columns out side by side, frozen first", () => {
    const geometry = columns();
    expect(geometry.columnIds()).toEqual(["#", "a", "b", "c", "d"]);
    expect(geometry.frozenWidth()).toBe(140);
    expect(geometry.scrollingWidth()).toBe(330);
    expect(geometry.totalWidth()).toBe(470);
    expect(geometry.placement("a")).toEqual({
      colId: "a",
      index: 1,
      left: 40,
      width: 100,
      frozen: true,
      scrollingLeft: null,
    });
    expect(geometry.placement("c")).toEqual({
      colId: "c",
      index: 3,
      left: 190,
      width: 200,
      frozen: false,
      scrollingLeft: 50,
    });
    expect(geometry.placement("zz")).toBeNull();
  });

  it("finds the column at a level x offset", () => {
    const geometry = columns();
    expect(geometry.columnAt(0)!.colId).toBe("#");
    expect(geometry.columnAt(139)!.colId).toBe("a");
    expect(geometry.columnAt(140)!.colId).toBe("b");
    expect(geometry.columnAt(10_000)!.colId).toBe("d");
  });

  it("finds the scrolling column at an x of the scrolling part", () => {
    const geometry = columns();
    expect(geometry.scrollingColumnAt(0)!.colId).toBe("b");
    expect(geometry.scrollingColumnAt(49)!.colId).toBe("b");
    expect(geometry.scrollingColumnAt(50)!.colId).toBe("c");
    expect(geometry.scrollingColumnAt(250)!.colId).toBe("d");
    expect(geometry.scrollingColumnAt(-20)!.colId).toBe("b");
  });

  it("has no scrolling column when every column is frozen", () => {
    const geometry = createLevelColumnGeometry();
    geometry.setColumns([{ colId: "a", width: 10 }], 5);
    expect(geometry.frozenCount()).toBe(1);
    expect(geometry.scrollingColumnAt(0)).toBeNull();
  });

  describe("revealing a column", () => {
    // The viewport is 340 wide: 140 frozen, so 200 of scrolling part.
    const viewport = (scrollLeft: number) => ({ scrollLeft, width: 340 });

    it("does not scroll for a frozen column", () => {
      expect(columns().revealScrollLeft("a", viewport(70))).toBe(70);
    });

    it("leaves a column already in view alone", () => {
      expect(columns().revealScrollLeft("b", viewport(0))).toBe(0);
    });

    it("scrolls a column on the left clear of the frozen width", () => {
      expect(columns().revealScrollLeft("b", viewport(30))).toBe(0);
    });

    it("aligns a column on the right with the viewport's right edge", () => {
      // d spans 250..330 of the scrolling part; 200 visible.
      expect(columns().revealScrollLeft("d", viewport(0))).toBe(130);
    });

    it("aligns a column wider than the viewport on its left", () => {
      const geometry = columns();
      expect(geometry.revealScrollLeft("c", { scrollLeft: 0, width: 240 })).toBe(
        50,
      );
    });
  });

  it("reports whether setting columns changed anything", () => {
    const geometry = columns();
    expect(
      geometry.setColumns(
        [
          { colId: "#", width: 40 },
          { colId: "a", width: 100 },
          { colId: "b", width: 50 },
          { colId: "c", width: 200 },
          { colId: "d", width: 80 },
        ],
        2,
      ),
    ).toBe(false);
    expect(geometry.setColumns([{ colId: "a", width: 100 }], 0)).toBe(true);
    expect(geometry.totalWidth()).toBe(100);
  });
});
