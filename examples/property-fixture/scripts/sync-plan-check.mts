// The plans of the sync design's reference model (model/sync-model.ts), read
// as text. Each story is a short run of events in a small world. Under each
// event is the plan the grid makes for it: the steps, in order, each with
// the rule that produced it. A story fails when a plan changes.
//
// The stories together must use every rule in the model's RULES, so a rule
// can't be added without a plan that shows it.
//
// Run from examples/property-fixture:
//
//   node --experimental-strip-types --test scripts/sync-plan-check.mts
//
// To see the plans as the model makes them now, for a new story or after a
// change to the design:
//
//   SYNC_PLAN_PRINT=1 node --experimental-strip-types scripts/sync-plan-check.mts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkState, describeEvent, describePlan } from "../model/sync-invariants.ts";
import { initial, RULES, step, type Event, type Key, type Path, type Result, type Scope, type Val } from "../model/sync-model.ts";

// ------------------------------------------------------------------ worlds

const anything = { remove: true, retryKeep: true, query: true, expand: true, refuseValid: true, restate: true, lose: true, close: true, thrown: true };
const world = { strict: false, values: [1, 2], invalid: null, budget: { user: 99, fetch: 99, other: 9 }, allow: anything };

// One level: row a, and a draft n the user can add. A query can hide a.
const flat: Scope = { ...world, name: "flat", server: { "": { a: 0 } }, live: [""], details: [], drafts: { "": ["n"] }, tree: {}, filters: { "": "a" } };
// A master row a with its detail level, which holds row e.
const levels: Scope = { ...world, name: "levels", server: { "": { a: 0 }, a: { e: 0 } }, live: ["", "a"], details: ["a"], drafts: {}, tree: {}, filters: {} };
// The levels world, where the root opted out of refreshing on a write below.
const optOut: Scope = { ...levels, name: "opt-out", optOut: [""] };
// The flat world, with a host that checks unknown ops itself.
const resolver: Scope = { ...flat, name: "resolver", resolver: true };
// The flat world, with a server that assigns new rows' keys.
const serverKeys: Scope = { ...flat, name: "server-keys", serverKeys: true };
// The levels world, where the server computes footers and the master row's
// d, and an answer with values restates them (ruling 23); and the same with
// the root opted out of refreshing on a write below it.
const derived: Scope = { ...levels, name: "derived", derived: true };
const derivedOptOut: Scope = { ...optOut, name: "derived-opt-out", derived: true };
// The flat world with a second column, y (ruling 22).
const columns: Scope = { ...flat, name: "columns", columns: ["x", "y"] };
// A tree level: row a, with b below it.
const tree: Scope = { ...world, name: "tree", server: { "": { a: 0, b: 0 } }, live: [""], details: [], drafts: {}, tree: { "": { b: "a" } }, filters: {} };

// ------------------------------------------------------------------ events

const edit = (path: Path, key: Key, v: Val): Event => ({ e: "edit", path, key, v });
const editY = (path: Path, key: Key, v: Val): Event => ({ e: "edit", path, key, v, c: "y" });
const otherY = (path: Path, key: Key, v: Val): Event => ({ e: "other", path, key, v, c: "y" });
const remove = (path: Path, key: Key): Event => ({ e: "remove", path, key });
const removeBranch = (path: Path, key: Key): Event => ({ e: "removeBranch", path, key });
const newDraft = (path: Path, key: Key): Event => ({ e: "newDraft", path, key });
const save = (path: Path, key: Key): Event => ({ e: "save", path, key });
// The host's calls that return a promise of the write (ruling 24).
const savePromised = (path: Path, key: Key): Event => ({ e: "save", path, key, promise: true });
const removePromised = (path: Path, key: Key): Event => ({ e: "remove", path, key, promise: true });
const discard = (path: Path, key: Key): Event => ({ e: "discard", path, key });
const retry = (opId: number): Event => ({ e: "retry", opId });
const keep = (opId: number): Event => ({ e: "keep", opId });
const query = (path: Path): Event => ({ e: "query", path });
const expand = (path: Path): Event => ({ e: "expand", path });
const collapse = (path: Path): Event => ({ e: "collapse", path });
const close = (): Event => ({ e: "close" });
const fetch = (path: Path): Event => ({ e: "fetch", path });
const serve = (path: Path): Event => ({ e: "serve", path });
const land = (path: Path): Event => ({ e: "land", path });
const deliver = (opId: number): Event => ({ e: "deliver", opId, refuse: false });
const refuse = (opId: number): Event => ({ e: "deliver", opId, refuse: true });
const answer = (...results: Result[]): Event => ({ e: "answer", results });
const lose = (opId: number): Event => ({ e: "lose", opId });
const failFetch = (path: Path): Event => ({ e: "failFetch", path });
const due = (path: Path, why: "quiet" | "maxWait" | "atOnce"): Event => ({ e: "due", path, why });
const editor = (path: Path, open: boolean): Event => ({ e: "editor", path, open });
const resolved = (...results: [number, "applied" | "notApplied" | "stillUnknown"][]): Event => ({
  e: "resolved",
  results: results.map(([opId, r]) => ({ opId, r })),
});

