# Rulings the model forced

`sync-model.ts` is `packages/grid/src/core/sync/DESIGN.md`
written as code. Where the doc left a choice open, or said something the
checker showed to be wrong, the model makes a choice and the line carries
`RULING n`. This file lists them.

Rulings 5, 7, 8, 9, 11 and 12 changed what the doc said. The others fill gaps
the doc left, and 13 to 17 are the owner's rulings on questions the doc
left open. On 2026-12-04 the doc was edited to state every ruling here,
so the quotes below marked "The doc" are its text before that edit. The doc
was later restructured: it states each ruling as part of the design, without
its number, and the section names beside those quotes (Ordering, Outcomes,
Part 4, Tests) are the old ones.

Run the checker from `examples/property-fixture`:

```bash
node --experimental-strip-types scripts/sync-model-check.mts
```

It drives the model with fast-check through its scopes (cells, removes,
drafts, levels, fixes, tree, tree-strict, close, refresh, opt-out, resolver,
server-keys, columns, restate, promises), checks the invariants in
`sync-invariants.ts` after every step, and prints a shrunk trace for any violation. At the end of each
run it checks that the user can recover once the server cooperates (see
"What the invariants check"). Then it plants each
mutant in a copy of the model and requires the checker to catch it. Most
mutants are bugs that HEAD or an earlier revision of the design had. Where
a ruling below replaced the doc's text, that text is kept as a mutant, so
the checker shows why the ruling exists.

The model works in three parts. `plan` turns a state and an input into an
ordered list of steps, and every rule is in it. `apply` carries one step
out and decides nothing. `checkStep` judges a step against the state it
changes. Each step names the rule that produced it, from `RULES`, and a
trace the checker prints shows the plan under each event.
`scripts/sync-plan-check.mts` holds the plans of short stories as text and
fails when one changes. To see the plans the model makes now:

```bash
SYNC_PLAN_PRINT=1 node --experimental-strip-types scripts/sync-plan-check.mts
```

## Rulings that changed the doc

### 5. Removing a draft that may have reached the server

**The doc.** "A remove of the draft itself is a discard, not a send"
(Ordering, Local refusal; and Tests, inserts).

**What the checker found.** The user saves a draft and removes it while
the insert is out. The grid discards the draft. The insert lands, the next
fetch shows the row, and nothing marks it. The user asked for the row to
go, and it is back.

**Ruling.** A remove discards the draft only when no attempt of its insert
may have reached the server, which means it was never sent or the server
refused the only attempt. When an attempt may have reached the server
(the insert is in flight or unknown, or an earlier attempt is unknown), the
remove is an ordinary remove of the row, queued behind the insert. It goes
out once the insert is answered. While the insert is unknown it is held,
as every op on that row is. If the server refuses the only attempt, the
remove has nothing left to do and the draft is discarded.

So remove and discard now differ for a draft that may have been saved.
Remove asks the server to delete the row. Discard drops the local draft
and shows whatever the server has.

**Why.** Keep intent. Discarding treats the insert as if it never arrived,
which is a guess. The cost is one more request in a rare case: the user
removes a row within a round trip of saving it, or after its save went
unknown. The row disappears at once in both versions. The change is that
it stays gone.

The first version of this ruling counted only the insert's current
attempt. The checker then found an unknown attempt, a second save still
queued, and a remove that discarded the draft while the first attempt had
landed.

**Checked by** `lost-remove-of-draft` and `lost-remove`. Mutant: "a remove
of a draft whose insert is in flight discards it".

### 8. A later op replaces an earlier one in either order

**The doc.** Outcomes, Refused: a refused op "stays until the user makes a
later op whose writes overlap its writes". One verdict per cell: an
unknown set leaves "once the user has made a later set to the same cell".

**What the checker found.** The user sets A to 1, and then to 2 while 1 is
out. The server refuses 1, and the answer for 2 is lost. The user picks
*keep server value* on 2. The cell now says "rejected 1", which is an ask
the user had already replaced. The model had read "makes a later op" as
an op made after the refusal.

**Ruling.** A refused set or remove leaves once the log holds a later op of
the user's that writes over part of what it wrote. An unknown set leaves
once the log holds a later set to its cell. It doesn't matter whether the
later op was made before or after the earlier one's outcome arrived.

**Why.** Keep intent counts a later write the user made as an authoritative
fact, and it is that fact whenever it was made. It costs nothing. A mark
always names the latest value the user typed.

**Checked by** `stale-mark`: a cell's mark names the user's latest set to
that cell. Mutant: "a later set doesn't retire an unknown set to its cell".

### 9. A refusal speaks only for the attempt it answers

