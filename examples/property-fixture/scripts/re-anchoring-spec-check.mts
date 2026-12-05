// Hand cases for the re-anchoring rules' screen oracle (spec/lib/re-anchoring-dom.ts):
// the run of rows the screen shows without a hole, the walk to the nearest
// surviving row, the ancestors, the group's data rows, the boundary edge row,
// and the spec's table of the row kinds a cursor can land on against the
// grid's `capabilitiesFor`, over every row kind. Run from examples/property-fixture:
//
//   node --experimental-strip-types scripts/re-anchoring-spec-check.mts
import assert from "node:assert/strict";
import test from "node:test";
import { capabilitiesFor } from "../../../packages/grid/src/core/types/capabilities.ts";
import type { LevelRowKind } from "../../../packages/grid/src/core/types/level-row.ts";
import {
  ancestorsOf, canHoldCursor, CELL_CURSOR_KINDS, edgeOf, firstMember, groupMembers, ROW_CURSOR_KINDS, runFrom, survivorNear,
  walkFrom, type DomLevel, type DomRow,
} from "../spec/lib/re-anchoring-dom.ts";

// Every row kind: a kind the grid adds fails the typecheck here until it is listed.
const EVERY_KIND: Record<LevelRowKind, true> = {
  data: true, rollup: true, opening: true, closing: true, subtotal: true, footer: true, phantom: true, group: true,
};
const KINDS = Object.keys(EVERY_KIND) as LevelRowKind[];

const row = (id: string, at: number, kind = "data", level = 0, open: boolean | null = null): DomRow => ({ id, kind, level, at, open });
const level = (rows: DomRow[], first = 2, last = rows.length ? rows[rows.length - 1]!.at : 1): DomLevel =>
  ({ path: "root", rows, first, last, parentPath: null, parentRowId: null });
const never = () => false;

test("the spec's kinds a cursor can land on are the grid's", () => {
  for (const kind of KINDS) {
    assert.equal(CELL_CURSOR_KINDS.indexOf(kind) >= 0, capabilitiesFor(kind).focusable, `cell cursor on ${kind}`);
    assert.equal(ROW_CURSOR_KINDS.indexOf(kind) >= 0, capabilitiesFor(kind).rowCursor, `row cursor on ${kind}`);
  }
});

test("walk: next survivor, else previous", () => {
  const old = level([row("a", 2), row("b", 3), row("c", 4), row("d", 5)]);
  assert.deepEqual(walkFrom(old, "b", 1, new Set(["a", "d"]), true, never), { to: "d", open: false });
  assert.deepEqual(walkFrom(old, "b", -1, new Set(["a", "d"]), true, never), { to: "a", open: false });
  // Nothing after: the end of the level, not a hole.
  assert.deepEqual(walkFrom(old, "c", 1, new Set(["a"]), true, never), { to: null, open: false });
});

test("walk: skips kinds the cursor cannot land on", () => {
  const old = level([row("a", 2), row("f", 3, "footer"), row("b", 4)]);
  assert.deepEqual(walkFrom(old, "a", 1, new Set(["f", "b"]), true, never), { to: "b", open: false });
  // A row cursor does not land on a subtotal; a cell cursor does.
  const sub = level([row("a", 2), row("s", 3, "subtotal"), row("b", 4)]);
  assert.equal(walkFrom(sub, "a", 1, new Set(["s", "b"]), false, never).to, "b");
  assert.equal(walkFrom(sub, "a", 1, new Set(["s", "b"]), true, never).to, "s");
});

test("walk: a hole, a window end and a still-displayed unmounted row are open", () => {
  const holed = level([row("a", 2), row("c", 4)], 2, 9);
  assert.deepEqual(walkFrom(holed, "a", 1, new Set(["c"]), true, never), { to: null, open: true });
  // The mounted rows stop short of the level's end.
  const window = level([row("a", 2), row("b", 3)], 2, 9);
  assert.deepEqual(walkFrom(window, "b", 1, new Set(["a"]), true, never), { to: null, open: true });
  assert.deepEqual(walkFrom(window, "a", -1, new Set(["b"]), true, never), { to: null, open: false });
  // "b" is not on screen now but the grid still displays it: not trusted.
  const old = level([row("a", 2), row("b", 3), row("c", 4)]);
  assert.deepEqual(walkFrom(old, "a", 1, new Set(["c"]), true, (id) => id === "b"), { to: null, open: true });
});

test("run: stops at a hole, says whether it reached the level's end", () => {
  const holed = level([row("a", 2), row("b", 3), row("d", 5), row("e", 6)], 2, 6);
  assert.deepEqual(runFrom(holed, 2, 1).rows.map((r) => r.id), ["b"]);
  assert.equal(runFrom(holed, 2, 1).toEnd, false);
  assert.deepEqual(runFrom(holed, 5, 1), { rows: [row("e", 6)], toEnd: true });
  assert.deepEqual(runFrom(holed, 3, -1), { rows: [row("a", 2)], toEnd: true });
  // From one past the level's first row: the edge.
  assert.deepEqual(runFrom(holed, 1, 1).rows.map((r) => r.id), ["a", "b"]);
});

