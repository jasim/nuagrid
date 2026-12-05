// Hand cases for the fake server's store and ledger
// (src/sources/server-store.ts): out-of-band changes at every tier, by key,
// on flat, tree and nested data, and the ledger's ticks, outcomes and level
// summaries. Run from examples/property-fixture:
//
//   node --experimental-strip-types scripts/server-store-check.mts
//
// Exits 1 if any case disagrees.
import { LEDGER_SIZE, createServerStore, levelKeyOf, type StoredNode } from "../src/sources/server-store.ts";

let bad = 0;
let cases = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  cases++;
  if (!ok) {
    bad++;
    console.log("FAIL", name, detail === undefined ? "" : JSON.stringify(detail));
  }
}

const row = (levelName: string, rowKey: string, extra: Record<string, unknown> = {}, children?: Record<string, StoredNode[]>): StoredNode => ({
  rowKey,
  levelName,
  columns: { id: rowKey, name: "n " + rowKey, qty: 1, ...extra },
  ...(children ? { children } : {}),
});

// Flat, with a ledger-kind row that is never a target.
{
  const s = createServerStore(
    [{ rowKey: "opening", levelName: "items", kind: "opening", columns: { id: "opening" } }, row("items", "r-0"), row("items", "r-1")],
    { rootLevel: "items", childLevels: {}, parentKeyField: {} },
    1,
  );
  const w = s.outsideWrite({ tier: 0, index: 3 }, "name", "changed");
  check("flat write picks index mod data rows", w.ok && w.rowKey === "r-1" && w.before === "n r-1", w);
  check("flat write stored", s.rows("items")!.find((r) => r.rowKey === "r-1")!.columns.name === "changed");
  check("flat write refuses id", !s.outsideWrite({ tier: 0, index: 0 }, "id", "x").ok);
  check("flat write refuses unknown column", !s.outsideWrite({ tier: 0, index: 0 }, "nope", 1).ok);
  check("flat write refuses objects", !s.outsideWrite({ tier: 0, index: 0 }, "name", { a: 1 }).ok);
  check("flat has no tier 1", !s.outsideDelete({ tier: 1, index: 0 }).ok);
  check("flat has no tier-1 insert", !s.outsideInsert({ tier: 1, index: 0 }).ok);
  const i = s.outsideInsert({ tier: 0, index: 1 });
  check("flat insert at position", i.ok && s.rows("items")![1]!.rowKey === "x-1", s.rows("items"));
  check("flat insert copies a row's columns", i.ok && (i.value as Record<string, unknown>).qty === 1 && (i.value as Record<string, unknown>).id === "x-1");
  const d = s.outsideDelete({ rowKey: "r-0" });
  check("flat delete by key", d.ok && !s.rows("items")!.some((r) => r.rowKey === "r-0"), s.rows("items"));
  check("delete of a missing row", !s.outsideDelete({ rowKey: "r-0" }).ok);
  const sum = s.level("items");
  check("summary marks the last outside change", sum.lastOutside === s.tick() && sum.fetches === 0, sum);
  // A grid fetch after the change, answered.
  const f = s.arrive({ origin: "grid", kind: "fetch", levelKey: "items", rowKey: null, colId: null, value: { sort: [] } });
  check("fetch arrives after the change", f.arrival > sum.lastOutside);
  check("a fetch in flight is the level's pending latest fetch", s.level("items").lastFetch!.outcome === "pending" && s.level("items").lastFetch!.answer === null, s.level("items"));
  const w2 = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r-1", colId: "qty", value: 5 });
  s.noteFault(w2, "failRate");
  s.answer(w2, { outcome: "refused" });
  s.answer(f, { outcome: "stored", keys: ["opening", "x-1", "r-1"] });
  const after = s.level("items");
  check("fetch counted and answered", after.fetches === 1 && after.lastAnsweredArrival === f.arrival && after.lastFetch!.answer === f.answer, after);
  const ledger = s.ledger(0);
  check("ledger in arrival order", ledger.map((e) => e.arrival).join() === ledger.map((e) => e.arrival).sort((a, b) => a - b).join(), ledger);
  check("ledger keeps faults and keys", ledger.some((e) => e.kind === "write" && e.faults[0] === "failRate") && ledger.some((e) => e.kind === "fetch" && e.keys!.length === 3));
  check("ledger since a tick", s.ledger(w2.arrival).length === 2, s.ledger(w2.arrival));
  check("ledger entries carry gen", ledger.every((e) => e.gen === 1));
}