**The doc.** Inserts: "Otherwise the user saves again (the mark warns of a
duplicate) or discards it." Ordering: "Saving the draft again queues a new
insert at the back." Part 4: "A refused insert stays in the log as an
unsent draft."

**What the checker found.** The insert reaches the server and its answer
is lost, so the draft shows "may have been saved". The user saves again.
The server refuses the second insert because the key exists. The draft
becomes a refused draft, and it stays one, covering the server's row with
the same key, after every later fetch. The doc expected the duplicate, but
it never said what a refused second save does.

**Ruling.** When the user saves an unknown draft again, the new insert
remembers that an earlier attempt is unknown. If the server refuses the new
one, the insert stays unknown ("may have been saved"), and the draft shows
the refusal beside that mark. A fetch showing its key then retires it as
saved, as for any unknown insert. A refusal settles an insert as refused
only when no earlier attempt is in doubt.

The refusal is shown because the recoverable check found the first version
of this ruling hiding it. A second save refused for an invalid value showed
only "may have been saved", so the user was never told to fix the value.

**Why.** Keep intent, and Demand nothing of the server. The grid can't read
a 409 as "it already exists"
without a contract on the server's answers. Treating the refusal as final
forgets that the first attempt may have landed. It costs nothing, and with
a server that keeps client keys, the next fetch settles it.

**Checked by** `quiet-draft-over-row` until ruling 16, which retires a
refused insert whose key a fetch shows and so covers the trace above too.
The mutant, "a refused re-save forgets that an earlier attempt is unknown",
is still caught, by `lost-remove-of-draft` among others: a remove made
while the second save is out discards a draft whose first attempt then
lands.

This ruling left one gap open, and ruling 11 closes it.

### 11. Saving a draft sends the values the user sees

**The doc.** Ordering: "Saving the draft again queues a new insert at the
back." Holding: an op on a draft whose insert is unknown is held. The new
insert carried the values the draft had when it was last saved.

**What the checker found.** The user sets a draft to a value the server
refuses, and saves it. The answer is lost, so the draft shows "may have
been saved". The user saves again, the server refuses the second insert,
and the draft shows the refusal. The user fixes the value. The edit is a
set held behind the unknown insert. Every later save sends the insert with
the old value, the server refuses each one, and the fixed value never
leaves the grid.

**Ruling.** Saving a draft sends a new insert with the values the user sees.
Those include the sets made on the draft while its save was in doubt. The
sets stay queued behind the new insert. If an earlier attempt made the row,
the server refuses the new insert, a fetch showing the key retires it as
saved (ruling 9), and the sets then go out. Otherwise the new insert makes
the row with the user's values, and the sets repeat them.

**Why.** Keep intent: the values on screen are the user's latest ask. The cost
is one repeated set per edited cell, only on a draft whose save was in
doubt. The recommendation had a third step: when a fetch retires an insert
as saved, turn each cell where the draft differs from the fetched row into
a set. Keeping the sets queued does the same with no comparison, so that
step was dropped. Ruling 16 brought it back, because an edit to a rejected
draft is in no set.

**Checked by** `unrecoverable` in the fixes scope. Mutant: "saving a draft
again sends the insert's old values".

### 12. In a tree level the row rule reads the rows above and below

**The doc.** Ordering, Why this meets `after`: "the rows at one path are
siblings: none is above another. So within a commit, `after` reduces to
the row rule. A tree level is the exception." Left open listed tree levels,
and the model had none.

**What was wrong.** In a tree level a row and the rows above it in the
tree share one path. The row rule compared one row with itself only, so a
remove of a row and a remove of a row below it shared a commit, and a
commit's ops may run at once. A server that refuses to remove a row with
rows below it then refuses the upper remove whenever it runs first. The
old rule is kept as a mutant, and the checker reports `ordered-writes` on
it in the tree scope.

**Ruling.**
- Within a commit an op waits when an op it is `after` is in the commit or
  waits itself. A set waits if its row, or a row above it, has an insert
  or a remove in the commit. An insert waits if its row has any op in the
  commit, or a row above it has an insert or a remove there. A remove
  waits if its row, or a row below it, has any op in the commit, or a row
  above it has an insert or a remove there. Where the rows at a path are
  siblings, this is the row rule as the doc had it.
- An op records the rows above its row when it is made (`up`).
- A delete of several rows is made deepest row first. The removes then
  leave one layer of the tree per commit, the rows below before the rows
  above.
