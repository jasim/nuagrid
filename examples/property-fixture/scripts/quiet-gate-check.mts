// Hand cases for the "nothing on top" gate the settled server rules share
// (spec/lib/nothing-on-top.ts `nothingOnTop`), run on the fake server's own store:
// a level is compared only once its last fetch was sent after the answer of
// every grid write, insert and remove that reaches it (a refusal the server
// never took in aside), with level keys read by the store's
// `levelKeyBelow`. Run from
// examples/property-fixture:
//
//   node --experimental-strip-types scripts/quiet-gate-check.mts
import assert from "node:assert/strict";
import test from "node:test";
import { createServerStore, type StoredNode } from "../src/sources/server-store.ts";
import { nothingOnTop } from "../spec/lib/nothing-on-top.ts";

const SHAPE = { rootLevel: "items", childLevels: { items: ["lines"], lines: [] }, parentKeyField: {} };
const node = (levelName: string, rowKey: string, children?: Record<string, StoredNode[]>): StoredNode => ({
  rowKey,
  levelName,
  columns: { id: rowKey, c: 0 },
  ...(children ? { children } : {}),
});
const store = () => createServerStore([node("items", "r", { lines: [node("lines", "l")] })], SHAPE, 1);

type Store = ReturnType<typeof store>;
/** A fetch of `levelKey` that arrives, is read and is answered at once. */
function fetched(s: Store, levelKey: string): void {
  const f = s.arrive({ origin: "grid", kind: "fetch", levelKey, rowKey: null, colId: null, value: null });
  s.readLevel(f);
  s.answer(f, { outcome: "stored", keys: [], whole: true });
}
const gate = (s: Store, levelKey: string) => nothingOnTop(s.ledger(0), levelKey, s.level(levelKey));

test("no fetch yet: not caught up", () => {
  assert.equal(gate(store(), "items"), false);
});

test("a fetch alone is caught up", () => {
  const s = store();
  fetched(s, "items");
  assert.equal(gate(s, "items"), true);
});

test("a write answered after the fetch arrived keeps the gate shut", () => {
  const s = store();
  const w = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r", colId: "c", value: 1 });
  fetched(s, "items");
  assert.equal(gate(s, "items"), false, "the write is still in flight");
  s.answer(w, s.applyGridWrite(w, 1, null));
  assert.equal(gate(s, "items"), false, "answered after the fetch arrived");
  fetched(s, "items");
  assert.equal(gate(s, "items"), true, "a fetch sent after the answer");
});

test("a write to a level below reaches the level above, not the reverse", () => {
  const s = store();
  fetched(s, "items");
  fetched(s, "items:r/lines");
  const w = s.arrive({ origin: "grid", kind: "write", levelKey: "items:r/lines", rowKey: "l", colId: "c", value: 1 });
  s.answer(w, s.applyGridWrite(w, 1, null));
  assert.equal(gate(s, "items"), false);
  assert.equal(gate(s, "items:r/lines"), false);
  fetched(s, "items:r/lines");
  assert.equal(gate(s, "items:r/lines"), true);
  assert.equal(gate(s, "items"), false);
});

test("a remove reaches the levels under the removed row", () => {
  const s = store();
  fetched(s, "items");
  fetched(s, "items:r/lines");
  const d = s.arrive({ origin: "grid", kind: "delete", levelKey: "items", rowKey: "r", colId: null, value: null });
  s.answer(d, s.applyGridDelete(d));
  assert.equal(gate(s, "items:r/lines"), false);
  fetched(s, "items:r/lines");
  assert.equal(gate(s, "items:r/lines"), true);
});

test("an insert keeps its level shut until a fetch sent after its answer", () => {
  const s = store();
  fetched(s, "items");
  const i = s.arrive({ origin: "grid", kind: "insert", levelKey: "items", rowKey: "n", colId: null, value: null });
  assert.equal(gate(s, "items"), false, "the insert is still in flight");
  s.answer(i, s.applyGridInsert(i, "items", { rowKey: "n", columns: { c: 0 } }, undefined, null).verdict);
  assert.equal(gate(s, "items"), false, "answered after the fetch arrived");
  fetched(s, "items");
  assert.equal(gate(s, "items"), true);
});

test("a refusal the server never took in changes nothing: the gate stays open", () => {
  const s = store();
  fetched(s, "items");
  const w = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r", colId: "c", value: 1 });
  assert.equal(gate(s, "items"), false, "in flight");
  s.answer(w, { outcome: "refused" });
  assert.equal(gate(s, "items"), true);
});

test("a refusal the server took in first (store-then-refuse) keeps the gate shut", () => {
  const s = store();
  fetched(s, "items");
  const i = s.arrive({ origin: "grid", kind: "insert", levelKey: "items", rowKey: "n", colId: null, value: null });
  s.applyGridInsert(i, "items", { rowKey: "n", columns: { c: 0 } }, undefined, null);
  s.answer(i, { outcome: "refused" });
  assert.equal(gate(s, "items"), false);
  fetched(s, "items");
  assert.equal(gate(s, "items"), true);
});

test("a remove reaches the levels under its own row only, not under a row whose key extends it", () => {
  const s = store();
  fetched(s, "items:r-10/lines");
  const d = s.arrive({ origin: "grid", kind: "delete", levelKey: "items", rowKey: "r-1", colId: null, value: null });
  s.answer(d, s.applyGridDelete(d));
  assert.equal(gate(s, "items:r-10/lines"), true);
});

test("a call to a level whose name extends another's does not reach it", () => {
  const s = store();
  fetched(s, "items");
  const w = s.arrive({ origin: "grid", kind: "write", levelKey: "items2", rowKey: "r", colId: "c", value: 1 });
  s.answer(w, s.applyGridWrite(w, 1, null));
  assert.equal(gate(s, "items"), true);
});