// A tree level: tiers by depth, children inserted under their parent,
// deletes take descendants.
{
  const s = createServerStore(
    [
      row("items", "r-0", { parent_id: null }),
      row("items", "r-0-0", { parent_id: "r-0" }),
      row("items", "r-0-0-0", { parent_id: "r-0-0" }),
      row("items", "r-1", { parent_id: null }),
    ],
    { rootLevel: "items", childLevels: {}, parentKeyField: { items: "parent_id" } },
    2,
  );
  check("tree tier 2", s.outsideWrite({ tier: 2, index: 0 }, "qty", 9).ok && s.rows("items")![2]!.columns.qty === 9);
  check("tree refuses parent key", !s.outsideWrite({ tier: 1, index: 0 }, "parent_id", null).ok);
  const i = s.outsideInsert({ tier: 1, index: 1 });
  const keys = s.rows("items")!.map((r) => r.rowKey);
  check("tree insert under the picked parent", i.ok && (i.value as Record<string, unknown>).parent_id === "r-1" && keys.indexOf("x-1") === keys.indexOf("r-1") + 1, keys);
  const u = s.outsideInsert({ under: "r-0-0" });
  const keysU = s.rows("items")!.map((r) => r.rowKey);
  check("tree insert under a row by key", u.ok && (u.value as Record<string, unknown>).parent_id === "r-0-0" && keysU.indexOf(u.rowKey) === keysU.indexOf("r-0-0") + 1, keysU);
  check("under target does not write or delete", !s.outsideWrite({ under: "r-0" }, "qty", 1).ok && !s.outsideDelete({ under: "r-0" }).ok);
  const d = s.outsideDelete({ rowKey: "r-0" });
  check("tree delete takes descendants", d.ok && d.removed!.join() === "r-0,r-0-0,x-2,r-0-0-0" && s.rows("items")!.length === 2, d);
}

// Nested levels: child-level changes and a parent deleted with its lists.
{
  const notes = [row("notes", "r-0-0-0")];
  const s = createServerStore(
    [row("items", "r-0", {}, { lines: [row("lines", "r-0-0", {}, { notes })] }), row("items", "r-1", {}, { lines: [] })],
    { rootLevel: "items", childLevels: { items: ["lines"], lines: ["notes"] }, parentKeyField: {} },
    3,
  );
  const w = s.outsideWrite({ tier: 2, index: 0 }, "name", "deep");
  check("nested tier 2 write", w.ok && w.levelKey === "items:r-0/lines:r-0-0/notes", w);
  check("nested rows of a child level", s.rows("items:r-0/lines:r-0-0/notes")![0]!.columns.name === "deep");
  check("child level summary", s.level("items:r-0/lines:r-0-0/notes").lastOutside > 0 && s.level("items").lastOutside === 0);
  const i = s.outsideInsert({ tier: 1, index: 1 });
  check("nested insert into an empty child list", i.ok && i.levelKey === "items:r-1/lines" && s.rows("items:r-1/lines")!.length === 1, i);
  const ib = s.outsideInsert({ rowKey: "r-0-0" });
  check("nested insert beside a row", ib.ok && ib.levelKey === "items:r-0/lines" && s.rows("items:r-0/lines")![1]!.rowKey === ib.rowKey, ib);
  const u = s.outsideInsert({ under: "r-0-0" });
  check("nested insert under a row by key", u.ok && u.levelKey === "items:r-0/lines:r-0-0/notes" && s.rows(u.levelKey)![0]!.rowKey === u.rowKey, u);
  const d = s.outsideDelete({ rowKey: "r-0" });
  check("nested parent delete", d.ok && s.rows("items")!.length === 1);
  check("deleted parent's levels read null", s.rows("items:r-0/lines") === null && s.rows("items:r-0/lines:r-0-0/notes") === null);
  check("missing tier", !s.outsideWrite({ tier: 3, index: 0 }, "name", "x").ok);
  check("bad target", !s.outsideDelete({ tier: -1, index: 0 }).ok);
}