- A child is added only under a saved row (the owner's ruling, 2026-12-04;
  it is today's `tree.addChild` rule). So an insert never needs another
  insert at its own path, and the rename of a saved key never has an op's
  `up` to rewrite.
- A row shows only under rows that show. A remove takes the rows below its
  row from view, and a draft under a row that is gone isn't shown, as a
  detail level isn't under a master row that left.
- Moving a row, by an edit to the parent-key column, isn't covered. It is
  under Left open with a child under a row whose save isn't answered.

**What the checker found.** The user adds draft `k` under `a` and saves
it, and the answer is lost. The user deletes `a` with the rows below it.
The remove of `k` is held behind the unknown insert, and the remove of `a`
passes it, as a remove above an unknown draft does. While the remove of `a`
is out, a fetch at the same path shows `k`, which confirms the insert, and
the remove of `k` is no longer held. The `ordered-writes` check then
reported the remove of `a` as sent ahead of an op it must follow. With a
master row and a detail level this can't happen, because removing the
master row closes the level, and no fetch lands there.

The pass was sound when it was made, so the ruling is that a pass is
judged when the commit is sent. The op that was held waits for the
remove's answer like any op, and an answered remove supersedes it. With a
strict server the remove of `a` is refused, because `k` exists, and the
user deletes again. The check now records, on each request, the held ops
it passed.

**Why.** Demand nothing of the server: the order of a delete has to work
whether the server removes the rows below a removed row, refuses, or does
neither, and the grid can't ask which. Deepest first costs one round trip
per layer of the branch, and the rows leave the screen at once. Putting
every insert and remove at a tree path in its own commit needs no ancestry
test, but a delete of N rows then takes N round trips with every other
write waiting behind them.

**Checked by** `ordered-writes` and `branch-order` in the tree and
tree-strict scopes. Mutants: "the row rule compares keys only" and "a
delete of several rows is made parent first", which is what HEAD's
`childFirst` does.

## Rulings that fill gaps

### 1. A draft is an outcome

The doc's `Outcome` has no case for a draft the user hasn't saved, though
Part 4 says a draft is an `Insert` in the log "unsent while the user
types". The model adds `draft`.

A draft enters the log when it first holds a value, or when the host adds
it (the owner's ruling, 2026-12-04, on the audit's question C1). The blank
entry row is the runtime's until then. The model's `newDraft` makes a
draft that already holds a value, so it has no blank row. Saving a draft
whose insert is queued or in flight adds nothing (C2), and `enabled` offers
no save for one. Saving again keeps the draft's key (C6), and only an
explicit save sends a draft marked "may have been saved" again (C5). The
model has no leave-to-save, so both hold by construction.

### 2. When a fetch confirms an unknown op

The doc says a confirmation is kept, so a later fetch showing another
client's value doesn't undo it. The model makes the confirmation when a
fetch lands at the op's path. An unknown set becomes answered, keeping its
`t`, when the fetch was sent after `t` and shows its value. An unknown
insert is retired as saved by any fetch that shows its key, because by
Keys are unique no other client has that key. A fetch that landed before the
insert went unknown isn't looked at again. The refresh that the unknown
outcome starts settles it.

### 3. Editing a draft that hasn't gone out

Editing a draft the user hasn't saved, or one whose insert was refused,
changes the insert's row, and it retires the refused sets on that cell. An
edit to a saved draft (its insert queued, in flight or unknown) is a set
on its row.

### 4. Retrying an unconfirmed remove

Retrying an unconfirmed remove replaces it with a new remove at the back.
Retrying an unconfirmed set queues a new set, and ruling 8 retires the old
one.

### 6. Saving a draft again

Saving queues a new insert at the back with the level's current epoch. Its
dependents, refused locally or held behind an unknown insert, are queued
again behind it in their order. Saving an unknown draft again replaces its
insert, and the old request may still arrive. Ruling 9 says what the new
insert remembers of it, and ruling 11 says which values it carries.

### 7. Discarding a draft

The doc said discarding an unknown draft "refuses the op and what
`needs*` it", and Local refusal said the refused ops "come back with the
draft". That would leave a discarded draft on screen. The model removes the
insert and drops the ops that need it. If an attempt of the insert reached
the server, its row shows at the next fetch like any server row.

### 13. Pending ends

The owner's ruling, 2026-12-04, on the audit's question A. With one commit
in flight per data source, an op waits behind every commit ahead of it, at
any level, and the doc said nothing about how long. Today's `writesSettle`
holds every pending cell to a fixed time, which a queue shared across
levels can't meet.

**Ruling.** A step that ends with no commit in flight and an op eligible
sends the next commit, and the commit carries the oldest eligible op. So
once an op is made, it stops being pending within one round trip per
commit that goes out ahead of it, plus its own. An unknown op adds the
round trip of the fetch that checks it. Two waits are exempt, and the user
sees both: an op held behind a draft marked "may have been saved", and an
unknown op while an editor is open at its level. The bound is stated for a
server that answers. The owner ruled out exemptions or machinery for a
server that keeps failing.

**Why.** It is what the queue already does, so it costs nothing at run
time, and a test can check it against the fake server's ledger by counting
commits. A fixed time would have to cover the longest queue a random run
builds. A grid timeout would take over the adapter's job (Commits
complete).