// ----------------------------------------------------------------- stories

const print = process.env.SYNC_PLAN_PRINT === "1";
const used = new Set<string>();

// The events of a story, each followed by its plan. Every step along the
// way must pass the model's own checks.
function transcript(scope: Scope, events: Event[]): string {
  let s = initial(scope);
  const lines: string[] = [];
  for (const ev of events) {
    const r = step(s, ev, scope);
    s = r.s;
    assert.deepEqual(r.violations, [], describeEvent(ev));
    assert.equal(checkState(s), null, describeEvent(ev));
    for (const st of r.plan) if (st.step !== "ghost") used.add(st.rule);
    lines.push(describeEvent(ev), ...describePlan(r.plan).map((line) => `    ${line}`));
  }
  return lines.join("\n");
}

// The stories, for a checker that runs them against something else (the
// kernel, in sync-kernel-check.mts). Imported, this file registers no tests.
export const stories: { name: string; scope: Scope; events: Event[] }[] = [];
const main = process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split("/").pop()!);

function story(name: string, scope: Scope, events: Event[], expected: string): void {
  stories.push({ name, scope, events });
  if (!main) return;
  if (print) {
    console.log(`--- ${name}\n${transcript(scope, events)}\n`);
    return;
  }
  test(name, () => assert.equal(transcript(scope, events), expected.trim()));
}

story(
  "an edit is a set, it goes out at once, and it leaves once a fetch includes it",
  flat,
  [edit("", "a", 1), deliver(1), answer("ok"), fetch(""), serve(""), land("")],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
request for op 1 reaches the server
commit answered: ok
    received @3             [answer.received]
    outcome #1 answered@3   [answer.fulfilled]
    emit saved #1 set :a=1  [host.saved]
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5         [land]
    drop #1 notNeeded  [release]
`,
);

story(
  "a second edit to a cell that is waiting to go out takes the first one's place",
  flat,
  [edit("", "a", 1), edit("", "a", 2), edit("", "a", 1)],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
user sets :a to 2
    make #2 set :a=2, queued  [edit.set]
user sets :a to 1
    drop #2 coalesced by #3   [edit.coalesce]
    make #3 set :a=1, queued  [edit.set]
`,
);

story(
  "a timeout leaves a set unknown, and a fetch that shows its value confirms it",
  flat,
  [edit("", "a", 1), deliver(1), answer("unknown"), fetch(""), serve(""), land("")],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
request for op 1 reaches the server
commit answered: unknown
    received @3           [answer.received]
    outcome #1 unknown@3  [answer.unknown]
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                          [land]
    outcome #1 answered@3 by the fetch  [land.confirms-set]
    drop #1 notNeeded                   [release]
    emit saved #1 set :a=1              [host.saved]
`,
);

story(
  "a set the grid couldn't confirm: the user retries it",
  flat,
  [edit("", "a", 1), answer("unknown"), lose(1), fetch(""), serve(""), land(""), retry(1)],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
commit answered: unknown
    received @3           [answer.received]
    outcome #1 unknown@3  [answer.unknown]
request for op 1 is lost for good
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                                 [land]
    emit failed #1 set :a=1, couldn't confirm  [host.failed]
user retries op 1
    make #2 set :a=1, queued  [retry.set]
    drop #1 replaced by #2    [replace]
    send "" [#2] @6           [commit.next]
`,
);

story(
  "a set the grid couldn't confirm: the user keeps the server's value",
  flat,
  [edit("", "a", 1), answer("unknown"), lose(1), fetch(""), serve(""), land(""), keep(1)],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
commit answered: unknown
    received @3           [answer.received]
    outcome #1 unknown@3  [answer.unknown]
request for op 1 is lost for good
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                                 [land]
    emit failed #1 set :a=1, couldn't confirm  [host.failed]
user keeps the server value over op 1
    drop #1 keptServerValue  [keep]
`,
);

story(
  "the host is told failed when a mark appears, not while it stands, and again when it comes back",
  flat,
  [
    edit("", "a", 1),
    answer("unknown"),
    lose(1),
    fetch(""),
    serve(""),
    land(""),
    fetch(""),
    serve(""),
    land(""),
    query(""),
    serve(""),
    land(""),
    query(""),
    serve(""),
    land(""),
  ],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
commit answered: unknown
    received @3           [answer.received]
    outcome #1 unknown@3  [answer.unknown]
request for op 1 is lost for good
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                                 [land]
    emit failed #1 set :a=1, couldn't confirm  [host.failed]
grid sends a fetch at ""
    fetch "" @6  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @7  [land]
user changes the query at ""
    query "" hides a, epoch 2  [query]
    fetch "" @8                [query]
server serves the fetch at ""
fetch at "" lands
    land "" @9  [land]
user changes the query at ""
    query "" shows every row, epoch 3  [query]
    fetch "" @10                       [query]
server serves the fetch at ""
fetch at "" lands
    land "" @11                                [land]
    emit failed #1 set :a=1, couldn't confirm  [host.failed]
`,
);