// The grid's own calls: applied by the store, outcomes in the ledger, keys
// built once and never misread.
{
  const s = createServerStore(
    [row("items", "r-0", {}, { lines: [row("lines", "r-0-0")] }), row("items", "r-1")],
    { rootLevel: "items", childLevels: { items: ["lines"] }, parentKeyField: {} },
    5,
  );
  const linesKey = levelKeyOf([{ levelName: "items", rowKey: "r-0" }], "lines");
  check("level key format", linesKey === "items:r-0/lines" && levelKeyOf([], "items") === "items", linesKey);
  check("unknown keys read null", s.rows("") === null && s.rows("lines") === null && s.rows("items:r-9/lines") === null);
  check("a stored parent with no child list reads empty", s.rows("items:r-1/lines")!.length === 0);
  check("reading a level records nothing", s.level("nowhere").fetches === 0 && s.ledger(0).length === 0);
  const w = s.arrive({ origin: "grid", kind: "write", levelKey: linesKey, rowKey: "r-0-0", colId: "qty", value: 7 });
  s.answer(w, s.applyGridWrite(w, 7, null));
  check("grid write stored", w.outcome === "stored" && s.rows(linesKey)![0]!.columns.qty === 7 && w.applied === w.answer! - 1, w);
  const wd = s.arrive({ origin: "grid", kind: "write", levelKey: linesKey, rowKey: "r-0-0", colId: "qty", value: 8 });
  s.answer(wd, s.applyGridWrite(wd, 8, "drop-writes"));
  check("grid write dropped", wd.outcome === "dropped" && wd.faults[0] === "drop-writes" && s.rows(linesKey)![0]!.columns.qty === 7, wd);
  const wn = s.arrive({ origin: "grid", kind: "write", levelKey: linesKey, rowKey: "nope", colId: "qty", value: 1 });
  s.answer(wn, s.applyGridWrite(wn, 1, null));
  check("grid write of a missing row", wn.outcome === "no-row", wn);
  const ins = s.arrive({ origin: "grid", kind: "insert", levelKey: "items:r-1/lines", rowKey: "d-1", colId: null, value: { name: "a" } });
  const inserted = s.applyGridInsert(ins, "lines", { rowKey: "d-1", columns: { name: "a" } }, undefined, null);
  s.answer(ins, inserted.verdict);
  check("grid insert attaches a new child list", ins.outcome === "stored" && inserted.stored.columns.id === "d-1" && s.rows("items:r-1/lines")![0]!.rowKey === "d-1", ins);
  const dropIns = s.arrive({ origin: "grid", kind: "insert", levelKey: "items:r-1/lines", rowKey: "d-3", colId: null, value: {} });
  const dropAnswer = s.applyGridInsert(dropIns, "lines", { rowKey: "d-3", columns: {} }, undefined, "drop-inserts");
  s.answer(dropIns, dropAnswer.verdict);
  check("grid insert dropped", dropIns.outcome === "dropped" && dropIns.faults.join() === "drop-inserts" && dropAnswer.stored.rowKey === "d-3" && !s.rows("items:r-1/lines")!.some((r) => r.rowKey === "d-3"), dropIns);
  s.outsideDelete({ rowKey: "r-0" });
  const orphan = s.arrive({ origin: "grid", kind: "insert", levelKey: linesKey, rowKey: "d-2", colId: null, value: {} });
  const answered = s.applyGridInsert(orphan, "lines", { rowKey: "d-2", columns: {} }, 0, null);
  s.answer(orphan, answered.verdict);
  check("grid insert under a deleted parent is no-row", orphan.outcome === "no-row" && answered.stored.rowKey === "d-2" && s.rows(linesKey) === null, orphan);
  const del = s.arrive({ origin: "grid", kind: "delete", levelKey: "items", rowKey: "r-1", colId: null, value: null });
  s.answer(del, s.applyGridDelete(del));
  check("grid delete", del.outcome === "stored" && del.keys!.join() === "r-1" && s.rows("items")!.length === 0, del);
  const f = s.arrive({ origin: "grid", kind: "fetch", levelKey: "items", rowKey: null, colId: null, value: {} });
  check("a fetch reads its level", s.readLevel(f).length === 0 && f.applied === f.arrival, f);
  s.answer(f, { outcome: "stored", keys: [], whole: true });
  check("fetch answered whole", s.level("items").lastFetch!.whole === true && s.level("items").lastFetch!.outcome === "stored");
  const f2 = s.arrive({ origin: "grid", kind: "fetch", levelKey: "items", rowKey: null, colId: null, value: {} });
  check("a new fetch is not whole until answered", s.level("items").lastFetch!.whole === false);
  s.answer(f2, { outcome: "stored", keys: [], whole: false });
  check("fetch answered with a slice", s.level("items").lastFetch!.whole === false && s.level("items").lastFetch!.answer === f2.answer);
}