**Checked by** `idle-channel` over every state, and `head-of-line` when a
commit is sent. Mutant: "the next commit isn't sent when a fetch lands",
which leaves the ops a fetch frees from an unknown draft waiting for the
next edit.

### 14. Closing the grid drops what isn't sent

The owner's ruling, 2026-12-04. The doc said only that every op leaves the log
when the data source is disposed. It didn't say whether queued ops are sent
first, and it left open whether the host can ask if the grid holds unsaved
work. Today's grid goes on sending its queue after it is closed, and releases
the data source once the last operation settles.

**Ruling.** Disposing the data source empties the log. An op that was queued,
held, refused or a draft is never sent, and the grid sends no commit and no
fetch from then on. The commit in flight and any late request may still reach
the server, and their answers are ignored. Disposing waits for nothing. No
event fires, and a promise the grid gave the host for a write that hasn't
settled rejects with the reason that the grid was closed.

The host can ask whether the grid holds unsaved work (`unsaved` in the model).
The answer is yes while an op is queued or in flight, and while a row the user
can get to is a draft that isn't saved, or shows pending or a mark that asks
the user to act. An op that isn't answered at a level that isn't live counts
when the user can expand the level. An op whose row the user can't get to
doesn't count.

**What the model forced.** The doc's sketch of the answer was "the log holds
an op that isn't answered". An unknown set whose row the fetch doesn't show
stays in the log for good, and so does a refused set or remove on a row
another client removed, and a draft below a row that is gone. With the sketch
the answer would stay yes with nothing on screen to deal with. So the answer
counts only what the user can get to, and the sketch is kept as a mutant.

**Why.** Sending the queue after closing costs one round trip per queued
commit, has no screen for a late refusal, and still has to drop the ops held
behind a draft in doubt, which under today's release order would keep the data
source alive forever. Dropping is one rule. Its cost is an edit made within a
round trip of closing, which a host that asks first doesn't lose.

**Checked by** `sent-after-close` when a commit is sent, and `unsaved-missed`
and `unsaved-unseen` over every state of every scope: the answer computed from
the log must equal one read from the display, and on a no, every ask whose op
was answered has reached the server. The `close` scope closes the grid at any
moment. Mutants: "closing the grid sends the ops still queued", "the unsaved-
work answer leaves out the ops the server refused", and the doc's sketch.

### 15. A row a remove didn't delete comes back as it was

The owner's ruling, 2026-12-04, on the audit's question H3. Under the doc a
removed row leaves the screen as soon as the remove is made, and its detail
levels close with it. The doc didn't say what comes back when the server
refuses the remove, or when a fetch shows the row of an unknown remove. The
model closed the levels for good, so the row came back collapsed. Today's
grid removes a row only once the server agrees, so a refused delete never
closed anything, and the product's rule "A removal the server refused keeps
the row's nested tables" says so.

**Ruling.** A detail level that was open when the grid's own remove took
its master row, or a row above it, from view opens again when the row
comes back. It opens as an expand does, under a new epoch with a fresh
fetch. A level whose master row left for any other reason, such as a fetch
that doesn't show it or a query that hides it, stays closed. In a tree
level the rows below come back with the row through `view`, and the
runtime keeps their expansion by the same rule.

**Why.** Keep intent: the user didn't close the levels. The grid's remove
did, and the remove didn't happen. Only the grid's own remove counts, as
in `editFate`, because only then does the grid know why the row left. The
cost is one fetch per level opened again, in a rare case.

**Checked by** `closed-on-return` in the levels scope. Mutant: "a row
brought back by a refused or unconfirmed remove comes back collapsed".

### 16. A fetch showing a refused draft's key retires it as saved

The owner's ruling, 2026-12-04, on the audit's question C4. Under Q1 a
host function that throws is refused, so a host whose insert threw after
the server saved the row marks the draft rejected. The doc's `view` then
showed the rejected draft in place of the fetched row with its key, after
every later fetch. The model's server never applied an op it refused, so
the model couldn't reach the case. The drafts scope now has a host that
throws after the server saved an insert (`thrown`).

**Ruling.** A refused insert whose key the last fetch at its path shows is
retired as saved, whether that fetch landed before the refusal or after
it. By Keys are unique the row can only be this draft's. The insert
becomes answered with the fetched row, and `saved` fires after the
`failed` the refusal fired, as it does for an insert marked "may have been
saved".