test("ancestors: nearest earlier row with a smaller level", () => {
  const old = level([row("r", 2, "data", 1, true), row("x", 3, "data", 2, true), row("y", 4, "data", 3), row("z", 5, "data", 2), row("s", 6, "data", 1)]);
  assert.deepEqual(ancestorsOf(old, "y"), { ids: ["x", "r"], complete: true });
  assert.deepEqual(ancestorsOf(old, "z"), { ids: ["r"], complete: true });
  assert.deepEqual(ancestorsOf(old, "s"), { ids: [], complete: true });
  assert.deepEqual(ancestorsOf(level([row("a", 2), row("b", 3)]), "b"), { ids: [], complete: true });
});

test("ancestors: a hole above the row leaves the farther ones unknown", () => {
  // The parent "p" (row 4) is scrolled away; rows 6-7 are its descendants.
  const scrolled = level([row("q", 2, "data", 1, true), row("c", 6, "data", 3), row("y", 7, "data", 3)], 2, 9);
  assert.deepEqual(ancestorsOf(scrolled, "y"), { ids: [], complete: false });
  // A pinned row above the hole is not taken for an ancestor.
  const pinned = level([row("k", 3, "data", 2, false), row("c", 6, "data", 3), row("y", 7, "data", 3)], 2, 9);
  assert.deepEqual(ancestorsOf(pinned, "y"), { ids: [], complete: false });
  // The nearest ancestors before the hole are listed, still incomplete.
  const partial = level([row("p", 5, "data", 2, true), row("y", 6, "data", 3)], 2, 9);
  assert.deepEqual(ancestorsOf(partial, "y"), { ids: ["p"], complete: false });
});

test("survivor: next, else previous, unknown when a hole could hide a nearer one", () => {
  const old = level([row("a", 2), row("b", 3), row("c", 4), row("d", 5)]);
  assert.deepEqual(survivorNear(old, "b", new Set(["a", "d"]), true, never), { to: "d", known: true });
  assert.deepEqual(survivorNear(old, "d", new Set(["a"]), true, never), { to: "a", known: true });
  assert.deepEqual(survivorNear(old, "b", new Set([]), true, never), { to: null, known: true });
  const window = level([row("a", 2), row("b", 3)], 2, 9);
  assert.deepEqual(survivorNear(window, "b", new Set(["a"]), true, never), { to: "a", known: false });
});

test("group members: the data rows under the group row", () => {
  const old = level([
    row("g1", 2, "group", 1, true), row("a", 3, "data", 2), row("b", 4, "data", 2), row("g2", 5, "group", 1, true), row("c", 6, "data", 2),
  ]);
  assert.deepEqual(groupMembers(old, "g1"), { ids: ["a", "b"], complete: true });
  assert.deepEqual(groupMembers(old, "g2"), { ids: ["c"], complete: true });
  const collapsed = level([row("g1", 2, "group", 1, false), row("g2", 3, "group", 1, true)]);
  assert.equal(groupMembers(collapsed, "g1").complete, false);
  // Nested groups: the inner group's data rows are the outer group's too, its own row is not.
  const nested = level([row("g", 2, "group", 1, true), row("h", 3, "group", 2, true), row("a", 4, "data", 3), row("b", 5, "data", 2), row("g2", 6, "group", 1, true)]);
  assert.deepEqual(groupMembers(nested, "g"), { ids: ["a", "b"], complete: true });
  const cut = level([row("g", 2, "group", 1, true), row("a", 3, "data", 2)], 2, 9);
  assert.equal(groupMembers(cut, "g").complete, false);
});

test("first member: on screen now, else open when the grid still holds one", () => {
  const old = level([row("g", 2, "group", 1, true), row("a", 3, "data", 2), row("b", 4, "data", 2), row("n", 5, "data", 1)]);
  assert.deepEqual(firstMember(old, "g", new Set(["b", "n"]), never), { to: "b", open: false });
  assert.deepEqual(firstMember(old, "g", new Set(["n"]), never), { to: null, open: false });
  assert.deepEqual(firstMember(old, "g", new Set(["b"]), (id) => id === "a"), { to: null, open: true });
});

test("edge row of a level", () => {
  const whole = level([row("a", 2), row("f", 3, "footer")], 2, 3);
  assert.deepEqual(edgeOf(whole, "after", true), { row: "a", known: true });
  assert.deepEqual(edgeOf(whole, "before", true), { row: "a", known: true });
  const window = level([row("m", 5), row("n", 6)], 2, 20);
  assert.deepEqual(edgeOf(window, "after", true), { row: null, known: false });
  assert.deepEqual(edgeOf(window, "before", true), { row: null, known: false });
  assert.equal(canHoldCursor("footer", true), false);
});