// Two fetches of a level in flight: the summary's latest fetch is the later
// one, still pending when the earlier is answered, and answered with it.
{
  const s = createServerStore([row("items", "r-0")], { rootLevel: "items", childLevels: {}, parentKeyField: {} }, 3);
  const older = s.arrive({ origin: "grid", kind: "fetch", levelKey: "items", rowKey: null, colId: null, value: {} });
  const newer = s.arrive({ origin: "grid", kind: "fetch", levelKey: "items", rowKey: null, colId: null, value: {} });
  s.answer(older, { outcome: "stored", keys: ["r-0"], whole: true });
  const mid = s.level("items");
  check("an earlier fetch answered leaves the latest pending", mid.lastFetch!.arrival === newer.arrival && mid.lastFetch!.outcome === "pending" && mid.lastAnsweredArrival === older.arrival, mid);
  s.answer(newer, { outcome: "refused" });
  const end = s.level("items");
  check("the latest fetch answered, even refused, is no longer pending", end.lastFetch!.outcome === "refused" && end.lastFetch!.answer === newer.answer, end);
}

// Taken in before the answer: the store changes in take-in order, whatever
// order the answers come back in; faults are kept in the order noted.
{
  const s = createServerStore([row("items", "r-0")], { rootLevel: "items", childLevels: {}, parentKeyField: {} }, 7);
  const first = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r-0", colId: "qty", value: 1 });
  const v1 = s.applyGridWrite(first, 1, null);
  const second = s.arrive({ origin: "grid", kind: "write", levelKey: "items", rowKey: "r-0", colId: "qty", value: 2 });
  const v2 = s.applyGridWrite(second, 2, null);
  check("applied when taken in", first.applied === first.arrival && second.applied === second.arrival && first.outcome === "pending", first);
  s.answer(second, v2);
  s.answer(first, v1);
  check("store keeps the later take-in", s.rows("items")![0]!.columns.qty === 2 && first.answer! > second.answer!);
  const hung = s.arrive({ origin: "grid", kind: "delete", levelKey: "items", rowKey: "r-0", colId: null, value: null });
  s.noteFault(hung, "hang");
  check("a fault is noted while pending", s.ledger(0).some((e) => e.arrival === hung.arrival && e.outcome === "pending" && e.faults.join() === "hang" && e.applied === null));
  s.noteFault(hung, "removeFail");
  s.answer(hung, { outcome: "refused" });
  check("faults kept in the order noted", hung.faults.join() === "hang,removeFail" && hung.applied === null && s.rows("items")!.length === 1, hung);
  const o = s.outsideWrite({ tier: 0, index: 0 }, "qty", 3);
  check("an outside change is taken in at arrival", o.ok && s.ledger(0).some((e) => e.origin === "outside" && e.applied === e.arrival));
}

// Tree rows carry their parent key.
{
  const s = createServerStore(
    [row("items", "r-0", { parent_id: null }), row("items", "r-0-0", { parent_id: "r-0" })],
    { rootLevel: "items", childLevels: {}, parentKeyField: { items: "parent_id" } },
    6,
  );
  const keys = s.rows("items")!.map((r) => r.parentKey);
  check("tree parent keys", keys[0] === null && keys[1] === "r-0", keys);
}

// The ledger is bounded; the level summary is not.
{
  const s = createServerStore([row("items", "r-0")], { rootLevel: "items", childLevels: {}, parentKeyField: {} }, 4);
  for (let k = 0; k < LEDGER_SIZE + 20; k++) s.outsideWrite({ tier: 0, index: 0 }, "qty", k);
  check("ledger bounded", s.ledger(0).length === LEDGER_SIZE && s.ledgerDropped() === 20);
  check("summary survives", s.level("items").lastOutside === s.tick());
}

console.log(bad === 0 ? `server-store: all ${cases} cases agree` : `server-store: ${bad} of ${cases} cases disagree`);
process.exit(bad === 0 ? 0 : 1);