**What the model forced.** Three details the recommendation left open:
- `t` is the clock when the grid learns of the save, not the refusal's.
  A fetch at another path sent after the refusal may have been served
  before the server held the row (a request the host gave up on can still
  arrive), so only a fetch sent from now on counts as including it. The
  level is dirty until then, and its refresh brings the derived values the
  row changed, which a refused op never asked for.
- The ops refused locally on the insert's account are queued again. They
  were refused only because the insert was.
- Whenever a fetch retires a draft as saved, refused or unknown, a cell
  where the draft's value differs from the fetched row, and no later set of
  the user's covers, becomes a set queued behind the insert. An edit to a
  rejected draft changes the insert's row (ruling 3), so the row a fetch
  shows may predate it. This is the step ruling 11 dropped as redundant.
  The checker found it isn't: a host threw on a save the server had made,
  the user fixed the rejected draft and saved again, the answer was lost,
  and the fetch that retired the unknown insert showed the old value, with
  the user's fix gone and no mark (`lost-set`).

**What it doesn't cover.** A draft the user removes or discards while it
shows rejected is gone at once (ruling 5 for a remove whose insert the
host then refuses). With a host that threw after the server saved, its row
shows at the next fetch like any server row. That is Q1's cost, and the
model's ghost leaves out the ask that the row stay gone for such a draft.

**Why.** Keep intent: the fetched row is an authoritative fact that the
save went through, and leaving a rejected draft over its own row would
have the user save again into a certain refusal. It costs one refresh,
and one set per cell the user changed, in a rare case.

**Checked by** `quiet-draft-over-row` and `lost-set` in the drafts scope.
Mutants: "a fetch showing a refused insert's key leaves the rejected draft
over the row" and "a fetch that retires a draft as saved keeps the fetched
value over the user's edit of the rejected draft".

### 17. `failed` fires when its mark appears

The owner's ruling, 2026-12-04. The doc said both events are "computed
from changes the log already makes". That holds for `saved`. It doesn't
hold for the `failed` of an unknown op, which fires when a fetch lands and
shows another value, or lands without a draft's key. No op changes then.
So the doc didn't say whether a later fetch that still disagrees fires
`failed` again. The model left the events out, and nothing checked them.

**Ruling.** `failed` fires on the input after which an op carries a mark
that asks the user to act, when it carried none before that input. While
the mark stands, nothing more fires. A mark that goes and comes back fires
again. `saved` fires when an op becomes answered, as the doc had it.

Two other rules were turned down. Firing on every fetch that shows the
mark tells the host the same thing at each refresh. Firing once per op
needs a flag on the op, and the design keeps no other record of what it
told the host.

**What the model forced.** Four details:
- One computed function, `asks`, says whether an op carries such a mark.
  The planner compares it before the input and after the rest of the plan,
  and the events are the plan's last steps.
- A rejected mark is read from the log alone, so it fires once. "Couldn't
  confirm" is also read from the last fetch. It goes when a fetch doesn't
  show the row or the level closes. "May have been saved" asks the user
  once a fetch that includes the insert has landed, so it goes when the
  level closes. Each fires again when a later fetch brings it back.
- An op that gets a mark and leaves the log in the same plan tells
  nothing. A set refused while the log already holds a later set to its
  cell is replaced at once (ruling 8).
- `saved` is read from the plan's own steps, not from the two states. An
  op a fetch confirms becomes answered and can leave the log in one plan.

**Why.** It is the rule with no state. A host already takes more than one
event for an op, since `saved` can follow `failed`. The repeat needs an
unknown op, a server that holds another value, and a user who leaves the
row and comes back.

**Checked by** `host-saved` and `host-failed` over each plan, and
`untold-save` and `untold-mark` over each state, read from the display.
Mutants: "the host is told failed again on every input while a mark
stands", "a fetch that confirms a write, or shows a draft's key, tells the
host nothing" and "the host isn't told of a rejected draft".

### 18. A failed fetch keeps the level's rows and its dirt

The build note asked for failed fetches in the model before the kernel got
them. A fetch the server fails ends the fetch out (`fetch.failed`): the level
keeps its last fetch and shows an error phase, and nothing about the log
changes, so a dirty level stays dirty and comes due again. The product's
driver retries a failed refresh with backoff; a failed first load waits for
the user's retry, which is an ordinary `refetch`. The `refresh` scope fails
fetches at any moment, beside refreshes and an editor.

### 19. A refresh comes due as an input, and the plan judges it