story(
  "a set the server refuses while a later set to its cell waits is replaced, and the host is told nothing",
  flat,
  [edit("", "a", 1), edit("", "a", 2), refuse(1), answer("refused")],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
user sets :a to 2
    make #2 set :a=2, queued  [edit.set]
server refuses op 1
commit answered: refused
    received @3             [answer.received]
    outcome #1 refused      [answer.refused]
    drop #1 replaced by #2  [replace]
    send "" [#2] @4         [commit.next]
`,
);

story(
  "a remove the grid couldn't confirm: the user retries it",
  flat,
  [remove("", "a"), answer("unknown"), lose(1), fetch(""), serve(""), land(""), retry(1)],
  `
user removes :a
    make #1 remove :a, queued  [remove]
    send "" [#1] @2            [commit.next]
commit answered: unknown
    received @3           [answer.received]
    outcome #1 unknown@3  [answer.unknown]
request for op 1 is lost for good
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                                  [land]
    emit failed #1 remove :a, couldn't confirm  [host.failed]
user retries op 1
    drop #1 retried by #2      [retry.remove]
    make #2 remove :a, queued  [retry.remove]
    send "" [#2] @6            [commit.next]
`,
);

story(
  "a new row is a draft the user edits, then saves",
  flat,
  [newDraft("", "n"), edit("", "n", 2), save("", "n"), deliver(2), answer("ok")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user sets :n to 2
    edit the row of #1 to 2  [edit.draft]
user saves draft :n
    requeue #1 as #2 insert :n=2  [save.insert]
    send "" [#2] @2               [commit.next]
request for op 2 reaches the server
commit answered: ok
    received @3                [answer.received]
    outcome #2 answered@3      [answer.fulfilled]
    emit saved #2 insert :n=2  [host.saved]
`,
);

story(
  "saving a draft whose insert is already out adds nothing",
  flat,
  [newDraft("", "n"), save("", "n"), save("", "n")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
user saves draft :n
`,
);

story(
  "the server refuses an insert with a set waiting behind it, and the user fixes the draft",
  flat,
  [newDraft("", "n"), save("", "n"), edit("", "n", 2), refuse(2), answer("refused"), edit("", "n", 1), save("", "n")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
user sets :n to 2
    make #3 set :n=2, queued  [edit.set]
server refuses op 2
commit answered: refused
    received @3                           [answer.received]
    outcome #2 refused                    [answer.refused]
    outcome #3 refused locally            [insert.local-refusal]
    emit failed #2 insert :n=1, rejected  [host.failed]
user sets :n to 1
    edit the row of #2 to 1    [edit.draft]
    drop #3 draftEdited by #2  [edit.draft-clears-refused]
user saves draft :n
    requeue #2 as #4 insert :n=1  [save.insert]
    send "" [#4] @4               [commit.next]
`,
);

story(
  "a draft that may have been saved is saved again, and the server refuses the second attempt",
  flat,
  [newDraft("", "n"), save("", "n"), edit("", "n", 2), answer("unknown"), save("", "n"), refuse(4), answer("refused")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
user sets :n to 2
    make #3 set :n=2, queued  [edit.set]
commit answered: unknown
    received @3           [answer.received]
    outcome #2 unknown@3  [answer.unknown]
user saves draft :n
    requeue #2 as #4 insert :n=2, an earlier attempt in doubt since @3  [save.insert]
    requeue #3 as #5 set :n=2                                           [save.dependent]
    send "" [#4] @4                                                     [commit.next]
server refuses op 4
commit answered: refused
    received @5                           [answer.received]
    outcome #4 unknown@5 (refused again)  [insert.refused-again]
    emit failed #4 insert :n=2, rejected  [host.failed]
`,
);

story(
  "a fetch that shows the key of a draft that may have been saved retires it as saved",
  flat,
  [newDraft("", "n"), save("", "n"), deliver(2), answer("unknown"), fetch(""), serve(""), land("")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
request for op 2 reaches the server
commit answered: unknown
    received @3           [answer.received]
    outcome #2 unknown@3  [answer.unknown]
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                             [land]
    outcome #2 answered@3 =1 by the fetch  [land.retires-insert]
    drop #2 notNeeded                      [release]
    emit saved #2 insert :n=1              [host.saved]
`,
);

story(
  "a draft whose save is in doubt asks the user once a fetch has landed without its key",
  flat,
  [newDraft("", "n"), save("", "n"), answer("unknown"), lose(2), fetch(""), serve(""), land("")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
commit answered: unknown
    received @3           [answer.received]
    outcome #2 unknown@3  [answer.unknown]
request for op 2 is lost for good
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                                       [land]
    emit failed #2 insert :n=1, may have been saved  [host.failed]
`,
);

story(
  "a host throws after the server saved an insert: a fetch showing the key frees the set refused with it",
  flat,
  [newDraft("", "n"), save("", "n"), edit("", "n", 2), deliver(2), answer("thrown"), fetch(""), serve(""), land("")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
user sets :n to 2
    make #3 set :n=2, queued  [edit.set]
request for op 2 reaches the server
commit answered: thrown
    received @3                           [answer.received]
    outcome #2 refused                    [answer.refused]
    outcome #3 refused locally            [insert.local-refusal]
    emit failed #2 insert :n=1, rejected  [host.failed]
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                             [land]
    outcome #2 answered@5 =1 by the fetch  [retire.refused-insert]
    outcome #3 queued                      [retire.requeue]
    send "" [#3] @6                        [commit.next]
    emit saved #2 insert :n=1              [host.saved]
`,
);

story(
  "a host throws after the server saved an insert, and the user edits the rejected draft before a fetch shows the key",
  flat,
  [newDraft("", "n"), save("", "n"), deliver(2), answer("thrown"), edit("", "n", 2), fetch(""), serve(""), land("")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
request for op 2 reaches the server
commit answered: thrown
    received @3                           [answer.received]
    outcome #2 refused                    [answer.refused]
    emit failed #2 insert :n=1, rejected  [host.failed]
user sets :n to 2
    edit the row of #2 to 2  [edit.draft]
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                             [land]
    outcome #2 answered@5 =1 by the fetch  [retire.refused-insert]
    make #3 set :n=2, queued               [retire.resend-edit]
    send "" [#3] @6                        [commit.next]
    emit saved #2 insert :n=1              [host.saved]
`,
);

story(
  "removing a draft that was never sent discards it",
  flat,
  [newDraft("", "n"), remove("", "n")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user removes :n
    drop #1 discarded  [remove.discards-draft]
`,
);

story(
  "removing a draft whose insert is out is a remove behind it, and a refusal of the insert leaves nothing to remove",
  flat,
  [newDraft("", "n"), save("", "n"), remove("", "n"), refuse(2), answer("refused")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
user removes :n
    make #3 remove :n, queued  [remove]
server refuses op 2
commit answered: refused
    received @3                    [answer.received]
    drop #3 nothingToRemove by #2  [insert.refused-nothing-to-remove]
    drop #2 nothingToRemove        [insert.refused-nothing-to-remove]
`,
);

story(
  "discarding a draft drops its insert and the sets held behind it",
  flat,
  [newDraft("", "n"), save("", "n"), answer("unknown"), edit("", "n", 2), discard("", "n")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
commit answered: unknown
    received @3           [answer.received]
    outcome #2 unknown@3  [answer.unknown]
user sets :n to 2
    make #3 set :n=2, queued  [edit.set]
user discards draft :n
    drop #3 discarded by #2  [discard]
    drop #2 discarded        [discard]
`,
);

story(
  "removing a master row closes its detail level, and a refusal opens it again",
  levels,
  [remove("", "a"), refuse(1), answer("refused")],
  `
user removes :a
    make #1 remove :a, queued                       [remove]
    close "a", to open again if its row comes back  [level.closes]
    send "" [#1] @2                                 [commit.next]
server refuses op 1
commit answered: refused
    received @3                         [answer.received]
    outcome #1 refused                  [answer.refused]
    open "a", epoch 2                   [level.reopens]
    fetch "a" @4                        [level.reopens]
    emit failed #1 remove :a, rejected  [host.failed]
`,
);

story(
  "an answered remove of a master row supersedes the unknown set under it",
  levels,
  [edit("a", "e", 1), answer("unknown"), remove("", "a"), deliver(2), answer("ok")],
  `
user sets a:e to 1
    make #1 set a:e=1, queued  [edit.set]
    send "a" [#1] @2           [commit.next]
commit answered: unknown
    received @3           [answer.received]
    outcome #1 unknown@3  [answer.unknown]
user removes :a
    make #2 remove :a, queued                       [remove]
    close "a", to open again if its row comes back  [level.closes]
    send "" [#2] @4                                 [commit.next]
request for op 2 reaches the server
commit answered: ok
    received @5               [answer.received]
    outcome #2 answered@5     [answer.fulfilled]
    drop #1 superseded by #2  [supersede]
    emit saved #2 remove :a   [host.saved]
`,
);

story(
  "collapsing a level ends its subscription, and expanding it starts one",
  levels,
  [collapse("a"), expand("a")],
  `
user collapses "a"
    close "a"  [collapse]
user expands "a"
    open "a", epoch 2  [expand]
    fetch "a" @2       [expand]
`,
);

story(
  "a query change starts a new epoch and fetches",
  flat,
  [query("")],
  `
user changes the query at ""
    query "" hides a, epoch 2  [query]
    fetch "" @2                [query]
`,
);

story(
  "a delete of a row and the rows below it goes out one layer per commit, deepest first",
  tree,
  [removeBranch("", "a"), deliver(1), answer("ok"), deliver(2), answer("ok")],
  `
user removes :a and the rows below it
    make #1 remove :b, queued  [remove]
    make #2 remove :a, queued  [remove]
    send "" [#1] @2            [commit.next]
request for op 1 reaches the server
commit answered: ok
    received @3              [answer.received]
    outcome #1 answered@3    [answer.fulfilled]
    send "" [#2] @4          [commit.next]
    emit saved #1 remove :b  [host.saved]
request for op 2 reaches the server
commit answered: ok
    received @5               [answer.received]
    outcome #2 answered@5     [answer.fulfilled]
    drop #1 superseded by #2  [supersede]
    emit saved #2 remove :a   [host.saved]
`,
);

story(
  "closing the grid drops what isn't sent, and sends nothing",
  flat,
  [edit("", "a", 1), edit("", "a", 2), newDraft("", "n"), close()],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
user sets :a to 2
    make #2 set :a=2, queued  [edit.set]
user adds draft :n
    make #3 insert :n=1, draft  [draft.new]
host closes the grid (the data source is disposed)
    dispose           [close]
    drop #1 disposed  [close]
    drop #2 disposed  [close]
    drop #3 disposed  [close]
    close ""          [close]
`,
);

story(
  "a refresh waits for the writes to go quiet, is held by an open editor, and a failed one leaves the level dirty",
  flat,
  [edit("", "a", 1), deliver(1), answer("ok"), editor("", true), due("", "quiet"), due("", "maxWait"), editor("", false), due("", "quiet"), failFetch(""), due("", "maxWait"), serve(""), land("")],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
request for op 1 reaches the server
commit answered: ok
    received @3             [answer.received]
    outcome #1 answered@3   [answer.fulfilled]
    emit saved #1 set :a=1  [host.saved]
an editor opens at ""
    editor open at ""  [editor]
a refresh of "" comes due (quiet)
a refresh of "" comes due (maximum wait)
an editor closes at ""
    editor closed at ""  [editor]
a refresh of "" comes due (quiet)
    fetch "" @4  [refresh.quiet]
the fetch at "" fails
    fetch "" failed @5  [fetch.failed]
a refresh of "" comes due (maximum wait)
    fetch "" @6  [refresh.max-wait]
server serves the fetch at ""
fetch at "" lands
    land "" @7         [land]
    drop #1 notNeeded  [release]
`,
);

story(
  "a write below a level that opted out of refreshing doesn't dirty it",
  optOut,
  [edit("a", "e", 1), deliver(1), answer("ok"), due("", "quiet"), due("a", "quiet"), serve("a"), land("a")],
  `
user sets a:e to 1
    make #1 set a:e=1, queued  [edit.set]
    send "a" [#1] @2           [commit.next]
request for op 1 reaches the server
commit answered: ok
    received @3              [answer.received]
    outcome #1 answered@3    [answer.fulfilled]
    emit saved #1 set a:e=1  [host.saved]
a refresh of "" comes due (quiet)
a refresh of "a" comes due (quiet)
    fetch "a" @4  [refresh.quiet]
server serves the fetch at "a"
fetch at "a" lands
    land "a" @5        [land]
    drop #1 notNeeded  [release]
`,
);

story(
  "an unknown op makes its level due at once; the host's resolveUnknown answers in place of a fetch",
  resolver,
  [edit("", "a", 1), answer("unknown"), due("", "atOnce"), resolved([1, "stillUnknown"]), due("", "atOnce"), serve(""), land("")],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
commit answered: unknown
    received @3           [answer.received]
    outcome #1 unknown@3  [answer.unknown]
a refresh of "" comes due (at once)
    resolve [#1] @4  [resolve.ask]
the host's resolveUnknown answers: #1 stillUnknown
    outcome #1 unknown@3, for a fetch to resolve  [resolve.unknown]
a refresh of "" comes due (at once)
    fetch "" @6  [refresh.at-once]
server serves the fetch at ""
fetch at "" lands
    land "" @7                                 [land]
    emit failed #1 set :a=1, couldn't confirm  [host.failed]
`,
);

story(
  "resolveUnknown says a set was applied, or that a draft's insert wasn't",
  resolver,
  [edit("", "a", 1), deliver(1), answer("unknown"), due("", "atOnce"), resolved([1, "applied"]), newDraft("", "n"), save("", "n"), edit("", "n", 2), answer("unknown"), due("", "atOnce"), resolved([3, "notApplied"])],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
request for op 1 reaches the server
commit answered: unknown
    received @3           [answer.received]
    outcome #1 unknown@3  [answer.unknown]
a refresh of "" comes due (at once)
    resolve [#1] @4  [resolve.ask]
the host's resolveUnknown answers: #1 applied
    outcome #1 answered@5 by the fetch  [resolve.applied]
    emit saved #1 set :a=1              [host.saved]
user adds draft :n
    make #2 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #2 as #3 insert :n=1  [save.insert]
    send "" [#3] @6               [commit.next]
user sets :n to 2
    make #4 set :n=2, queued  [edit.set]
commit answered: unknown
    received @7           [answer.received]
    outcome #3 unknown@7  [answer.unknown]
a refresh of "" comes due (at once)
    resolve [#3] @8  [resolve.ask]
the host's resolveUnknown answers: #3 notApplied
    outcome #3 refused                    [resolve.not-applied]
    outcome #4 refused locally            [insert.local-refusal]
    emit failed #3 insert :n=1, rejected  [host.failed]
`,
);

story(
  "a server that assigns keys: a fetch brings the saved row beside the draft, and the answer renames the draft and the set behind it",
  serverKeys,
  [newDraft("", "n"), save("", "n"), edit("", "n", 2), deliver(2), fetch(""), serve(""), land(""), answer("ok"), deliver(3), answer("ok")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
user sets :n to 2
    make #3 set :n=2, queued  [edit.set]
request for op 2 reaches the server
grid sends a fetch at ""
    fetch "" @3  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @4  [land]
commit answered: ok
    received @5                [answer.received]
    outcome #2 answered@5      [answer.fulfilled]
    rename "" n to n@1         [answer.fulfilled]
    send "" [#3] @6            [commit.next]
    emit saved #2 insert :n=1  [host.saved]
request for op 3 reaches the server
commit answered: ok
    received @7               [answer.received]
    outcome #3 answered@7     [answer.fulfilled]
    emit saved #3 set :n@1=2  [host.saved]
`,
);

story(
  "two cells of one row: a set coalesces only with its own cell, sets to two cells share a commit, and an answer that restates the row leaves the user's other cell shown",
  columns,
  [edit("", "a", 1), editY("", "a", 1), edit("", "a", 2), editY("", "a", 2), deliver(1), answer("okValue"), deliver(4), deliver(3), answer("okValue", "okValue"), fetch(""), serve(""), land("")],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
user sets :a.y to 1
    make #2 set :a.y=1, queued  [edit.set]
user sets :a to 2
    make #3 set :a=2, queued  [edit.set]
user sets :a.y to 2
    drop #2 coalesced by #4     [edit.coalesce]
    make #4 set :a.y=2, queued  [edit.set]
request for op 1 reaches the server
commit answered: okValue
    received @3                     [answer.received]
    outcome #1 answered@3 =x=1,y=0  [answer.fulfilled]
    send "" [#3 #4] @4              [commit.next]
    emit saved #1 set :a=1          [host.saved]
request for op 4 reaches the server
request for op 3 reaches the server
commit answered: okValue, okValue
    received @5                     [answer.received]
    outcome #3 answered@5 =x=2,y=2  [answer.fulfilled]
    outcome #4 answered@5 =x=1,y=2  [answer.fulfilled]
    drop #1 superseded by #3        [supersede]
    emit saved #3 set :a=2          [host.saved]
    emit saved #4 set :a.y=2        [host.saved]
grid sends a fetch at ""
    fetch "" @6  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @7         [land]
    drop #3 notNeeded  [release]
    drop #4 notNeeded  [release]
`,
);

story(
  "a fetch retires a refused draft as saved and sends again only the cells the user wrote, so another client's value in the cell the user left empty stands",
  columns,
  [newDraft("", "n"), save("", "n"), deliver(2), answer("thrown"), otherY("", "n", 9), edit("", "n", 2), fetch(""), serve(""), land("")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n
    requeue #1 as #2 insert :n=1  [save.insert]
    send "" [#2] @2               [commit.next]
request for op 2 reaches the server
commit answered: thrown
    received @3                           [answer.received]
    outcome #2 refused                    [answer.refused]
    emit failed #2 insert :n=1, rejected  [host.failed]
another client sets :n.y to 9
user sets :n to 2
    edit the row of #2 to 2  [edit.draft]
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                                   [land]
    outcome #2 answered@5 =x=1,y=9 by the fetch  [retire.refused-insert]
    make #3 set :n=2, queued                     [retire.resend-edit]
    send "" [#3] @6                              [commit.next]
    emit saved #2 insert :n=x=1,y=9              [host.saved]
`,
);

story(
  "an answer restates the footer and the master row's d at once, a fetch of the master's level sent before the answer doesn't overwrite them, and the write stays until that level's fetch catches up too",
  derived,
  [edit("a", "e", 1), fetch(""), serve(""), deliver(1), answer("okValue"), land(""), fetch("a"), serve("a"), land("a"), fetch(""), serve(""), land("")],
  `
user sets a:e to 1
    make #1 set a:e=1, queued  [edit.set]
    send "a" [#1] @2           [commit.next]
grid sends a fetch at ""
    fetch "" @3  [refetch]
server serves the fetch at ""
request for op 1 reaches the server
commit answered: okValue
    received @4                                           [answer.received]
    outcome #1 answered@4 =1, restating footer 1 and d=1  [answer.fulfilled]
    emit saved #1 set a:e=1                               [host.saved]
fetch at "" lands
    land "" @5  [land]
grid sends a fetch at "a"
    fetch "a" @6  [refetch]
server serves the fetch at "a"
fetch at "a" lands
    land "a" @7  [land]
grid sends a fetch at ""
    fetch "" @8  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @9         [land]
    drop #1 notNeeded  [release]
`,
);

story(
  "at a level that opted out of refreshing on a write below it, the master row doesn't take the parent values an answer restates, and the write leaves once its own level catches up",
  derivedOptOut,
  [edit("a", "e", 1), deliver(1), answer("okValue"), fetch("a"), serve("a"), land("a")],
  `
user sets a:e to 1
    make #1 set a:e=1, queued  [edit.set]
    send "a" [#1] @2           [commit.next]
request for op 1 reaches the server
commit answered: okValue
    received @3                                           [answer.received]
    outcome #1 answered@3 =1, restating footer 1 and d=1  [answer.fulfilled]
    emit saved #1 set a:e=1                               [host.saved]
grid sends a fetch at "a"
    fetch "a" @4  [refetch]
server serves the fetch at "a"
fetch at "a" lands
    land "a" @5        [land]
    drop #1 notNeeded  [release]
`,
);

story(
  "a saveDraft promise follows the draft saved again after a timeout, and settles with the new insert's answer",
  flat,
  [newDraft("", "n"), savePromised("", "n"), answer("unknown"), savePromised("", "n"), deliver(3), answer("ok")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n (the host holds a promise)
    requeue #1 as #2 insert :n=1  [save.insert]
    promise of #2                 [promise.made]
    send "" [#2] @2               [commit.next]
commit answered: unknown
    received @3           [answer.received]
    outcome #2 unknown@3  [answer.unknown]
user saves draft :n (the host holds a promise)
    requeue #2 as #3 insert :n=1, an earlier attempt in doubt since @3  [save.insert]
    promise of #3                                                       [promise.made]
    send "" [#3] @4                                                     [commit.next]
    promise of #2 follows #3                                            [promise.follows]
request for op 3 reaches the server
commit answered: ok
    received @5                   [answer.received]
    outcome #3 answered@5         [answer.fulfilled]
    emit saved #3 insert :n=1     [host.saved]
    promise of #3 settles: saved  [promise.saved]
`,
);

story(
  "a saveDraft promise settles as saved when a fetch retires the unknown draft, though the insert leaves the log in the same plan",
  flat,
  [newDraft("", "n"), savePromised("", "n"), deliver(2), answer("unknown"), fetch(""), serve(""), land("")],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n (the host holds a promise)
    requeue #1 as #2 insert :n=1  [save.insert]
    promise of #2                 [promise.made]
    send "" [#2] @2               [commit.next]
request for op 2 reaches the server
commit answered: unknown
    received @3           [answer.received]
    outcome #2 unknown@3  [answer.unknown]
grid sends a fetch at ""
    fetch "" @4  [refetch]
server serves the fetch at ""
fetch at "" lands
    land "" @5                             [land]
    outcome #2 answered@3 =1 by the fetch  [land.retires-insert]
    drop #2 notNeeded                      [release]
    emit saved #2 insert :n=1              [host.saved]
    promise of #2 settles: saved           [promise.saved]
`,
);

story(
  "a remove's promise follows the user's remove of the row above when the server refuses the remove and that one takes its place, and both settle as saved",
  tree,
  [removePromised("", "b"), removePromised("", "a"), refuse(1), answer("refused"), deliver(2), answer("ok")],
  `
user removes :b (the host holds a promise)
    make #1 remove :b, queued  [remove]
    promise of #1              [promise.made]
    send "" [#1] @2            [commit.next]
user removes :a (the host holds a promise)
    make #2 remove :a, queued  [remove]
    promise of #2              [promise.made]
server refuses op 1
commit answered: refused
    received @3               [answer.received]
    outcome #1 refused        [answer.refused]
    drop #1 replaced by #2    [replace]
    send "" [#2] @4           [commit.next]
    promise of #1 follows #2  [promise.follows]
request for op 2 reaches the server
commit answered: ok
    received @5                   [answer.received]
    outcome #2 answered@5         [answer.fulfilled]
    emit saved #2 remove :a       [host.saved]
    promise of #2 settles: saved  [promise.saved]
`,
);

story(
  "a remove's promise settles as failed when the server refuses it",
  flat,
  [removePromised("", "a"), refuse(1), answer("refused")],
  `
user removes :a (the host holds a promise)
    make #1 remove :a, queued  [remove]
    promise of #1              [promise.made]
    send "" [#1] @2            [commit.next]
server refuses op 1
commit answered: refused
    received @3                         [answer.received]
    outcome #1 refused                  [answer.refused]
    emit failed #1 remove :a, rejected  [host.failed]
    promise of #1 settles: failed       [promise.failed]
`,
);

story(
  "a saveDraft promise settles as dropped when the user discards the draft before its insert goes out",
  flat,
  [edit("", "a", 1), newDraft("", "n"), savePromised("", "n"), discard("", "n")],
  `
user sets :a to 1
    make #1 set :a=1, queued  [edit.set]
    send "" [#1] @2           [commit.next]
user adds draft :n
    make #2 insert :n=1, draft  [draft.new]
user saves draft :n (the host holds a promise)
    requeue #2 as #3 insert :n=1  [save.insert]
    promise of #3                 [promise.made]
user discards draft :n
    drop #3 discarded                          [discard]
    promise of #3 settles: dropped, discarded  [promise.dropped]
`,
);

story(
  "closing the grid rejects the promise of a save whose request is out",
  flat,
  [newDraft("", "n"), savePromised("", "n"), close()],
  `
user adds draft :n
    make #1 insert :n=1, draft  [draft.new]
user saves draft :n (the host holds a promise)
    requeue #1 as #2 insert :n=1  [save.insert]
    promise of #2                 [promise.made]
    send "" [#2] @2               [commit.next]
host closes the grid (the data source is disposed)
    dispose                        [close]
    drop #2 disposed               [close]
    close ""                       [close]
    promise of #2 settles: closed  [promise.closed]
`,
);

if (main && !print)
  test("the stories use every rule", () => {
    assert.deepEqual(
      Object.keys(RULES).filter((rule) => !used.has(rule)),
      [],
    );
  });

// The design paper states the rules in tables, under the model's names.
// A name in a table's Rule column, and any dotted name in backticks, must
// be a rule of the model's, and every rule of the model's must be named.
// The drafts API's calls are dotted names of another kind.
if (main && !print)
  test("the paper names the model's rules, and only them", () => {
    const paper = readFileSync(new URL("../../../packages/grid/src/core/sync/DESIGN.md", import.meta.url), "utf8");
    const ticked = (text: string) => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
    const named = new Set(ticked(paper));
    assert.deepEqual(
      Object.keys(RULES).filter((rule) => !named.has(rule)),
      [],
      "rules the paper doesn't name",
    );

    const unknown = new Set<string>();
    const api = new Set(["drafts.remove", "drafts.commit"]);
    for (const name of named) if (/^[a-z]+(\.[a-z-]+)+$/.test(name) && !api.has(name) && !(name in RULES)) unknown.add(name);
    let ruleColumn = false;
    for (const line of paper.split("\n")) {
      if (!line.startsWith("|")) {
        ruleColumn = false;
        continue;
      }
      const cells = line.split("|").map((cell) => cell.trim());
      const last = cells[cells.length - 2];
      if (last === "Rule") ruleColumn = true;
      else if (ruleColumn) for (const name of ticked(last)) if (!(name in RULES)) unknown.add(name);
    }
    assert.deepEqual([...unknown], [], "names in the paper that aren't rules");
  });