The design kept the refresh's timing out of the kernel, so `dirty`, the
quiet wait, the maximum wait and the editor's hold were only timing. Now a
refresh coming due is an event (`due`, with why: quiet, maximum wait, at
once), fired at any moment by the checker as the driver's timers would, and
the plan decides whether it fetches (`refresh.quiet`, `refresh.max-wait`,
`refresh.at-once`). An editor opening and closing is an event too (`editor`),
and an open editor holds every refresh at its level. `checkStep` holds that
a refresh goes out only with something to catch up on and never while an
editor is open (`refresh-without-cause`, `editor-hold`). A level a host opted
out of refreshing on a write below it (`refetchOnChildWrite: false`) isn't in
`reaches` for those writes; the `opt-out` scope runs it.

### 20. `resolveUnknown`'s answers are facts about the server

With the host's `resolveUnknown`, a level due at once for unknown ops asks
the host instead of fetching (`resolve.ask`). Applied makes the op answered
at the clock when the grid learns of it, so only a fetch sent from then on
counts as including it. Not applied refuses the op. Can't tell leaves it for
a fetch. The checker found the first version refusing an insert without
refusing the ops queued on its draft, which then went out needing a refused
insert (`needs`). So "not applied" for an insert is handled as the server's
refusal of it: refused, with the queued ops on the draft refused locally;
left unknown with the refusal shown when an earlier attempt is in doubt
(ruling 9); the draft discarded when the user removed it (ruling 5). The
`resolver` scope answers truthfully, or "can't tell", at any moment.

### 21. An insert answered under another key renames the draft

The build note asked for the rename in the model, with a server that
assigns keys. In the `server-keys` scope the server saves draft `n` under a
key of its own, never one it gave before, and the insert's answer carries
it. The answer renames the draft (`rename`, under `answer.fulfilled`):
every op that names its key as its row, or as a row above it, names the
saved key, and so does a detail level under it. The ops queued on the draft
go out under the saved key. A fetch can bring the saved row before the
answer; it shows beside the draft, which is still saving, and the answer
leaves one row. With such a server no fetch can show a draft's own key, so
an unknown insert is never retired as saved: the draft stays marked "may
have been saved", and the user decides. The checker's user discards it once
they see the saved row beside it, and saves it again otherwise.

### 22. A second column: per cell, and restatements under the user's writes

The build note asked for a second column, for coalescing and one verdict
per cell. The `columns` scope gives row `a` a second column `y`, and a
draft leaves `y` empty until the user writes it. Coalescing, `covers`,
`replaces`, the refused sets an edit of a draft retires and the marks are
per cell, and sets to two cells of one row share a commit. An answer the
server gives with values (`okValue`) restates the whole row, as the
server held it when it applied the op, as a REST `PATCH` that returns the
row does.

The checker found the restatement hiding the user's own write. Sets of
`a.y` and then `a.x` share a commit, the server applies `x` first, and the
answer to `x` restates `y` from before. Both answers settle together, so
`view` applies them in made order and `x`'s answer shows the old `y`, with
the user's set answered and no mark. The same happens with an unknown set
to `y`, and with an insert on top whose cell another client changed. The
rule: **a value a set's answer restates for a cell that another op on top
wrote (a set to that cell, or the row's insert for a column the draft
wrote) isn't shown; that op's value is.** It is *Own writes stay shown*
applied to a restatement, which is a read of the row. The other restated
cells (a derived column of the row, say) show at once. The kernel had the
bug and has the rule (`view.ts`).

`retire.resend-edit` sends again only the columns the user wrote on the
draft (`written`: the non-empty cells when it was made, every edit of the
draft since, and the cells of sets made on it before a save). A cell the
user left empty isn't the user's ask, so another client's value there
stands. A new check holds it: `unasked-write`, a set the grid makes must
carry the user's latest ask for its cell. Mutants: coalescing by row, a
restatement over the user's own writes (the kernel before this ruling),
and resending every cell of the draft.

### 23. Restated footers and parent values

The build note asked for restated `footerRows` and `parentValues` in the
model. In the `restate` scope the server computes a level's footer (the sum
of `x` over its rows) and a master row's `d` (the sum of `x` over its
detail level), and an answer with values restates the footer of the op's
level and, for an op in a detail level, the master row's `d`, as the
server held them when it applied the op. A fetch serves both.

`view` applies a restated footer like an answered value, in merge order
over the ops on top. Restated parent values land on the master row: the
master row's level applies, besides its own ops, the answered ops of its
detail levels that restated them and that its last fetch doesn't include
(`onTop`, as the kernel's `onTopAt`). `needed` already keeps such an op
until the master row's level has fetched after it, because `reaches`
includes that level. So a fetch of the master row's level sent before the
answer doesn't overwrite the restatement, and the write stays in the log
until that level's fetch catches up too. At a level that opted out of
refreshing on a write below it (`refetchOnChildWrite: false`) the op
doesn't reach the master row's level, so nothing would keep the restated
values there: they aren't shown, and the master row waits for that
level's next fetch, as it does without a restatement. Showing them for as
long as the op happens to be in the log would make them vanish when it
leaves. No plan rule changes; the kernel already did this.

New checks: `derived-regress` (once the grid holds an answer whose
restatement the server computed after the version that served the level's
last fetch, the level shows a restatement from an answer on top, not the
fetch's value; which restatement is not promised, since the ops of one
commit may run in any order) and `quiet-footer`. Mutants: a restated footer
not shown, restated parent values not shown.

### 24. The promises the grid gave the host

The build note asked for the promises of `saveDraft` and `remove` in the
model. The driver kept them by reading the plan's steps: a requeue moved a
promise to the new op, a drop settled it as dropped unless the drop said a
newer op replaced or coalesced it, in which case the promise moved to that
op, and an emit settled it as saved or failed. One corner was wrong, and
one rule was wider than its use.

- A fetch that retires an unknown insert answers it, tells the host
  `saved`, and releases it, in one plan. The drop came first, so
  `saveDraft` rejected with "the draft was discarded before it was saved"
  though the host was then told the row was saved. (The grid's vitest run
  showed it as an unhandled rejection.)
- A promise followed whatever op replaced or coalesced its op. Only sets
  coalesce, and they carry no promise; an op the server refuses is told
  `failed` and its promise settles, unless a later op replaces it on the
  same input. The model finds one such op: a remove refused while the
  remove of a row above it waits, in a delete of several rows. So the rule
  that is used is "follow the remove of a row above", and the ruling states
  it, rather than a rule that would move a remove's promise to an edit.

Ruling: the promises are the plan's. `planPromises`, read off the plan once
the host's events are planned, emits a `promise` step for each: `made` when
a save or remove the host holds a promise for queues its op (a save of a
draft whose insert is on its way promises that insert), `follows` when its
op is requeued or leaves for a newer op doing the same thing (a set to its
cell, or a remove of its row or a row above it, which deletes it too),
`saved` or `failed` with the host's event for its op, `dropped`
when its op leaves unanswered otherwise, and `closed` on dispose. A saved
event wins over the drop in the same plan. The state keeps the ops with an
unsettled promise (`promises`); the driver keeps the promises themselves
and only carries out the steps. One simple rule replaces the driver's
reading of drop reasons. A remove's promise that settles as dropped because
a newer op replaced it is reported to the host as refused, as the drop of a
refused remove was before.

The model's events carry a `promise` flag in the `promises` scope. New
checks: `promise-hangs` (every unsettled promise is of an op in the log),
`promise-denies-save` (no promise settles as dropped in the plan that saved
its op, and saved only of an answered op), `promise-wrong-op` (a promise
follows only an op doing the same thing) and `promise-abandoned` (a promise
isn't dropped for an op that takes its op's place doing the same thing).
Mutants:
the driver's old order (dropped before saved), a remove's promise that
doesn't follow the remove of a row above, and no follow on a save again.
The driver's wider rule, following whatever replaced the op, can't be
caught: no scope reaches an op it would follow that this one doesn't. Load promises (`watchFetch`) are left out.

## A choice about the model's world

### 10. The model's server refuses a set on a missing row

Demand nothing of the server lets a server answer anything. The model's server is one particular
server: linearizable, refusing a set on a row it no longer has (404) and an
insert whose key it holds (409). It refuses an insert whose master row or
tree parent it doesn't have. When a row is removed, the tree scope's server
removes the rows below it, and the tree-strict scope's refuses the remove
while the row has any. In the fixes scope it also refuses one value, as a
validation rule would. The scopes add refusals of valid ops,
lost answers, requests that arrive late or never, and another client's
writes. A guarantee is only checked against what these scopes can do.

## What the invariants check

| Code | Promise |
|---|---|
| `lost-set`, `lost-remove`, `lost-draft`, `lost-remove-of-draft` | No silent loss: what the user last asked for on a cell or row is shown, or carried by a mark, until the shown fetch observed it, or the user replaced or dropped it. A draft's own cells count as asks. Observation is read from ghost state (the server version at which the server first held the ask, and the one that served the fetch), so a bug in `includedIn` can't hide. |
| `stale-mark` | One verdict per cell: a mark names the user's latest set to that cell. |
| `refused-but-applied` | Refused means the server said no. A host's throw after the server saved an insert is left out: Q1 counts it as a refusal (ruling 16). |
| `ordered-writes`, `needs` | Ordered writes, and no op goes out before an insert it needs is answered. An op may go ahead of a held op it covers, judged when its commit is sent. |
| `editor-hold`, `refresh-without-cause` | Derived values catch up, read off one step: a refresh goes out only when the level is dirty or due at once, and never while an editor is open at it (ruling 19). |
| `unjustified-drop` | No silent loss, read off one step of a plan: an op leaves the log only for a reason the design names (coalesced, replaced, superseded, no longer needed, kept server value, retried, discarded, nothing to remove, disposed), and the reason holds in the state it leaves. |
| `illegal-outcome` | An outcome changes only along the arrows of the doc's diagram, and an op is refused locally only when an insert it needs is refused. |
| `branch-order` | In a delete of several rows, no row's remove reaches the server before the remove of a row below it, unless that remove was held. |
| `idle-channel`, `head-of-line` | Pending ends (ruling 13): no commit is in flight only when no op is eligible, and each commit carries the oldest eligible op. |
| `closed-on-return` | A row a remove didn't delete comes back as it was (ruling 15): while the user's remove is in the log and its row shows again, every level they had open under the row when they removed it is open, unless they collapsed it since. Ghost: `openAtRemove`. |
| `host-saved`, `host-failed`, `host-told-after-close` | What the host is told (ruling 17), read off one plan: `saved` exactly of the ops the plan made answered, `failed` exactly of the ops whose mark that asks the user to act is new, and nothing once the data source is disposed. |
| `untold-save`, `untold-mark` | The same, read from the display: an answered op in the log was told as saved, and for every mark on screen that asks the user to act, the last thing the host was told of its op is that it failed. Ghost: `told`. |
| `sent-after-close` | Closing sends nothing (ruling 14): no commit goes out once the data source is disposed. A fetch sent then fails `step-total`. |
| `unsaved-missed`, `unsaved-unseen` | The unsaved-work answer (ruling 14), computed from the log, equals one read from the display: a no while a reachable row is a draft, pending or marked, or an op is queued or in flight, is `missed`, and a yes with none of those is `unseen`. On a no, every ask whose op was answered has reached the server. |
| `included-sound`, `monotonic-reads` | A fetch counted as including a write was served after it, and a level never lands an older server state. |
| `quiet-*` | Once nothing is out and every live level has fetched after the last answer, the grid shows the server's rows and values, shows no level as updating, and holds no answered op. |
| `promise-hangs`, `promise-denies-save`, `promise-wrong-op`, `promise-abandoned` | Ruling 24: no promise the grid gave the host is left unsettled once its op leaves, none settles as dropped in the plan that saved its op, and a promise follows only an op that does the same thing, and isn't dropped for an op that takes its op's place doing the same thing. |
| `derived-regress` | Ruling 23: once the grid holds an answer whose restatement is newer than the level's last fetch, the level shows a restatement, not the fetch's value. |
| `unasked-write` | Ruling 22: a set the grid makes carries the user's latest ask for its cell, so a cell the user never wrote isn't written over another client's value. |
| `unrecoverable` | Recoverable, the one liveness check. From the end of a run, no late request arrives, and the server answers truly and refuses only an invalid value. The user shows every row, saves again every draft marked "may have been saved" or rejected, retries every "couldn't confirm", makes again every rejected set or remove, and changes a value the server refused as invalid. Then every valid ask has reached the server, and the grid is quiet. Asks that a late request made impossible are left out, because the doc doesn't promise them (Not promised). |

## What the model leaves out

- More than two columns. One scope has two (ruling 22); the others one.
- Moving a row in a tree, a child under a row whose save isn't answered,
  and detail levels under the rows of a tree.
- What `commitEach` makes of a host function's result, other than a throw
  after the server saved an insert (ruling 16), and `resolveUnknown`.
- Derived values: `dirty`, restated footers and parent values are modeled,
  `refreshDelay` and `refreshMaxWait` are not.
- Server-assigned keys and the rename. The model assumes Keys are unique.
- The promises of loads (`watchFetch`). Those of saves and removes are
  modeled (ruling 24).
- Where an unknown draft under a collapsed master row is shown (Left open).
- A data source shared by two grids. The model has one grid per data
  source, and closing it disposes the source.
- Servers other than the linearizable one, such as the sticky replica
  fixture mode.

## How to use this

A review of the design starts from the model. A new finding is a trace the
checker prints, or a promise the doc makes that no invariant checks yet. In
the second case, add the invariant first and run the checker, and the trace
follows. A change to the design is a change to the model plus a passing
run, with the old behaviour kept as a mutant when it was a bug. The doc is
edited after the model, to say what the model does.
