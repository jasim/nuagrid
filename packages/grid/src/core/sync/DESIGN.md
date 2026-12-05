# Snapshots, writes and their causal context

A data grid shows rows it fetched from a server, and the user can edit
them. This paper specifies how the grid combines the two: what a level
shows between a write and the fetch that reflects it, in what order writes
reach the server, what the grid does when a request fails without an
answer, and when it fetches again. The design requires nothing of the
server.

**Status.** The grid implements this design in this folder
([README.md](README.md)). The executable reference model and its checks are
in `examples/property-fixture` ([Verification](#verification)).

## Overview

For each data source the grid keeps the rows of the last fetch that landed
at each level, and a **log** of this user's writes. What a level shows is
the fetch's rows with the log's writes applied on top. The design follows
from one question, asked of every write whenever a fetch lands: *does this
fetch already contain that write?*

A client can try to answer from the data: the fetched value matches the
written one, or a row with the new key has appeared. That guess fails in
both directions: a fetch sent before a write's answer can land after it and
put the old value back on screen, and a fetch can show another client's
value that happens to match. A version stated by the server would settle
the question, and Replicache works that way, but a grid can't require one.

In this design the grid answers from its own event order. It keeps a
logical clock, which it stamps when it sends each request and when it
handles each answer. **A write is in a fetch only if it settled before the
fetch was sent.** Until such a fetch lands, the write stays in the log and
stays shown. One function, `includedIn`, makes this test, and nothing else
decides inclusion.

The rest is built on that test and adds no state:

- Every mark the user sees (pending, updating, couldn't confirm, rejected,
  may have been saved) is computed from the log and the last fetches.
- A write leaves the log once no fetch that can still land was sent before
  it settled.
- Writes go out in the order the user made them, one commit at a time.
- A request the adapter reports as failed without an answer is *unknown*,
  and the grid never treats it as refused. The grid keeps the user's
  intent, reads to find out, and shows the user when it can't tell.
- After a burst of writes, each affected level fetches once. That fetch
  brings every value the writes changed and the grid can't compute.

The paper first states the setting and its terms, three principles, and the
kernel, which is the state and the definitions everything else refers to.
The promises come after the kernel. The sections after them state what
the grid does as named rules, in tables: what each input does, what
follows from the state, which writes go out next, and what the host is
told. The later sections describe the refresh, the source contract and the
runtime.

## Setting

**The parties.** The *host* is the application that embeds the grid. The
host writes an *adapter*, the code between the grid's contracts and the
host's *server*. The grid calls the adapter to fetch a level's rows and to
commit writes. It has no direct contact with the server. The grid ships
two adapters, one over REST endpoints and one over rows the host holds in
memory. With rows in memory there is no server, and the adapter's rows
stand in its place.

**Levels and rows.** The grid shows a hierarchy. A *level* is one list of
rows, the result of one query. A level's rows may form a tree, and a row
may be a *master row* with *detail levels* under it. A level is addressed
by its *path*: the root level's path is its name, and a detail level's path
extends its master row's level path with that row's key and the detail
level's name.

**The host's query.** A level is a client of a live query, in the sense of
Meteor's DDP, Firebase listeners and incremental view maintenance. The host
sets the query: its sort, filter, page and grouping. The grid receives
snapshots of the result. It doesn't set the query and can't evaluate it, so
the grid can't tell where an edited row now sorts, whether it still matches
a filter, or what a total should be.

**Derived values** are the values a write changes without writing them: a
footer total, a group's count and aggregates, a parent row's computed
columns, a server-computed column of the written row, and the row's
position, match and group under the query. They come only from the host's
endpoint.

### Terms

| Term | Meaning |
|---|---|
| **Data source** | The grid's connection to one backend. It holds the log, the clock and the commit in flight, and it outlives the levels built over it. |
| **Row identity** | In the log, `(path, key)`. A key is unique within one level path, not across the data source: the key `L1` can sit under master rows `O1` and `O2`. Nothing in the design tests a key alone. The runtime's own row identity also carries the displayed row's kind: `(path, kind, key)`. |
| **Above, below** | The rows *above* a row are its tree ancestors and the master rows of the detail levels it sits in, at any depth. The rows *below* it are the converse: its child rows and the rows of the detail levels under it. Across levels this is a path-prefix test. |
| **Live level** | A level that is built now: the root, or a detail level under an expanded master row. A level that isn't live holds no fetch. |
| **Request** | What a level asks its endpoint for: the query as the host set it. |
| **Epoch** | An opaque value naming one subscription to a query. Two snapshots with the same epoch are the same subscription with newer data. |
| **Fetch** | One request for a level's rows, sent to the adapter. A fetch is *sent*, and later it *lands*, when its rows become the level's, or it is dropped. A level's **last fetch**, also called its shown fetch, is the most recent one that landed. |
| **Snapshot** | What a level publishes to the rest of the grid: its rows, its marks and its epoch. |
| **Op** | One write: `Set k c v` puts `v` in cell `c` of row `k`, `Insert n` adds row `n`, `Remove k` deletes row `k`. *Made order* is the order in which the user made the ops. |
| **Draft** | A new row that isn't yet a saved row. The user hasn't saved it, or its save is on the way, or its save was refused, or its save's outcome is in doubt. |
| **Commit** | A batch of ops sent in one call to one level's endpoint. |
| **Outcome** | Where an op stands: draft, queued, in flight, answered, unknown or refused. |
| **Settled** | An op is settled once it is answered or unknown, which is when the grid stopped waiting for its request. `settledAt` is the clock at that moment. A refused op isn't settled, because it changed nothing. |
| **Log** | The ops the grid still needs, one log per data source, in made order. |
| **Clock** | A counter per data source, bumped on every request sent, every answer received and every commit failure. It orders the grid's own events. |
| **Plan** | What the grid does with one input: an ordered list of steps. |
| **Step** | One change a plan makes: to the log or to a level, a request sent, or an event told to the host. |
| **Rule** | One named case of the design, such as `edit.coalesce`: when it holds, and the steps it adds to the plan. |
| **Mark** | What the grid shows about an op beyond the data: *pending* (on a draft, *saving*), *updating*, *couldn't confirm* (also called unconfirmed; on a row, *couldn't confirm the delete*), *rejected* (the mark of a refused op), *may have been saved*. Marks are computed, never stored. |

## Principles

**Keep intent.** The grid never discards or reinterprets what the user
asked for because of a guess. It does so only on an authoritative fact: an
answer the grid received, the source's own statement about a snapshot, or
an action the grid itself took, which includes a later write the user made
through it. When the grid can't tell, it shows that to the user and keeps
the intent.

**Demand nothing of the server.** The grid sets contracts only for the
code the host writes against it, never for a server. It doesn't require
versions, watermarks, idempotency, deduplication, or any particular answer
to a write. Every guarantee holds whatever the server does, and is stated
over the answers the grid received.

**Run to completion.** The grid handles its inputs one at a time, each in
its turn, and no step runs its effects in the middle of another step.

### The adapter's obligations

*Demand nothing of the server* applies to the server and doesn't apply to
the host's adapter. The grid sets four obligations for the adapter, and an
adapter can always meet them.

**Commits complete.** A commit's promise fulfills, rejects or throws. When
a server doesn't answer, the commit throws, on a timeout or a network
error. One commit is in flight per data source, so a commit that never
completed would stall every write.

**Fetches are fresh.** Each fetch is a new request, sent when the fetch is
called. It is not a share of a request already in flight, and not a client
cache. This is required because the clock is sound only if a fetch sent
after an answer reaches the server after it.

**Inserts return keys.** An insert's answer carries the saved row's key,
taken from the body, a `Location` header, or the draft's own key when the
server keeps it. The grid already requires a key of every fetched row, and
no client could edit a new row without one. An adapter that can't learn the
key leaves row creation off (`allowPhantoms`) and never makes a key up.

**Keys are unique.** `makeRowKey`, which names a draft, returns keys that
are unique across clients. The default is a UUIDv7.

## The kernel

What the grid shows is computed from the rows of the last fetch and the
log, as in Replicache and in client prediction with server reconciliation.
The kernel is the state and the definitions below, together with the
rename of a draft's key to its saved key ([A saved row's key](#a-saved-rows-key)),
since every definition reads keys after it. Every later section refers to
the definitions by name.

### State

```haskell
newtype Clock = Clock Int   -- per data source
newtype Epoch = Epoch Int   -- per subscription; opaque, compared for equality only

data Fetch = Fetch          -- per level: the last fetch that landed
  { rows :: [TreeNode], epoch :: Epoch, request :: Request, sentAt :: Clock }

data LoggedOp = LoggedOp    -- one log per data source, in made order
  { path    :: Path
  , op      :: CommitOp     -- Set k c v | Insert n | Remove k
  , madeIn  :: Epoch        -- the level's epoch when the op was queued;
                            -- read only for inserts
  , outcome :: Outcome
  , earlier :: Maybe Clock  -- inserts only: the settledAt of the unknown
                            -- insert this one took the place of
  }

data Outcome
  = Draft                          -- an insert the user hasn't saved
  | Queued
  | InFlight
  | Answered Clock Answer          -- settledAt, and what the answer carried
  | Unknown  Clock (Maybe Reason)  -- settledAt: when the grid gave up. The
                                   -- reason: on an insert saved again, the
                                   -- server's refusal of the new attempt
  | Refused  Reason                -- the server said no, or the grid
                                   -- refused the op itself
```

That is all the state. The log holds only ops, and what the grid learned
about an op, or couldn't learn, is part of that op's outcome.

```
 Draft ──save──┐
               ▼
 made ────► Queued ────► InFlight ──┬──► Answered ──► leaves once no fetch needs it
                                    ├──► Refused
                                    └──► Unknown ───► Answered, when a fetch confirms it
```

The diagram shows the main path. A queued op can also be refused locally,
and a new queued op takes the place of a refused or unknown op when the
user saves again or retries.

### `includedIn`: whether a write is in a fetch

```haskell
includedIn :: LoggedOp -> Fetch -> Bool
includedIn o f = maybe False (< sentAt f) (settledAt o)
-- settledAt: the clock in Answered or Unknown; Nothing otherwise
```

**An op is in a fetch only if it settled before the fetch was sent.** A
level with no last fetch includes nothing. No other code decides whether a
write is in a fetch.

The test is sound when the two stamps sit on the right side of the real
events:

```
server finished the write  ≤  settledAt  <  sentAt  ≤  server began the read
```

`sentAt` is stamped before the request goes to the adapter, which is why
*Fetches are fresh* is an obligation. `settledAt` is stamped when the
answer is handled. Under *Run to completion* both are stamped in the order
the inputs are handled, which keeps the condition. The condition is
required in its own right, though, and must hold wherever the stamps are
taken. A late `settledAt` or an early `sentAt` only keeps an op on top
longer, which is safe, whereas the reverse would break the test.

The first inequality holds for an answered op when the server finished the
write before it answered. It can fail for an unknown op, whose request may
still arrive.
[Resolving an unknown op](#resolving-an-unknown-op) handles that case.

### `view`: what a level shows

```haskell
view :: Fetch -> [LoggedOp] -> [Row]
view f log = foldl apply (rows f) (mergeOrder (filter onTop log))
  where onTop o = not (o `includedIn` f) || unknownInsert o
-- mergeOrder: the settled ops by settledAt, ties in made order; then the
--   unsettled ops in made order
-- unknownInsert: an insert whose outcome is Unknown
```

A level at path `p` shows `view (lastFetch p) [ o | o <- log, p ∈ reaches o ]`.
The ops the fetch doesn't include are applied on top of its rows. An
unknown insert stays applied on a fetch that includes it too, because a
missing row is not evidence that the insert failed. Before a level's
first fetch lands, `view` applies every op over no rows, and the epoch an
answered insert is compared with is the level's current one.

| Op | Outcome | What `apply` does |
|---|---|---|
| `Set k c v` | queued, in flight, unknown | Cell `(k, c)` shows `v`. With no row `k`, nothing. |
| | answered | Cell `(k, c)` shows the value the answer carries, or `v` when it carries none. |
| | refused | Nothing. The cell carries a rejected mark, which keeps `v` so the user can apply it again. |
| `Remove k` | any but refused | Row `k` is absent. |
| | refused | Nothing. The row carries a rejected mark if the fetch shows it. |
| `Insert n` | draft | The draft row. |
| | queued, in flight | The draft row, shown as saving. A fetched row with key `n` is hidden behind it, because by *Keys are unique* it is this insert's row. |
| | answered, `madeIn` equal to the fetch's epoch | The saved row. It replaces a fetched row with its key, or sits where the draft was. |
| | answered, another epoch | Nothing. The level fetches once more, because the grid can't place a row in a query it can't evaluate. |
| | unknown | The draft row, marked "may have been saved". |
| | refused | The draft row, marked rejected. A fetch that shows its key retires it as saved ([A refused insert](#a-refused-insert)). |
| any answered op | | The `footerRows` and `parentValues` its answer carries replace the footer, or the parent row's cells. |

`apply` matches rows by identity, `(path, key)`. An op that reaches a
level above its own changes no row there. Only the `parentValues` its
answer carries land there.

An unknown set or remove that the fetch includes is not on top, so `view`
shows the fetch's own value or row for it. Its mark is computed from that
fetch ([Resolving an unknown op](#resolving-an-unknown-op)).

**In a tree level a row shows only under rows that show.** A remove takes
the rows below its row from view along with it. A draft under a row that
is gone isn't shown, and its insert stays in the log, as an op does whose
level isn't live.

**Restated derived values.** A footer and a parent's cell are registers:
they show the last restatement in merge order, over the last fetch. Whether
they may be out of date is not part of `view`. It is given by `dirty`.

### `reaches` and `needed`: when an op leaves

```haskell
reaches :: LoggedOp -> [Path]
reaches o = nub ( path o
                : [ p | p <- pathsAbove o, refetchOnChildWrite p ]
               ++ [ p | isRemove o, p <- pathsBelow (rowOf o) ] )
-- pathsAbove: the levels of the rows above the op's row
-- pathsBelow: the levels under the removed row
```

An op is applied at every path it reaches, while the fetch there doesn't
include it. Its derived values may be at the paths above, and
`parentValues` lands at one of them. A host whose level has no columns
derived from the rows below it opts that level out with
`refetchOnChildWrite: false`.

The paths below a removed row are rarely live, since its detail levels
close with it. They matter when the row comes back, because the server
refused the remove or a fetch shows the row of an unknown remove. The
levels that were open under it then open again
([The runtime](#the-runtime)), and each fetches after the remove's answer,
so `needed` keeps nothing longer for those paths.

```haskell
needed :: LoggedOp -> Bool
needed o = case outcome o of
  Answered t _ -> any (behind t) (reaches o)
  _            -> True
  where behind t p = any (\f -> sentAt f < t) (lastFetch p ++ fetchInFlight p)
```

An answered op leaves the log by causal stability (Birman, Schiper and
Stephenson, 1991): a message is kept until every recipient has seen it.
The recipients are the fetches at the paths the op reaches. Once no fetch
that can still land was sent before the op settled, every fetch includes
it, and it leaves. At a path with no live level an answered op is never
behind, because a level built there later fetches after it. An op with any
other outcome stays until one of the rules in
[How an op leaves the log](#how-an-op-leaves-the-log) applies.

The log isn't compacted, because between fetches it holds one small op per
edit, and replaying hundreds takes microseconds. Folding ops together also
wouldn't change what a publish costs to render, since `view` gives the same
rows. Compaction can be added if a long session's log is ever measured to
matter.

### `dirty`: a level that is behind its writes

```haskell
dirty :: Path -> Bool
dirty p = live p && any (\o -> settled o && p ∈ reaches o
                               && not (o `includedIn` lastFetch p)) log
-- settled: Answered or Unknown
```

A live level is dirty while a settled op that reaches it isn't in its last
fetch. For answered ops, "this level is dirty" and "this level's writes are
still in the log" are one fact. Any fetch of the level sent after the last
of those ops settled clears it, whatever sent the fetch, and a fetch sent
before doesn't. `dirty` is computed, never stored.

### `reads`, `writes`, `after`, `needs`: how ops depend on each other

```haskell
type RowId = (Path, RowKey)
data Item  = Exists RowId | Cell RowId ColId

reads, writes :: LoggedOp -> Set Item
reads  (Set k c _) = { Exists r | r <- k : above k }
reads  (Insert n)  = { Exists r | r <- above n }     -- atIndex is a placement hint, not a read
reads  (Remove p)  = { Exists p }
writes (Set k c _) = { Cell k c }
writes (Insert n)  = { Exists n } ∪ { Cell n c | c <- cols }
writes (Remove p)  = { Exists r, Cell r c | r <- p : below p, c <- cols }

-- conflict order: b must reach the server after a
b `after` a = madeBefore a b && (writes a `overlaps` (reads b ∪ writes b)
                                 || writes b `overlaps` reads a)

-- reads-from: b means something only if a succeeded
b `needs` a = b `after` a && isInsert a && Exists (rowOf a) ∈ reads b
```

These are the conflict order and the reads-from relation of
serializability theory (Bernstein, Hadzilacos and Goodman, 1987). The sets
are symbolic: every test needs only keys and `above`. Only an insert can
make a precondition true, so only inserts are ever needed. `needs*` is the
transitive closure. Since only inserts are needed, and a read is only
"this row and the rows above it exist", `b needs* n` for an insert `n` is
exactly "`b` acts on `n` or on a row below it".

| Earlier | Later | `after` | `needs` |
|---|---|---|---|
| `Insert n` | a set on `n` | yes | yes |
| `Insert p` | `Insert n` under `p` | yes | yes |
| `Insert n` under `p` | `Remove p` | yes | no |
| `Set k c` | `Set k c` | yes | no |
| `Set k c` | `Remove k`, or a remove above `k` | yes | no |
| `Set k c` | `Set j d`, `j ≠ k` | no | no |
| a set on `n` | `Insert m` under `n` | no | no |

**The relations are the specification.** The reference model computes them,
and the promises are stated over them. The product doesn't implement them
directly. It meets them with a FIFO queue and an ancestry test
([Ordering writes](#ordering-writes)).

### `covers` and `replaces`: when a later op stands in for an earlier one

```haskell
-- y covers x: y writes everything x wrote
covers :: LoggedOp -> LoggedOp -> Bool
y `covers` x = case op y of
  Set _ _ _ -> isSet x && cellOf x == cellOf y
  Remove _  -> rowOf x == rowOf y || rowOf x `isBelow` rowOf y
  Insert _  -> False
-- rowOf and cellOf are identities: they carry the op's path

-- y replaces x: the user's later op y takes the place of x's outcome
replaces :: LoggedOp -> LoggedOp -> Bool
y `replaces` x = madeBefore x y && case outcome x of
  Refused _   -> not (isInsert x) && writes x `overlaps` writes y
  Unknown _ _ -> isSet x && isSet y && cellOf x == cellOf y
  _           -> False
```

`covers` is about a later op that succeeded: once `y` is answered, it is
the user's intent for everything `x` wrote. `replaces`, by contrast, is
about a later op the user made at all, whatever its outcome and whether it
was made before or after `x`'s outcome arrived. By *Keep intent* a later
write the user made is an authoritative fact about what they want.

### `held` and `mayHaveLanded`: an insert in doubt

```haskell
-- o acts on a draft whose insert is unknown, or on a row below it
held :: LoggedOp -> Bool
held o = any (\n -> n /= o && isInsert n && isUnknown n
                    && (rowOf o == rowOf n || rowOf o `isBelow` rowOf n)) log

-- some attempt of the insert n may have reached the server
mayHaveLanded :: LoggedOp -> Bool
mayHaveLanded n = isInFlight n || isUnknown n || isJust (earlier n)
```

### The epoch

A snapshot's epoch, compared with the epoch of the snapshot before it, shows
whether it is the same subscription with new data, or a new subscription.
.NET's `Reset` and Rx's `switch` make the same distinction. The epoch is **required** on every snapshot, and the grid
stamps it, so no source counts as one subscription forever. It determines only two
things: how scroll carries over ([The runtime](#the-runtime)), and whether
an answered insert can be placed (`view`).

The grid can't tell from the epoch whether a row still exists. Within an
epoch or across epochs, a row may leave because it was deleted or because
it stopped matching. So edits, drafts and the filter reveal don't depend on
the epoch.

## Promises

The clock gives the order of the grid's events. An answer *precedes* a
request if it arrived before the request was sent, and two requests out at
once are *concurrent*. The display is a deterministic function of the
requests the grid sent and the answers and failures it received.

| Promise | Statement |
|---|---|
| **Ordered writes** | One commit is in flight per data source, and a commit holds ops of one path. Ops go out in made order, except that an op which doesn't act on a held op's draft passes the held op. So an op goes out only once every op it is `after` has gone out, except a remove passing a held op it covers. No op goes out before an insert it `needs` is answered, and no two ops related by `after` share a commit. In a delete of several rows, no row's remove goes out before the remove of a row below it, unless that remove is held. Ops reach the server in the order they left, unless a request the grid stopped waiting for arrives late. |
| **Pending ends** | The channel is never idle while an op is eligible, and each commit carries the oldest eligible op. So once an op is made, it stops being pending within one round trip per commit that goes out ahead of it, plus its own. An unknown op adds the round trip of the fetch that checks it. Two waits are exempt, and the user sees both: an op held behind a draft marked "may have been saved", and an unknown op while an editor is open at its level. The bound is stated for a server that answers. |
| **Answered means accepted** | A fulfilled answer settles a write. The cell shows the values the answer carries, or the submitted value. A value the server stored differently and didn't report shows at the next fetch. An op shows as refused only on a no: the server's, the host's `resolveUnknown` reporting it not applied, or the grid's own refusal of an op that needs a refused insert. A request that failed without an answer never shows as refused. |
| **Own writes stay shown** | An op shows, pending and then answered, until a fetch sent after it settled lands. No earlier or concurrent fetch hides it. |
| **Derived values catch up** | After a write settles, its level and the live levels above it show *updating* until a fetch that includes it lands. Such a fetch goes out within `refreshMaxWait` unless an editor is open there. It lands once the level's fetches pause for one round trip, because a user paging faster than that keeps aborting it. Every derived value is covered, declared or not. Nothing shows *updating* while a write is only in flight. |
| **Latest request wins** | Only the last fetch sent at a level lands. Sending a fetch aborts the one before. An answer is checked when it is handled, so one already queued when a newer fetch was sent is dropped too. |
| **No silent loss** | An op ends answered and included in a fetch, superseded by a later write of the user's that covers it, replaced by the user, or dropped by the user. Until then it is in the log, and it shows as pending, unconfirmed or refused wherever its row is shown. The log ends when the host closes the grid, and `hasUnsavedWork` says beforehand whether that would drop anything. |
| **Closing sends nothing** | Once the data source is disposed the grid sends no commit and no fetch, and only a request already out can still reach the server. Until then `hasUnsavedWork` is yes exactly while an op is queued or in flight, or something the user can get to is a draft, pending or marked. When it is no, every op the server answered has reached the server. |
| **One verdict per cell** | A mark on a cell names the latest value the user set there. A set the user replaced or dropped never comes back as a mark. |

**A write's answer and a concurrent fetch.** For what a write wrote, the
grid shows the write's answer over a concurrent fetch. It does so because
the fetch may have been served on either side of the write, whereas the
answer is about that cell and carries the user's intent.

### Conformance

```
For any server, for every snapshot s that the level at path p publishes:
  the rows of s  ==  view (lastFetch p) [ o | o <- log, p ∈ reaches o ]
  every mark in s, updating included, is computed from the log and the last fetches

For any firing times of the refresh timers, both hold unchanged.

With a server that gives the session read-your-writes (and monotonic reads),
the session guarantees below also hold, per cell, for this user's answered writes.
```

### With a server that shows a session its own writes

`includedIn` depends on one property of the server: a read the grid sends
after it received a write's answer observes that write. That is
**read-your-writes**, one of Bayou's session guarantees (Terry et al.,
1994), given by the server to the grid's data source as one session.

- **Linearizability** (Herlihy and Wing, 1990) gives it to every session at
  once: an operation that starts after another finished observes it. A
  Rails or Django app over one Postgres primary, with plain ORM writes,
  commits before it answers, and each read observes every earlier commit,
  so it qualifies.
- **Routing a session's requests to one replica** gives it too.
- **Reading from the primary for a set delay after a session's write**, as
  Rails' role switching does, gives it only while replica lag stays under
  the delay. There the guarantee holds with high probability, not always
  (probabilistically bounded staleness, Bailis et al., 2012).

Then, for this user's own **answered** writes, per cell:

- **Read-your-writes.** No shown value is older than one of the user's
  answered writes. Before a fetch that includes the write lands, the log
  shows it. Once one lands, that fetch observed it.
- **Monotonic reads,** if the server also gives the session monotonic
  reads, as linearizability does. No landing fetch shows an older state
  than the one before it, because only the last fetch sent lands, and it
  was sent after the previous one landed.

**The guarantees hold per cell only.** One fetch's rows, count and footer
may come from separate statements, so values across cells can mix server
states (*fractured reads*, Bailis et al., 2014).

Kleppmann's read-your-writes technique (*Designing Data-Intensive
Applications*, ch. 5) is the reverse of this one. There the client
remembers its write's timestamp and the replica waits until it has reached
that timestamp. Here the client decides from its own event order whether a
read could include a write.

Replicas without session routing, response caches (HTTP, CDN, app cache)
and servers that answer before they commit give neither guarantee. With
those the promises fall back to "the server's latest word". For an
**unknown** op `includedIn` is not sound with any server, because a request
the grid stopped waiting for can be applied after a fetch sent later.

### Not promised

No client could promise these alone.

- **Session guarantees the server doesn't give.** The grid passes Bayou's
  guarantees through but can't create them, because without a server
  version a lagging replica and another client's overwrite look the same.
  Of the other two, *monotonic writes* is Ordered writes, except for a
  request the grid stopped waiting for that arrives late.
  *Writes-follow-reads*, that a write made after reading W is ordered after
  W at every replica, concerns only replicated servers, and with one
  primary it holds by itself.
- **Exactly-once delivery, and exact resolution of an unknown outcome.**
  This is the Two Generals problem (Akkoyunlu et al., 1975; Gray, 1978) and
  RPC's "maybe" semantics (Birrell and Nelson, 1984): only a server that
  remembers request ids makes a failed call at-most-once. The grid doesn't
  resend. Retrying is left to the adapter, because only the host's authors
  know whether its server can safely take a repeated request. So unknown
  ops are outside the two session guarantees above, and a fetch's verdict
  on one is never taken as exact. This has two consequences:
  - **A matching value isn't proof of provenance.** A fetch showing the
    user's value is consistent with their write and also with another
    client's write of the same value. So the grid says "the server shows
    your value".
  - **A late request can overwrite a later write.** For example, a set of A
    to 1 times out, a set of A to 2 is confirmed, and then the first
    request arrives. The server holds 1 and the grid shows 2 until the next
    fetch. The Thomas write rule, monotonic writes, fencing tokens and
    `If-Match` all prevent this only at the server
    ([Extension](#extension-a-version-from-the-adapter)).
- **That an edit made just before the grid is closed is saved.** Closing
  drops what isn't sent yet. A host that can't lose it asks
  `hasUnsavedWork` first ([Closing the grid](#closing-the-grid)).

## Plans

The grid handles its inputs one at a time (*Run to completion*). What it
does with one input is a **plan**: an ordered list of **steps**. A step
changes the log or a level, sends a request, or tells the host. Each step
is planned against the state the steps before it left, so a plan is read
from the top.

A plan is made in four phases, and the next four sections follow them:

1. [What an input does](#what-an-input-does): the input's own steps.
2. [What follows from the state](#what-follows-from-the-state): the steps
   that are due whatever the input was. An op leaves the log, a refused
   draft whose row a fetch shows is retired as saved, or a level closes or
   opens again.
3. [Ordering writes](#ordering-writes): the next commit, when none is in
   flight.
4. [What the host is told](#what-the-host-is-told).

**Every rule has a name.** The tables in these sections give one rule per
row: the case, the steps, and the rule's name, such as `edit.coalesce`.
The reference model holds the same rules under the same names, and each
step of a plan the model makes carries the name of the rule that produced
it ([Verification](#verification)). So a rule here can be found in the
model, and a plan the model prints can be read against these tables. For
example, the server refuses an insert while a set on the new row waits
behind it:

```
commit answered: refused
    received @3                           [answer.received]
    outcome #2 refused                    [answer.refused]
    outcome #3 refused locally            [insert.local-refusal]
    emit failed #2 insert :n=1, rejected  [host.failed]
```

**A plan holds only what changes.** What a level shows, every mark,
whether a level is dirty and the unsaved-work answer are not steps. They
are computed from the state a plan leaves, by the kernel's functions.

### Steps

| Step | What it does |
|---|---|
| **make** | Adds an op at the back of the log, queued or as a draft. The op records its level's epoch and the rows above its row. |
| **edit the draft** | Changes the row that an unsent insert carries. |
| **requeue** | Makes an op again: the op leaves its place, and a new op stands in for it at the back of the log, queued. |
| **outcome** | Changes an op's outcome: it becomes answered, unknown or refused, or queued again. |
| **drop** | Takes an op out of the log, for one of the reasons in [How an op leaves the log](#how-an-op-leaves-the-log). |
| **rename** | Makes every op that names a draft's key name its saved key ([A saved row's key](#a-saved-rows-key)). |
| **send** | Sends a commit: its ops become in flight. Stamps the clock. |
| **received** | Ends the commit in flight. Stamps the clock. |
| **fetch** | Sends a fetch of a level's current request, in place of the one before. Stamps the clock, as the fetch's `sentAt`. |
| **land** | Makes the fetch that is out the level's last fetch. Stamps the clock. |
| **query** | Starts a new epoch at a level, under its new query. |
| **open**, **close** | Builds a level, with a new epoch and no fetch, or closes one, which then holds no fetch. |
| **dispose** | Disposes the data source. |
| **emit** | Tells the host `saved` or `failed`. |
| **promise** | Makes, moves or settles the promise of a save or a remove the host holds ([The promises of a save and a remove](#the-promises-of-a-save-and-a-remove)). |

Four steps reach outside the grid. *Send* calls the adapter's commit
endpoint, *fetch* calls the adapter's fetch, *emit* calls the host's
listener, and *promise* settles the host's promise. Every other step changes only the grid's own state.

## What an input does

The grid's inputs are the user's actions, the host's calls, a commit's
answer, a fetch that lands, and a refresh or a retry of a load that comes
due. A host's call that writes is the user's action of the same kind
([New rows](#new-rows)).

### An edit to a cell

| The row is | Steps | Rule |
|---|---|---|
| a draft whose insert is unsent (its outcome is `Draft`) or refused | Edit the draft: the insert's row takes the value. No set is made. | `edit.draft` |
| | Drop the refused sets on that cell. | `edit.draft-clears-refused` |
| any other row: a saved row, or a draft whose insert is queued, in flight or unknown | Drop the queued set to the cell, if there is one. | `edit.coalesce` |
| | Make a set, queued at the back. | `edit.set` |

A set on a draft whose insert is queued or in flight waits behind the
insert. A set on a draft whose insert is unknown is held behind it
([Ordering writes](#ordering-writes)).

**Coalescing (`edit.coalesce`).** The new set goes to the back, where it
was made, and the replaced set leaves unanswered. Because the new set goes
to the back, made order needs no guard against passing an insert or a
remove on the row.

### A remove of a row

| The row is | Steps | Rule |
|---|---|---|
| a saved row | Make a remove, queued at the back. | `remove` |
| a draft, and some attempt of its insert may have reached the server (`mayHaveLanded`) | The same. The remove waits behind the insert, and is held while the insert is unknown. | `remove` |
| a draft, and no attempt of its insert can have reached the server | Drop the ops on the draft or below it, then the insert. Nothing is sent. | `remove.discards-draft` |

**Removing a draft** is a discard only when `mayHaveLanded` is false: the
insert is unsent or refused, or it is queued, and no earlier attempt of it
is in doubt. Otherwise the remove is an op like any other on the row. It
waits behind the insert, and goes out once the insert is answered. That
includes a draft saved again while an earlier attempt is in doubt, whose
new insert is still queued. If the server then refuses the insert, and no
earlier attempt is in doubt, nothing is left to remove, and the draft is
discarded (`insert.refused-nothing-to-remove`, under
[Outcomes](#outcomes)).
Discarding at once would break *Keep intent*, because the insert could
land after the discard, and the row would come back unmarked.

So remove and discard differ for a draft that may have been saved. Remove
asks the server to delete the row, whereas discard drops the local draft
and shows whatever the server has.

**A delete of several rows is made deepest row first.** It is one remove
per row, each made by the rule above. Under the row rule
([Ordering writes](#ordering-writes)) the removes then leave one layer of
the tree per commit, the rows below before the rows above. That order
works on a server that removes the rows below a removed row, on one that
refuses to remove a row that has them, and on one that does neither. The
rows leave the screen at once, so the extra round trips, one per layer,
aren't seen.

A remove also takes the detail levels under its row from view
(`level.closes`, under
[What follows from the state](#what-follows-from-the-state)).

### New rows

**A draft is an insert in the log.** It has the outcome `Draft` while the
user types and is queued once they save. The row the user sees is computed
by `view`, so a new row is never tracked in two places, and nothing has to
keep a draft and its insert in agreement.

| Input | Case | Steps | Rule |
|---|---|---|---|
| A draft enters the log | a new row first holds a value, or the host adds a row | Make an insert, as a draft. | `draft.new` |
| The user saves a draft | the draft is unsent, refused, or marked "may have been saved" | Requeue the insert at the back, under the level's current epoch and the draft's own key, with the values the user sees. If the insert is unknown, or already records an earlier attempt, the new insert records `earlier`. | `save.insert` |
| | | Requeue behind it, in their order, the ops on the draft or below it that were waiting or refused. | `save.dependent` |
| | the insert is queued or in flight | Nothing. | |
| The user discards a draft | | Drop the ops on the draft or below it, then the insert. Nothing is sent. | `discard` |
| The user empties a draft the grid made, before saving it | | The same. | `discard` |

An edit to a draft and a remove of a draft are in the two tables above.

**A draft enters the log when it first holds a value, or when the host adds
it (`draft.new`).** The blank row the grid offers for new entries, and a
blank child row, belong to the runtime until a value is written into them.
They come and go by the runtime's own rules, and one that goes loses
nothing. A draft the host adds is in the log from the call, blank or not,
because the host asked for the row. A draft the grid made that the user
empties before saving it leaves the log again, as a discarded one does,
and the runtime decides whether the blank row stays as the entry row.

**A snapshot marks a draft by its row kind.** A draft row carries the draft
kind, as the runtime's row identity `(path, kind, key)` does, through
saving and every mark, until its insert is answered. It is then a data row
under its saved key.

**`atIndex` is a placement hint.** It isn't a read, because as a read it
would make every insert at a level conflict with every other. The answered
row shows where the draft was until the next fetch shows where the server
put it. Under grouping it stays under the group it was drafted in until
then, even when its values name another, as an edited row does.

**Saving (`save.insert`)** keeps the draft's key, which is what lets a
fetch showing the key retire the draft as saved. It also lets a server
that checks keys refuse a duplicate, though the design asks that of no
server. Saving a draft whose insert is queued or in flight adds nothing.
The edits made since are already sets queued behind the insert, and a
second insert would only make a duplicate. A host's save of that draft
waits on the insert already out.

**Saving sends the values the user sees.** An edit to a draft marked "may
have been saved" is a set held behind its insert. Saving the draft again
sends a new insert with the values on screen, which include those sets,
and the sets stay queued behind it (`save.dependent`). If an earlier
attempt made the row, the server refuses the new insert, a fetch showing
the key retires it as saved, and the sets then go out. Otherwise the new
insert makes the row with the user's values, and the sets repeat them. An
insert that carried the old values would be refused for the old value on
every save, after the user had fixed it.

**Discarding (`discard`)** sends nothing. If an attempt of the insert
reached the server, its row shows at the next fetch like any server row,
because the user discarded the draft and asked nothing of the row.

**The host's calls are the user's actions.** `removeRow` on a draft's key
is the remove above: it discards a draft no attempt of which may have
reached the server, and otherwise queues a remove of the row. The drafts
API keeps the discard as a call of its own (`drafts.remove`). Its save
(`drafts.commit`) and its edit of a cell (`drafts.setCell`) are the user's
save and edit.

**In a tree level a child is added only under a saved row.** A row whose
save is still out, refused or in doubt takes no children. So an insert
never `needs` another insert at its own path.

#### A saved row's key

When the answer's key differs from the draft's, the grid renames every op
that names the draft's key, as its row, as a row above it, or in its path.
It does this once, when it handles the answer. `reads`, `writes`, `reaches`
and `view` all read keys after the rename. The rename always precedes an op
on the new row going out, because that op is `after` the insert, so it is
in a later commit, sent only after the insert's answer is handled. An op's
record of the rows above it never names a draft's key, because a child is
added only under a saved row, so the rename has nothing to rewrite there.

The rename also applies to the endpoint. A detail level's commit endpoint
is built from the keys of its master rows, so a level under a draft would
send to a URL naming the draft's key. When a path is renamed, the endpoint
for the new path is built again with the saved key, and the renamed ops go
through it.

With a server that assigns keys, a fetch can bring the saved row before
the insert's answer. It shows beside the draft until the answer maps the
draft to it, which leaves one row.

The runtime follows the rename in the same step. The cursor, the
selection, an editor open on the row and the row's expansion move to the
saved key, so none of them sees the draft's key leave and another arrive.

#### A refused insert

A refused insert stays in the log as an unsent draft, marked rejected.
Beside a remove or a discard of the draft, these rules act on it:

- When the refusal arrives, the queued ops on the draft or below it are
  refused locally, and they stay with the draft (`insert.local-refusal`,
  under [Outcomes](#outcomes)).
- An edit changes the insert's row (`edit.draft`).
- Saving the draft again queues a new insert at the back, and the ops
  refused locally are queued again behind it (`save.insert`,
  `save.dependent`).
- A fetch showing its key retires it as saved (`retire.refused-insert`,
  under [What follows from the state](#what-follows-from-the-state)).

**Why a fetch showing its key retires it.** By *Keys are unique* that row
can only be this draft's, so the server saved it and the refusal was
wrong. A host function that throws after the server saved reports exactly
that, because a throw counts as a refusal. The retirement happens whether
the fetch landed before the refusal or after it. The insert becomes
answered at the clock when the grid learns of it, so only a later fetch
includes it, and the level refreshes for the values the row changed.

#### An unknown insert

**A missing row never resolves an unknown insert.** The draft stays as the
user left it, marked "may have been saved", and isn't resent. Its level
refreshes at once, like any unknown op's, and `view` keeps the draft
through that fetch and every later one. Beside a discard of the draft,
these rules act on it:

- A fetch showing its key retires it as saved (`land.retires-insert`,
  under [A fetch lands](#a-fetch-lands)). This happens only with a server
  that keeps client keys.
- An edit is a set held behind the insert, and a remove is a remove held
  behind it (`edit.set`, `remove`).
- An answered remove of a row above the draft supersedes it
  (`supersede`).
- Saving the draft again puts a new insert in its place, at the back
  (`save.insert`). The old request may still arrive, so the new insert
  records `earlier`, the `settledAt` of the unknown insert it replaces.
  Each later save of a draft still in doubt records it again, so once an
  attempt may have landed, `earlier` stays set. The ops held behind the
  old insert are queued again behind the new one, in their order.
- A refusal of the new insert leaves it unknown
  (`insert.refused-again`, under [Outcomes](#outcomes)).

Otherwise the user decides: save again, where the mark warns of a
duplicate, or discard. Leaving the row is neither. Only an explicit save
sends the draft again, whatever the runtime does when the user leaves a
draft it never sent, because a duplicate row is worse than a draft that
waits, and the mark already tells the user.

#### A key collision

A collision comes only from a `makeRowKey` that breaks *Keys are unique*.
The runtime reports it and moves the draft to a fresh default key.

### Retry and keep server value

The user picks one of the two on a mark that says the grid couldn't
confirm a write ([A fetch lands](#a-fetch-lands)).

| The user picks | On | Steps | Rule |
|---|---|---|---|
| *Retry* | a set marked "couldn't confirm" | Make a new set of the value, queued at the back. The unknown set then leaves, replaced by it (`replace`). | `retry.set` |
| *Retry* | a remove marked "couldn't confirm the delete" | Drop the unknown remove, and make a new remove in its place, queued at the back. | `retry.remove` |
| *Keep server value* | either | Drop the op. Nothing is sent. | `keep` |

### Outcomes

The adapter distinguishes three outcomes, per op, through the commit's
result type.

- **Answered.** The op's result is fulfilled. A plain "200 OK" settles a
  set at the submitted value.
- **Refused.** The op's result is rejected: the server said no.
- **Unknown.** The grid can't tell whether the server applied the op. The
  op's result is `unknown`, or the whole commit threw, rejected, or
  returned the wrong number of results, which makes every op in it
  unknown.

| The op's result | Case | Steps | Rule |
|---|---|---|---|
| any | | Received: the commit in flight is over. Every outcome below takes the clock this step stamps. | `answer.received` |
| any | the op left the log while its request was out | Nothing. The rows below are for an op still in the log. | |
| fulfilled | | The op becomes answered, with what the answer carries. If an insert's saved key differs from the draft's, rename. | `answer.fulfilled` |
| unknown | | The op becomes unknown. | `answer.unknown` |
| rejected | an insert, and an earlier attempt of it is in doubt (`earlier` is set) | The insert becomes unknown, and keeps the refusal to show beside "may have been saved". | `insert.refused-again` |
| rejected | an insert with no earlier attempt in doubt, whose draft the user removed while it was out | Drop the remove and the other ops on the draft or below it, then the insert. | `insert.refused-nothing-to-remove` |
| rejected | any other op | The op becomes refused. | `answer.refused` |
| | and that op is an insert | The queued ops on the draft or below it become refused locally, with a reason naming the insert. | `insert.local-refusal` |

**An unknown op (`answer.unknown`)** keeps showing the user's value as
pending, and makes its level due for a refresh at once. The grid doesn't
resend.

**A refused set or remove (`answer.refused`)** stays in the log, shown by
its rejected mark, until a later op of the user's `replaces` it
(`replace`). A refused insert is covered in
[A refused insert](#a-refused-insert).

**A refusal applies only to the attempt it answers
(`insert.refused-again`).** The server may refuse the new insert because
the first attempt created the row. With no contract on the server's
answers, the grid can't tell that refusal from any other. So when an
insert with `earlier` set is refused, it stays unknown, marked "may have
been saved", and the draft shows the refusal beside that mark. A fetch
showing its key retires it as saved, as for any unknown insert. An insert
becomes refused only when no earlier attempt of it is in doubt. Otherwise
a save that went through would show as a rejected draft over its own row,
after every later fetch. The refusal is shown because it may be about the
values, and the user has to know that to fix them.

**Local refusal (`insert.local-refusal`).** Every op refused locally
`needs*` a refused insert. Such an op goes out only if the draft is saved
again (`save.dependent`) or a fetch retires its insert as saved
(`retire.requeue`).

#### How the adapter states an outcome

To refuse a commit, an endpoint that saves the commit in one transaction
returns a rejected result for each op. Rejecting the whole promise means
unknown.

**What `commitEach` reports.** `commitEach` is the stock endpoint that
calls one host function per op: one saves a cell, one adds a row and one
removes a row. The host function states the op's outcome. `commitEach`
doesn't read a thrown error to guess one.

| The host function | Result |
|---|---|
| returns its answer | Answered. |
| returns `refused(reason)` | Refused: the server said no. |
| returns `unknown(reason)` | Unknown. |
| throws | Refused, with the error's message as the reason. |

`refused` and `unknown` are values the grid exports. A host can write its
functions either way. A function that only throws never reports an unknown
outcome, so a request lost after the server applied it is marked rejected.
For an insert, a fetch that shows the row's key then retires the draft as
saved ([A refused insert](#a-refused-insert)). A draft the user removed or
discarded before that fetch is gone, though, and its row shows at the next
fetch like any server row. A host that wants a lost request kept and
resolved returns `unknown` for it.

**Which requests are unknown.** A host function that returns `refused` and
`unknown`, and a host endpoint that batches, classify each op's request in
the same way.

| The op's request | Result |
|---|---|
| 2xx | Answered. |
| 4xx, or 500 | Refused: the server said no. A 500 sent after the server saved is rare, and the cost is a mark the user can retry. |
| A timeout, a network error, 502 or 504 | Unknown. `fetch` can't tell a request never sent from a connection lost after the server applied it, and a proxy's 502 or 504 gives no information about the server behind it. |

### A fetch lands

Only the last fetch sent at a level lands (*Latest request wins*). An
answer to an earlier one is dropped, and plans nothing.

| Case | Steps | Rule |
|---|---|---|
| always | Land: the fetch becomes the level's last fetch. | `land` |
| an unknown set at the path settled before the fetch was sent, and the fetch shows its row with its value | The set becomes answered, with no values, keeping the clock at which it went unknown. It is **confirmed**. | `land.confirms-set` |
| the fetch shows the key of an unknown insert at the path, whenever the fetch was sent | The insert becomes answered with the fetched row, keeping the clock at which it went unknown. It is **retired as saved**. | `land.retires-insert` |
| an insert is retired as saved, by this rule or by `retire.refused-insert` | The ops refused locally for the insert become queued again. | `retire.requeue` |
| | For each cell the user wrote on the draft whose value differs from the fetched row, unless a later set of the user's covers it: make a set of the draft's value, queued at the back. | `retire.resend-edit` |

**Why a fetch sent before can retire an unknown insert
(`land.retires-insert`).** By *Keys are unique* no other client has that
key, so any fetch that lands at the path after the insert went unknown
and shows the key shows this draft's row.

**Why the user's cells are sent again (`retire.resend-edit`).** The row
may come from an attempt made before the user edited the draft, and an
edit to a draft that was never sent or was refused is in the insert's
values, not in a set. A server that stored the value differently gets it
again, and the next fetch shows what it keeps.

Everything else a landing changes is computed, and needs no step. An
answered op the fetch includes is no longer on top in `view`, a dirty
level may be clean, and an unknown op's mark is read from the new last
fetch, as below.

#### Resolving an unknown op

An unknown op is two-phase commit's in-doubt case, resolved by reading. A
request the grid stopped waiting for may still reach the server at any
later time. It is an *indeterminate* operation, which linearizability
checkers (Jepsen's Knossos, Porcupine) model as taking effect at any point
after it was sent, with no upper bound. So a fetch can show whether the
request has taken effect *yet*, but never that it won't.

The resolving fetch is the level's immediate refresh
([Derived values](#derived-values-and-the-refresh)). Any fetch of the path
sent after the op's `settledAt` resolves it when it lands. A failed one is
retried like any refresh. With no live level, the op waits for the first
fetch of a level built there.

From then on every fetch includes the op, so `view` shows the server's
value, and the op's mark is **computed from the last fetch**, like every
other mark. Only a row that the fetch shows counts as evidence, because a
missing row may be deleted, filtered out or on another page.

| Op | The last fetch has | Mark |
|---|---|---|
| `Set k c v` | row `k` with `c = v` | None. The op is confirmed (`land.confirms-set`). |
| `Set k c v` | row `k`, another value | "Couldn't confirm", over the server's value, keeping `v`, with retry and keep. |
| `Set k c v` | no row `k` | None. The op stays unknown and is never looked for. |
| `Remove k` | row `k` | "Couldn't confirm the delete" on the row, with retry and keep. |
| `Remove k` | no row `k` | None. The op stays unknown, and the user sees what they asked for. |

A confirmation is a transition, made once, when a fetch that includes the
op lands at its path and shows the row with the user's value. It is kept,
so a later fetch showing another client's value doesn't undo it. A request
that lands after the resolving fetch is detected by the next fetch of any
kind, which shows `v`, and the op is then confirmed. The late landing
starts no refresh of its own, since the op is no longer dirty. Neither
verdict is proof of provenance.

A host that can check for itself, with a client-id column or a lookup
endpoint, passes `resolveUnknown`. The grid calls it instead of fetching,
and each op comes back applied (it becomes answered), not applied (it
becomes refused), or still unknown.

| The host says | Case | Steps | Rule |
|---|---|---|---|
| (the level is due at once) | every op that makes it due is unknown and not yet asked about | Ask the host about them. | `resolve.ask` |
| applied | | The op becomes answered, at the clock when the grid learns of it, so only a fetch sent from then on includes it. | `resolve.applied` |
| not applied | a set or a remove | The op becomes refused. | `resolve.not-applied` |
| | an insert with an earlier attempt in doubt | It stays unknown, showing the refusal, as `insert.refused-again` does. | `resolve.not-applied` |
| | an insert whose draft the user removed | The draft is discarded. | `insert.refused-nothing-to-remove` |
| | any other insert | It becomes refused, and the queued ops on the draft or below it are refused locally. | `resolve.not-applied` |
| still unknown | | A fetch resolves the op instead: the level fetches at once. | `resolve.unknown` |

### Queries, levels and refreshes

| Input | Steps | Rule |
|---|---|---|
| A level's query changes: its sort, filter or page | Query: the level starts a new epoch. Fetch. | `query` |
| A level is expanded | Open: the level is built, with a new epoch and no last fetch. Fetch. | `expand` |
| A level is collapsed | Close: the level holds no fetch, and one that is out is dropped. | `collapse` |
| A level fetches its current request: a load is retried, or the host asks | Fetch. | `refetch` |
| The level's latest fetch fails | The fetch is over. The level keeps its rows and shows the error: `InitialError` before its first landing, `RefreshError` after. | `fetch.failed` |
| An editor opens or closes at a level | The level records it. An open editor holds the level's refresh. | `editor` |

A fetch always carries the level's current request and epoch, and sending
it takes the place of the fetch before (*Latest request wins*). When a
dirty level is due is a timing policy
([Derived values and the refresh](#derived-values-and-the-refresh)).

### Closing the grid

The host closes the grid by disposing its data source: it unmounts the
grid, or the page that holds it goes away.

| Input | Steps | Rule |
|---|---|---|
| The host disposes the data source | Dispose. Drop every op, unsent. Close every level. | `close` |

**Closing drops what isn't sent yet.** Every op leaves the log. An op that
was queued, held, refused or a draft is never sent. From then on the grid
sends no commit and no fetch, and it shows nothing. Disposing waits for
nothing. So it can't be blocked by an op that only the user could settle,
such as one held behind a draft marked "may have been saved".

**A request that is already out isn't recalled.** The commit in flight, and
any request the grid stopped waiting for earlier, may still reach the
server. The grid ignores their answers.

**Closing tells the host nothing.** No `saved` and no `failed` fires at
closing or after it. A promise the grid gave the host for a write, if it
hasn't settled, rejects with the reason that the grid was closed. That
includes the write whose request is out, whose answer the grid no longer
reads.

**The host can ask whether the grid holds unsaved work.** `hasUnsavedWork`
answers yes or no. A yes means that closing now would drop something the
user is waiting for or can still act on. It is computed from the log and
the last fetches, as the marks are. It is yes while any of these holds:

- an op is queued or in flight;
- a row the user can get to is a draft that isn't saved: never saved,
  rejected, or marked "may have been saved". A blank entry row isn't a
  draft in the log, so it never counts;
- a cell or row the user can get to is pending, or shows a mark that asks
  the user to act: rejected, "couldn't confirm" or "couldn't confirm the
  delete";
- an op that isn't answered is at a level that isn't live and that the
  user can expand. No fetch can check an op there.

The user can get to a row when it is shown at a live level, and to a level
that isn't live when its master row can be got to. An op whose row the user
can't get to doesn't count, unless it is queued or in flight. Examples are
a refused set on a row another client removed, an unknown set whose row the
fetch doesn't show, and a draft below a row that is gone. No row carries
its mark, and the user can do nothing about it. So once nothing is queued
or in flight, a yes always has something on screen, or one expand away, to
show for it. An answered op never counts. It is saved, though its level may
still show updating.

**A host that can't lose edits asks before it closes.** Before it unmounts
the grid or lets the page go, it asks. On a yes it warns the user, or waits
for the next `saved` or `failed` and asks again. The grid doesn't do this
itself, because only the host knows that the grid is about to go and what
to tell the user.

**Why drop, and not send what is queued.** Today's grid goes on sending its
queue after it is closed. Under this design that has three costs. Commits
go out one at a time, so closing would last one round trip per queued
commit. A refusal that arrives after closing has no screen to show on and
no event to fire. And an op held behind a draft in doubt could never go
out, so closing would have to drop some ops anyway. Dropping is one rule
with no cases. Its cost is that an edit made within a round trip of closing
is lost unless the host asks first. Closing is the host's act and not a
guess of the grid's, so *Keep intent* allows it.

## What follows from the state

After the input's own steps, the grid applies the rules below until none
of them applies. They hold whatever the input was, and each reads only the
state. In the reference model the order in which they are tried makes no
difference: tried in the opposite order, they leave the same log, levels
and clock after every input.

| Case | Steps | Rule |
|---|---|---|
| The last fetch at a refused insert's path shows its key, whether it landed before the refusal or after it | The insert becomes answered with the fetched row, at the clock when the grid learns of it. `retire.requeue` and `retire.resend-edit` follow ([A fetch lands](#a-fetch-lands)). | `retire.refused-insert` |
| An answered op `covers` an op made before it | Drop the earlier op. | `supersede` |
| The log holds a refused set or remove, or an unknown set, and a later op that `replaces` it | Drop the earlier op. | `replace` |
| An answered op is no longer `needed` | Drop it. | `release` |
| A live detail level's master row isn't shown | Close the level. The grid remembers the level if its own remove took the row from view. | `level.closes` |
| A level remembered that way is closed, and its master row is shown again | Open the level, with a new epoch. Fetch. | `level.reopens` |

**Supersession (`supersede`)** is the Thomas write rule (1979) applied to
what the grid shows. Once an op `y` is answered, by the server or by a
fetch that confirms it, every op made before `y` that `y` `covers` leaves
the log, because `y` is the user's intent for every item those ops wrote.
Only an answered `y` supersedes, because a refused one changed nothing. A
superseded unknown op leaves with no mark. A remove strictly above an
unknown draft passes the ops held under that draft. If the remove is
answered, they and the unknown insert leave unsent and unmarked. If it is
refused, they stay held.

**Replacement (`replace`).** For a refused set, the later op is a new
value for the cell, or a remove of its row or of a row above. For a
refused remove it is any later op on the row or on a row below it, or a
remove of a row above. For an unknown set it is a later set to the same
cell. The later op may have been made before the earlier one's outcome
arrived ([One verdict per cell](#one-verdict-per-cell)).

**Levels (`level.closes`, `level.reopens`).** A row that a remove didn't
delete comes back as it was, with the levels that were open under it
([The runtime](#the-runtime)).

### How an op leaves the log

The table gathers, for each kind of op, the rules that take it out of the
log. Most do it with a *drop* step. A save does it with a *requeue*, which
puts a new op in the old one's place. An op that a fetch confirms or
retires as saved first becomes answered, and leaves when it is no longer
`needed`. An op refused locally that is queued again stays in the log.

| The op | Leaves when | Rule |
|---|---|---|
| Answered, by the server or by a confirming fetch | It is no longer `needed`. | `release` |
| A queued set | A newer set to its cell is made (coalescing). | `edit.coalesce` |
| A refused set or remove | The log holds a later op that `replaces` it. | `replace` |
| A refused set on a draft that is unsent or refused | The user edits that cell. | `edit.draft-clears-refused` |
| An unknown set | A fetch confirms it, and it leaves as an answered op. | `land.confirms-set`, then `release` |
| | The log holds a later set to its cell. | `replace` |
| | The user picks *keep server value*. | `keep` |
| An unknown remove | The user retries, and a new remove takes its place. | `retry.remove` |
| | The user picks *keep server value*. | `keep` |
| An unknown insert | A fetch shows its key, and it leaves as an answered op. | `land.retires-insert`, then `release` |
| | The user saves again, and a new insert takes its place. | `save.insert` |
| A draft, or a refused insert | The user saves it, and a queued insert takes its place. | `save.insert` |
| A refused insert | A fetch shows its key, and it leaves as an answered op. | `retire.refused-insert`, then `release` |
| A draft the grid made, never saved | The user empties it. | `discard` |
| Any op | An answered op made after it `covers` it (supersession). | `supersede` |
| An op refused locally | Its draft is saved again, and the op is queued again behind the new insert. | `save.dependent` |
| | A fetch retires its insert as saved, and the op is queued again. | `retire.requeue` |
| A draft's insert, and any op on the draft or below it | The draft is discarded. | `discard`, `remove.discards-draft`, `insert.refused-nothing-to-remove` |
| Every op | The data source is disposed. An op not yet sent is dropped unsent ([Closing the grid](#closing-the-grid)). | `close` |

### One verdict per cell

A cell is one register of the user's intent, so the latest set to a cell in
the log determines the cell's mark:

| The latest set is | The cell's mark |
|---|---|
| queued or in flight | Pending. |
| unknown, not in the last fetch | Pending. |
| unknown, in the last fetch | "Couldn't confirm" if the fetch shows the row with another value. Otherwise none. |
| refused | Rejected, keeping the value. |
| answered | None. |

A row's mark is determined the same way by the latest remove of that row:
rejected if it is refused, "couldn't confirm the delete" if it is unknown
and the last fetch includes it and shows the row.

Earlier ops on the cell don't stay in the log, because they leave under
`replaces`:

- An unknown set leaves the log, unmarked, once the log holds a later set
  to the same cell. At most one unknown set per cell is ever judged. For
  example, when A is set to 1 and then to 2 and both fail, the cell is
  judged on 2 alone.
- A refused set or remove leaves once the log holds a later op whose
  writes overlap its writes.

In both cases, the later op may have been made before the earlier one's
outcome arrived. For example, suppose the user sets A to 1, and then to 2
while 1 is out, and the server refuses 1. Then 2 replaces 1. If 2 is later
dropped with *keep server value*, the cell doesn't fall back to
"rejected 1".

Unknown and refused ops are kept per data source, not per level. So a
rejected mark survives its level being closed and built again, and an
unknown op whose level isn't live is still in the log.

## Ordering writes

| Case | Steps | Rule |
|---|---|---|
| The plan so far leaves no commit in flight, and an op is eligible | Send the next commit: the first eligible op, and the later eligible ops at its path that the row rule lets join it. | `commit.next` |

The rule applies after every input, whatever it was: an answer, a save, or
a fetch that retires an unknown draft and so frees the ops held behind it.

The log is a FIFO queue per data source, in made order. Every row in it is
named by `(path, key)`, so a test by key alone, which would merge the
writes of two rows under different master rows, never occurs.

```
op made ──► QUEUE (one per data source, made order, keyed by (path, key))
                │
                ▼
  walk from the front:
    on an unknown draft, or below it        ──► held: skip it, keep walking
    first eligible op ──► fixes this commit's path
      later eligible ops at that path ──► join, under the row rule
      first eligible op at another path ──► the commit ends here
                │
                ▼
  one commit in flight ──► that path's endpoint ──► server
```

**How a commit is formed.** The grid takes the first eligible op, which
fixes the commit's path, then the later eligible ops at that path, and
stops at the first eligible op at another path. An op is eligible when it
is queued and not `held`. Within the commit the **row rule** applies. An
op waits for a later commit when an op it is `after` is in this commit, or
waits itself. The rule tests only the op's row and the rows above and
below it:

| The op | Waits if |
|---|---|
| a set | its row, or a row above it, has an insert or a remove in the commit |
| an insert | its row has any op in the commit, or a row above it has an insert or a remove in the commit |
| a remove | its row, or a row below it, has any op in the commit, or a row above it has an insert or a remove in the commit |
| any op | the same tests hold against an op that waits. Once one of a row's ops waits, all its later ops wait. |

Where the rows at a path are siblings, none is above another, and only the
tests on the op's own row can hold. In a tree level a row and the rows
above it in the tree share one path, so the tests on the rows above and
below apply too. **An op records the rows above its row when it is made**,
so the rule needs nothing but the two ops.

The ops of one commit may run in parallel, which is why two ops related by
`after` never share one. Stopping at another path keeps made order exactly,
so nothing across paths is checked. A paste is one call at one path, so it
stays one commit. Two inserts at one level can share a commit and reach
the server in either order.

**Why this meets `after`.** A commit goes to one path's endpoint. Take two
ops at one path, `a` made before `b`. From `reads` and `writes`, `b` is
`after` `a` in three cases:

- they act on one row, and one of them is an insert or a remove;
- `a` acts on a row above `b`'s row, and `a` is an insert or a remove;
- `a` acts on a row below `b`'s row, and `b` is a remove.

These are the tests of the row rule. Two more cases exist and don't arise.
Two queued sets to one cell are one, and coalescing leaves only the newer.
The other is an insert `b` after a set or an insert on a row below its
row, and in a tree level a child is added only under a saved row. Where
the rows at a path are siblings, the first case is the only one. One
commit is in flight and ops leave in made order, so across commits `after`
holds without being checked.

**Holding.** An op is `held` while it acts on a draft whose insert is
unknown, or on a row below that draft: it `needs*` that insert. Nothing
else is ever held, and every other op passes a held one. An op on a row
whose unknown *set* or *remove* went out is not held. That earlier op has
gone out, so order is met, and waiting longer would be a timeout presented
as a fact.

**Why passing a held op is safe.** A held op `h` acts on an unknown draft
`n` or below it. A later op `b` conflicts with `h` (`b after h`) only in
two ways. Either `b` acts on `n` or below it, and then `b` is held too. Or
`b` writes something `h` reads, which makes `b` a remove of a row strictly
above `n`. A remove of `n` itself acts on `n`, so it is held with `h`. A
remove strictly above `n` covers `h`, and `supersede` states what happens
to `h`. Every other op is unrelated to `h`. So an unknown set or remove
holds nothing, a remove of a master row never waits on an unknown op in a
detail level, and no conflict check beyond the ancestry test is needed.

The pass is judged when the commit is sent. In a tree level the draft and
a row above it share a path, so a fetch can confirm the draft while a
remove of the row above is still out. The op that was held is then free.
It waits for the remove's answer like any op, and an answered remove
supersedes it.

**Why one commit in flight per data source.** It keeps made order across
paths with no check. For example, a remove of a master row can't pass an
insert under it. It is stop-and-wait over a channel that doesn't keep
order, since separate HTTP requests can reach the server in any order.
Sending several commits at once would need sequence numbers from the
server, the version that
[the extension](#extension-a-version-from-the-adapter) describes. It also
keeps restated footers and parent values in the server's order, whereas
with two commits out, an older restatement could land last, though only
until the refresh corrects it. The cost is that a slow commit at one level
delays writes at others.

## What the host is told

A host app wants to know two things about a write: that it was saved, and
that it needs the user. The grid tells it with two events, as the last
steps of a plan. The outcomes a write passes through on the way (queued,
in flight, unknown, confirmed, held) stay inside the grid, and the host is
never asked to handle them.

| Event | Fires when | Carries | Rule |
|---|---|---|---|
| `saved` | An op becomes answered: by the server's answer, by a confirming fetch, or, for an insert, by a fetch that shows its key. | The op's level and the op. For a set, the value the answer carries, or the submitted value when it carries none. For an insert, the saved row with its key. | `host.saved` |
| `failed` | The op gets a mark that asks the user to act: rejected, "couldn't confirm", "couldn't confirm the delete" or "may have been saved". | The op's level, the op, and a reason: the refusal's reason, or that the grid couldn't confirm the write. | `host.failed` |

**An event fires once the grid has stopped working on the op by itself.**
A refused op fires `failed` when the refusal arrives. An unknown op fires
nothing when it goes unknown. The resolving fetch lands first. Then a set
is confirmed, which fires `saved`, or a set or remove is marked, which
fires `failed`, or the fetch doesn't show the row, and nothing fires. An
unknown insert fires `failed` when a fetch that includes it lands without
its key, though the draft shows "may have been saved" from the moment the
insert goes unknown. A second save of that draft that the server refuses
fires `failed` with the refusal's reason.

**`failed` fires when the mark appears.** It fires on the input after
which the op carries a mark that asks the user to act, when it carried
none before that input. While the mark stands, nothing more fires,
whatever lands. A mark that goes and comes back fires again. A rejected
mark is computed from the log alone, so it stands until its op leaves, and
it fires once. "Couldn't confirm" is also computed from the last fetch. It
goes when a fetch doesn't show the row, because the user paged or filtered
it away, and when the level closes. It comes back when a later fetch shows
the row with another value. "May have been saved" asks the user once a
fetch that includes the insert has landed, so it goes when the level
closes and comes back with the first fetch of the level built again. Each
time a mark comes back, the host is told again.

**A `saved` can follow a `failed` for the same op.** A later fetch can
show the value of a set marked "couldn't confirm", the key of a draft
marked "may have been saved", or the key of a draft the server refused,
which is what a host that throws after the server saved reports. The op is
then answered, and `saved` fires.

**What fires nothing.**
- An unknown set or remove whose row the fetch doesn't show. It gets no
  mark, and it stays unknown.
- An op refused locally. The `failed` of the insert it needs has fired.
- An op that leaves the log without being answered: one a later op
  replaces or covers, and one the user drops with *keep server value* or by
  discarding its draft.
- The user's own actions. A retry queues a new op, which fires its own
  event.
- A fetch that lands while a mark stands.
- An op that gets a mark and leaves the log on the same input. A set the
  server refuses while the log already holds a later set to its cell is
  replaced at once.

`saved` is computed from a change the log makes, an op becoming answered.
`failed` is computed from the marks before an input and after it. Neither
adds state: the grid keeps no record of what it told the host. And neither
can disagree with the marks on screen.

### The promises of a save and a remove

The host's `saveDraft` and `remove` return a promise of the write they
queue. The promise is the plan's too: its steps, read off the plan once
the host's events are planned, say when each promise is made, follows its
op into another, and settles. The state keeps the ops the host holds a
promise for; the driver keeps the promises themselves.

| Step | When | Rule |
|---|---|---|
| made | `saveDraft` queues the draft's insert, or finds it already on its way; `remove` queues its removes. | `promise.made` |
| follows | Its op is requeued by a save again, or leaves for a newer op doing the same thing: a set to its cell, or a remove of its row or a row above it. | `promise.follows` |
| settles as saved | The host is told `saved` of its op. | `promise.saved` |
| settles as failed | The host is told `failed` of its op. | `promise.failed` |
| settles as dropped | Its op leaves the log unanswered and no op doing the same thing takes its place, with the reason it left. | `promise.dropped` |
| settles as closed | The data source is disposed. | `promise.closed` |

**A saved event wins over the op leaving.** A fetch that retires an
unknown insert makes it answered, tells the host `saved`, and releases the
insert in one plan. The promise settles as saved. Before this rule the
driver settled it on the release and told the host's `saveDraft` that the
draft was discarded.

**A promise follows only the same work.** A remove the server refuses
while the remove of a row above it waits, in a delete of several rows, is
replaced by that remove on the same input, and the host isn't told
`failed` of it. Its promise follows the remove above, which deletes its row
too, and settles with that remove. A promise never moves to an op that does
other work, such as an edit.

## Derived values and the refresh

The grid can't tell which derived values a write changed, because it can't
evaluate the query, and it can't total rows it never loaded. So it doesn't
try, and instead **a `dirty` level refetches its current request once its
writes go quiet.** The refetch brings every derived value at once, declared
or not.

`includedIn` already determines correctness for any fetch sent at any time,
so this section describes only a timing policy. In the terms of safety and
liveness (Alpern and Schneider, 1985), the policy determines when fresh
data arrives, and never what may be shown. A refresh that fires early, late
or never shows nothing wrong. It only shows it later.

### Which levels a write dirties

A write dirties its own level and every live level above it, and `reaches`
includes them. The grid can compute those paths without information about
which of their columns depend on the rows below, and refreshing them covers
every dependency. `needed` keeps the op until the fetches at those levels
include it too. A wrong `refetchOnChildWrite: false` costs freshness, never
correctness. A level that isn't live isn't dirtied, because the level built
there later fetches after the write.

### When a dirty level fetches

A live, dirty level is **due** when either:

1. **Quiet:** no op that reaches it is queued or in flight, and
   `refreshDelay` (default 5 s) has passed since the last one settled. A
   new settle at the level restarts the wait.
2. **Max wait:** `refreshMaxWait` (default 30 s) has passed since it
   became dirty, even with writes in flight. The fetch won't include
   those. The clock keeps them on top, and they dirty the level again when
   they settle.

and no editor is open at the level, and no fetch of the level sent after
its last settle is already in flight. That fetch will clear `dirty` when
it lands, and sending another would only abort it. An open editor holds
the refresh whatever the wait, because rows moving under the cursor while
the user types is worse than a stale total. Closing the editor is a write
or a cancel, and the wait goes on from there.

An **unknown** op makes its own level due at once, with no delay. That
fetch is the resolving fetch, and the user shouldn't wait to learn whether
a save went through. The other two conditions still apply, so an open
editor holds it too, and several unknown ops at one level cost one fetch.
The levels above an unknown op wait as for any write.

The refresh comes due as an input: the timers are the driver's, and the
plan judges what a due level does.

| A refresh comes due | Case | Steps | Rule |
|---|---|---|---|
| quiet | the level is live and dirty, no op that reaches it is queued or in flight, no editor is open there, and no fetch of it sent after its last settle is out | Fetch. | `refresh.quiet` |
| maximum wait | the level is live and dirty, no editor is open there, and no fetch of it sent after its last settle is out | Fetch. | `refresh.max-wait` |
| at once | an unknown op at the level, or an insert answered under another epoch than the last fetch's, isn't in its last fetch; no editor is open there, and no fetch sent after its last settle is out | Fetch. With `resolveUnknown`, ask the host about the unknown ops instead (`resolve.ask`). | `refresh.at-once` |
| any | otherwise | Nothing. | |

A due level sends one fetch, with its **current** request and epoch, never
a remembered one. *Latest request wins* applies as for any fetch: a page,
sort or filter change sent after the refresh aborts it, and clears `dirty`
itself. A failed refresh leaves the level dirty, in the `RefreshError`
phase, and is retried with backoff, because the ops on screen wait for it.
A failed first load is different. The level shows the error with Retry and
isn't retried on its own, because it has nothing on screen and the user
decides when to try again. Retry, in either phase, is an ordinary fetch
with the current request. The grid doesn't wait for a level to be visible.
A level scrolled out of view still refreshes, because it is one page.

The policy adds no kernel state. The timers are kept with the effects and
are derived from the log, the last fetches and the clock: the earliest
`settledAt` still dirtying a level, and the latest one.

### What the user sees before the refresh lands

- **On a dirty level,** the footer and the group headers show an *updating*
  state over their last values, which is the stale-while-revalidate pattern
  (RFC 5861). The edited row stays where it was, under its old group label,
  until the refresh lands. Then it may move, and the cursor follows it by
  key.
- **At a level above,** the master row above the write shows *updating* on
  its cells. The grid can identify that row, so the mark is precise even
  though the fetch is the whole page.
- **A write in flight** is deliberately not marked, because its cell's
  pending state already shows it, and marking at send time would flash on
  every edit.

Each mark is computed. A level is updating while `dirty`, and a master row
while some op not included at its level sits below it. None is stored, and
none needs a clearing rule.

### Restated values, as a shortcut

An answer may restate what it changed: the row's `values`, `footerRows`,
`parentValues`. `view` applies them like any answered value and shows them
at once, so a host that restates gets correct totals with no wait. They
don't cancel the refresh, because only a fetch that includes the op clears
`dirty`. The refresh confirms them. They are an optimisation, never needed
for correctness.

**A restatement doesn't hide the user's own writes.** A set's `values`
restate the row as the server held it when it applied the set, which may
be before another op of the user's on that row was applied: two sets to
one row share a commit and may run in either order. So a value an answer
restates for a cell that another op on top wrote, a set to that cell or
the row's insert for a column the draft wrote, isn't shown, and that op's
value is. The row's other restated cells, such as a column computed from
the one the user set, show at once.

**Parent values land on the master row while the op reaches its level.**
The master row's level applies the parent values of the answered ops below
it that its last fetch doesn't include, and `needed` keeps such an op until
that level's fetch includes it too. At a level that opted out of
refreshing on a write below it (`refetchOnChildWrite: false`) the op doesn't
reach the master row's level, so its parent values aren't shown there, and
the master row waits for that level's next fetch.

## When the grid fetches

The grid shows this user's writes exactly and everything else as of each
level's last fetch. A person edits one cell and then another, so writes
don't batch, and a fetch per edit is the cost this design avoids. A level
fetches when something asks for its rows: a load, a page change, a sort or
filter, an expand, a refresh. The grid fetches on its own only:

1. once a dirty level's writes go quiet, or its maximum wait passes: one
   fetch per burst of writes for the edited level, and one for each live
   level above it unless opted out;
2. at once, to resolve an unknown op; and
3. when an insert is answered under another epoch than the last fetch's.

Each of these fetches the page the user already loaded, not the dataset. A
user who pages, sorts or filters before the wait ends sends that fetch
instead, and the refresh is cancelled.

These wait for the refresh: a value stored differently and not in the
answer, derived values not restated, which show as updating, an edited
row's position, match and group under a sort, filter or grouping, and
whether a context row still has a match below it. The edited row stays put
until then, and so does a context row whose shown descendants the user
removed. Other clients' changes wait for the next fetch of
any kind.

No read waits for a write, and no write waits for a read. There is one log
per data source and it outlives the levels, so writes in flight when a
level is closed show in the level built again at that path.

## The source contract

A *level source* publishes a level's snapshots to the runtime. It holds no
state of its own. Its snapshot is `view` of the data source's state at its
path, with the load phase beside it.

**Every data source is the kernel over an adapter.** The grid ships two
adapters, one over a host's REST endpoints and one over rows the host
holds in memory. Both run on the same kernel, so the log, the marks, the
drafts and what the host is told are the same for both. A host that needs
another kind of source writes an adapter, and doesn't write a level
source.

**What an adapter gives.** For a level path, with the keys of the rows
above it: a fetch, a commit endpoint when the level can be written, the
level's query state and its setters, `canAppendRow` and
`refetchOnChildWrite`. For the data source: `refreshDelay` and
`refreshMaxWait`, `resolveUnknown` when the host can check an unknown op
itself, and a way to say that the rows at a path changed outside the
grid. Saying so leads to a fetch of that path, like any other, and to
nothing else.

**Epoch rules.** The epoch is the grid's, and an adapter never states one.
A new subscription starts a new epoch: a query setter returning
`"changed"`, a page change, or a host-defined change. A request carries
the epoch it was sent for. A snapshot carries the epoch of the rows it
shows, through write answers, pending edits and refreshing or failed
phases. `refetch` takes an option to start a new epoch, for a host that
changes a host-backed query outside the setters.

**The load phase is stored beside the snapshot and doesn't wrap it.**

```haskell
data LevelSourceState = LevelSourceState
  { snapshot :: LevelSnapshot, phase :: LoadPhase, nodesChange :: Maybe CellsChange }
data LoadPhase = InitialLoading | Ready | Refreshing | InitialError Error | RefreshError Error
```

A row change is a record update of `snapshot`, so it keeps the phase by
construction. Only starting a load, a landing and a failed load change the
phase. `nodesChange` tells the runtime which cells changed, so it can
update them without rebuilding the level. It is valid in any phase within
one epoch, so cell writes keep that fast path during a refresh. The log
adds no phase.

**A request is paired with its own rows.** The last fetch holds the request
that produced its rows. Whatever describes the rows shown reads the request
from the last fetch, not the level's current one: whether a row can be
appended to them (`canAppendRow`), a header's `aria-sort`, the group labels
and the empty message. Until the new rows land, they describe the rows on
screen. Only the header's own control may show the requested sort, as
loading.

**An adapter may answer at once.** A fetch or a commit returns its answer,
or a promise of it. An answer given at once is handled in the same task,
once the queue is empty: after the input being handled and the refreshes
it made due, as an answer given later would be, and by the same rules. The
request is sent and then answered, and the clock moves for each. So an
adapter that answers at once and one that answers later lead to the same
plans. The in-memory adapter
answers at once, and its `refreshDelay` is 0. So a write there is queued,
sent, answered, fetched again and released within one task, and the level
publishes once, with the new rows. A query change there moves the epoch in
the same publish as the new rows. An open editor holds the refresh there
as anywhere, so the in-memory adapter restates the footer rows in its
answer. A fetch's answer may say which cells differ from the adapter's
previous answer for that path, and the level source then publishes
`nodesChange` across the landing.

**An adapter's rows show a new row only once its insert is answered.**
Until then the row on screen is the draft, which `view` puts on top of the
fetched rows, as it does a pending value.

## The runtime

The runtime turns snapshots into what is on screen: scroll position,
expansion, the cursor and the open editor.

**Scroll position uses the epoch.** On a new epoch the runtime keeps the
scroll offset. Within the same epoch it anchors the view to a row, unless
the rows that remain changed their relative order. The runtime's record per
level is `{ rows, epoch }`. The rule reads the epoch of the level whose
query changed. Opening or closing a detail level starts or ends that
level's subscription, but for its parent level it only changes what is
displayed, within the parent's epoch. So the view stays anchored to the
first visible row, and the rows above a level that opens don't move.

**The filter reveal is a set difference.** Under a filter, a tree level's
snapshot lists the rows present only because a descendant matched
(`treeContextRowKeys`). The runtime expands those that weren't context
rows in the previous snapshot. So a row is revealed when it first becomes
a context row, and a sort under an active filter doesn't expand again what
the user collapsed. The list is the last fetch's, because only the host's
query can say which rows match. A context row whose shown descendants the
user removed stays one, with no rows under it, until the refresh.

**A row that a remove didn't delete comes back as it was.** When the server
refuses the remove, or a fetch shows the row of an unknown remove, the row
returns with the expansion it had. The rows below it in a tree show as
they were, and each detail level that was open under it opens again, with
a new subscription and a fresh fetch, as an expand does. The runtime keeps
a row's expansion while the grid's own remove of the row, or of a row
above it, holds the row out of view. As with `editFate`, only the grid's
own remove counts, because only then does the grid know why the row left.
A row that leaves for any other reason, a fetch that doesn't show it or a
query that hides it, loses its expansion.

**An edit whose row leaves the view is committed, unless the grid removed
the row itself,** by its own remove of the row or of a row above it, or
by discarding the draft. The edit is committed because leaving the view is
not evidence. What a server does with a write to a row it no longer has is
its answer.

```haskell
editFate :: RowsChange -> Set RowId -> RowId -> EditFate
editFate c removedByGrid r
  | displayed (after c) r                         = Keep
  | any (`member` removedByGrid) (selfAndAbove r) = Cancel
  | otherwise                                     = Commit
-- removedByGrid: the rows of the grid's own removes, and the drafts it
--   discarded
```

**The edit is judged when the rows change, on every route.** A sort, a
filter or a page change sends its fetch and leaves an open editor open
over the old rows. When the new rows arrive, `editFate` decides. If the
row is still shown, the editor stays open on it. Otherwise the edit is
committed then. The query's fetch has landed without the set, so `view`
keeps the set on top, and it shows nothing because its row isn't in the
new rows, which is what the new query asked for. The runtime keeps the
row's last shown values to build the set's row context.

**An edit that commits the value it opened with writes nothing.** Pressing
Enter on an editor the user didn't change makes no set, so a host's write
to that cell while the editor was open stays.

**The runtime shows the marks:** the updating state on a dirty level's
footer and group headers and on the master row above a write, the rejected
and couldn't-confirm marks, and "may have been saved" with save and
discard.

**The cursor passes** diff the old and new rows by key. Within an epoch
that diff is exact. The design needs only that the cursor follows its row
by key. Where it lands when its row leaves the view, by a filter or a page
turn, is a rule of the runtime's, outside this design.

### Run to completion

The runtime's steps keep five rules.

- **One FIFO queue for every input:** user intents, source publishes and
  finished effects, handled one at a time, like an actor's mailbox.
  Publishes must be in it, because a data source publishes inside a write
  call: the pending state always, and the answer and the new rows too when
  its adapter answers at once.
- **A step returns effects and never writes to what it reacts to.** Effects
  run after the step, and an input they raise joins the back of the queue.
  For example, closing an editor returns `CommitEdit`, and a group rule
  returns `OpenGroups`.
- **A cursor move is two messages:**

  ```haskell
  handle (Move i) s        = (s, [CommitEdit e | e <- editsLeftBy i s] ++ [Enqueue (ResolveMove i)])
  handle (ResolveMove i) s = (writeCursor (resolve i s) s, [])
  ```

  so the target resolves against the state after the save. "A move off an
  open edit saves it, on every route" becomes the first message of every
  move.
- **Every write path publishes its pending state synchronously,** which
  `ResolveMove` depends on.
- **The clock is stamped in queue order,** when the step that sends or the
  message that answers is handled.

## Verification

The design is also written as code, in `examples/property-fixture/model/`.

- `sync-model.ts` is the reference model, over a plain record of state,
  with nothing incremental. What the grid does with an input is a *plan*:
  an ordered list of steps, each naming the rule that produced it. `plan`
  holds every rule of ordering, outcomes and new rows. `apply` carries one
  step out and decides nothing. Marks are computed by two functions,
  `cellMark` and `rowMark`. The model never imports the grid.
- `sync-invariants.ts` states the promises as checks over the model's
  state. The promises that can be read off one step are checked in the
  model's `checkStep`, against the state the step changes: write order,
  `includedIn`'s soundness, that an op leaves the log only for a reason
  the design names, and that an outcome changes only along the arrows of
  the kernel's diagram.
- `scripts/sync-model-check.mts` drives the model with fast-check and
  checks every step and every state. It also reports any rule that no run
  reached.
- `scripts/sync-plan-check.mts` holds the plans of short stories as text,
  one plan under each event, and fails when a plan changes. The stories
  together use every rule. It also reads this paper, and fails when a rule
  named here isn't one of the model's, or a rule of the model's isn't
  named here.

Run it from `examples/property-fixture`:

```bash
node --experimental-strip-types scripts/sync-model-check.mts
```

**What the model covers.** The model has one column per row, or two in one
scope, a root level, and the detail level under each root row. A level can be a tree. The
grid's requests and the server's deliveries, answers and fetches are
separate events, and the checker tries them in any order: answers lost,
requests arriving late or never, valid ops refused, queries changed,
levels collapsed and expanded, levels opened again when a remove of their
master row fails, another client's writes, failed fetches, refreshes
coming due at any moment, an editor holding them, and a host's
`resolveUnknown`. Fifteen scopes bound the search: sets on one cell,
removes under a query that can hide the row, drafts, a master row with its
detail level, a draft the server refuses for its value, a tree level three
rows deep with a draft child, run against two servers, a grid the host
closes at any moment, refreshes and failed fetches at a master row and its
detail level, a root level that opted out of refreshing on a write below
it, a host that resolves unknown ops itself, a server that assigns keys,
two columns per row, a server that restates a footer and a master row's
derived value, and a host that holds promises for its saves and removes.

Under *Demand nothing of the server* a server may answer anything. The
model's server is one particular server. It is linearizable, and it refuses
a set or a remove of a row it no longer has, an insert whose key it holds
or whose master row or tree parent is gone, and, in one scope, one value,
as a validation rule would. When a row is removed, one tree scope's server
removes the rows below it, and the other's refuses the remove while the
row has any. In the drafts scope the host's function can throw after the
server saved an insert, which the grid takes as a refusal. A promise is
checked only against what the scopes can do.

**Ghost state.** The checks read state the grid doesn't have: what the user
last asked for on each cell and row, the server version at which the server
first held each ask, the version that applied each write, the version that
served each fetch, and the answered ops that have left the log. So a check
that would otherwise rely on `includedIn` can still detect a bug in it.

| Check | Promise |
|---|---|
| `lost-set`, `lost-remove`, `lost-draft`, `lost-remove-of-draft` | No silent loss: what the user last asked for on a cell or row is shown, or carried by a mark, until the last fetch observed it, or the user replaced or dropped it. A draft's own cells count as asks. |
| `stale-mark` | One verdict per cell. |
| `refused-but-applied` | Answered means accepted: an op the model's server refused was never applied. |
| `ordered-writes`, `needs`, `branch-order` | Ordered writes. |
| `editor-hold`, `refresh-without-cause` | Derived values catch up, read off one step: a refresh goes out only when its level is dirty or due at once, and never while an editor is open there. |
| `unjustified-drop` | No silent loss, read off one step: an op leaves the log only for a reason the design names, and the reason holds in the state it leaves. |
| `illegal-outcome` | Answered means accepted, read off one step: an outcome changes only along the arrows of the kernel's diagram, and an op is refused locally only when an insert it needs is refused. |
| `idle-channel`, `head-of-line` | Pending ends: no commit is in flight only when no op is eligible, and each commit carries the oldest eligible op. The round trips themselves are timing, outside the model. |
| `included-sound`, `monotonic-reads` | A fetch counted as including a write the server answered was served after that write, and a level never lands an older server state. |
| `sent-after-close` | Closing sends nothing: no commit goes out once the data source is disposed. A fetch sent then fails `step-total`. |
| `host-saved`, `host-failed`, `host-told-after-close` | What the host is told, read off one plan: `saved` exactly of the ops the plan made answered, `failed` exactly of the ops whose mark that asks the user to act is new, and nothing once the data source is disposed. |
| `untold-save`, `untold-mark` | What the host is told, read from the display: an answered op in the log was told as saved, and for every mark on screen that asks the user to act, the last thing the host was told of its op is that it failed. |
| `closed-on-return` | A row that a remove didn't delete comes back as it was: while the user's remove is in the log and the row shows again, every level they had open under it when they removed it is open, unless they collapsed it since. |
| `unsaved-missed`, `unsaved-unseen` | The unsaved-work answer, computed from the log, agrees in every state with one read from the display: a no when a reachable row is a draft, pending or marked, or an op is queued or in flight, is `missed`, and a yes with none of those is `unseen`. On a no, every ask whose op was answered has reached the server. |
| `quiet-*` | Once nothing is out and every live level's last fetch was sent after the last answer and served at the server's current state, the grid shows the server's rows and values, shows no level as updating, and holds no answered op. |
| `unrecoverable` | Recoverable, the one liveness check, below. |
| `unasked-write` | One verdict per cell, read off one plan: a set the grid makes carries the user's latest ask for its cell, so a cell the user never wrote isn't written over another client's value. |
| `derived-regress`, `quiet-footer` | Derived values catch up: once the grid holds an answer whose restatement is newer than the level's last fetch, the level shows a restatement, not the fetch's value; once quiet, the footer is the server's. |
| `promise-hangs`, `promise-denies-save`, `promise-wrong-op`, `promise-abandoned` | The promises of a save and a remove: none is left unsettled once its op leaves, none settles as dropped in the plan that saved its op, and a promise follows only an op that does the same thing, and isn't dropped for an op that takes its op's place doing the same thing. |
| `step-total` | The model's `step` is defined for every event the world can produce. |

**Recoverable.** From the end of any run, suppose no late request arrives
and the server answers truly, refusing only an invalid value. Suppose also
that the user shows every row, saves again every draft marked "may have
been saved" or rejected, retries every "couldn't confirm", makes again
every rejected set or remove, and changes a value the server refused as
invalid. Then every valid ask has reached the server, and the grid is
quiet. Asks that a late request made impossible are left out, because they
are not promised.

**Planted bugs.** The checker also plants thirty-three bugs in a copy of the
model, each removing one rule, and each must be caught: sending the next
commit after a fetch lands, dropping the queue at closing, the two halves
of the unsaved-work answer (counting a refused op, and not counting an op
whose row the user can't get to), the clock test in
`includedIn`, the unknown insert kept by `view`, unknown as distinct from
refused, holding, an answered op waiting until it isn't `needed`, the row
rule, its tests on the rows above and below, the deepest-first order of a
delete, one verdict per cell, a remove of a draft that may have landed, the
earlier attempt remembered on a refused second save, saving the values the
user sees, opening again the levels under a row that a remove didn't
delete, retiring a refused insert whose key a fetch shows, making sets
of the cells the user changed when a fetch retires a draft, telling the
host `failed` only when a mark appears, telling it `saved` of a write a
fetch confirmed, telling it of a rejected draft, an open editor holding the
refresh, `resolveUnknown`'s no for an insert, renaming a draft answered
under another key, coalescing per cell, a set's answer leaving the user's
other writes to its row shown, sending again only the cells the user
wrote, showing restated footers and parent values, a promise settling as
saved though its op leaves in the same plan, a remove's promise following
the remove of a row above, and following a save again.

**What the model leaves out:** more than two columns per row, moving a row
in a tree, what `commitEach` makes of a host function's result other than
a throw after the server saved an insert, the length of the two waits (a refresh
comes due as an input at any moment, and the plan judges it), where the mark of an op whose level
isn't live is shown, the promises of loads, and servers other than the linearizable one. The source contract and the
runtime are outside it.

**The product's kernel is held to the model.**
`scripts/sync-kernel-check.mts` drives the product's kernel
(`packages/grid/src/core/sync`) beside the model, over every scope and
every story: the same events lead both to the same plan, step for step and
rule for rule, and to the same views, marks, `dirty` and unsaved-work
answer.

**How the product is tested against the model.** The product is tested
against the model, which serves as its oracle:

- every published snapshot equals the model's `view`, and every mark,
  updating included, equals the one computed from the log and the last
  fetches, with the refresh timers fired at random times, none and never
  included;
- the ops sent satisfy `after`, as the model computes it;
- every op stops being pending within the bound of *Pending ends*,
  counting the commits the server received ahead of it, unless it is
  held or unknown under an open editor;
- every op refused locally `needs*` a refused insert;
- the levels open are the model's, so a level open under a row that a
  remove didn't delete is open again once the row is back;
- `saved` fires exactly when an op becomes answered in the model, and
  `failed` exactly when the model gives an op a mark that asks the user to
  act;
- `hasUnsavedWork` equals the model's answer in every state, and after the
  grid is closed the server receives no request that wasn't already out;
- with the timers on, every answered op leaves the log within
  `refreshMaxWait` plus a fetch, unless an editor stays open at a level it
  reaches, provided fetches there pause for one round trip.

`scripts/sync-driver-check.mts` holds the driver and its level sources to
the model this way, through a fake adapter and a fake clock, over every
scope. After each event it checks the adapter calls against the model's
plans, each level's published snapshot (rows, drafts, marks and footer)
against `view`, `hasUnsavedWork`, the host's `saved` and `failed`, and the
promises of saves and removes. Each commit must carry the model's ops and
satisfy `after`. The refresh timers fire at random during a run, and all
of them at its end, after which no live level may be left behind its
writes without a fetch. The run is then played again with an adapter that
answers at once, which must lead the driver to the same states. Updating,
the bound of *Pending ends* and the release within `refreshMaxWait` are not
checked yet.

The model is the definitive statement of the design, so a change to the
design is made in the model first, with a passing run, and then here.
`model/RULINGS.md` records the choices the model forced and the trace
behind each.

## Extension: a version from the adapter

With a server that has `updated_at` or an ETag, the adapter could put a
version in `WriteAnswer` and on fetched rows. `includedIn` would check it
first and fall back to the clock, which makes the merge sound with read
replicas. The change is an optional field on two types and one clause in
`includedIn`, and it stays that small because only `includedIn` decides
inclusion. When the same version is sent as `If-Match` on a set, the server
can refuse a late request the grid stopped waiting for. That is the Thomas
write rule, run at the server, which is the only place where it prevents a
late overwrite. Both are optional for the adapter, and the grid requires
neither. The extension is postponed, because with one Postgres primary the
cases it covers are rare.

## Left open

- **Where an op whose level isn't live shows its mark.** An unknown draft
  under a collapsed master row is still in the log, and only the ops that
  need it wait for it. Where the user sees it is left to the runtime.
- **The look of the marks.**
- **Whether the grid tells the host when the unsaved-work answer
  changes.** A warning before leaving the page asks once. A "saving"
  indicator needs to know when the answer turns.
- **Moving a row in a tree.** An edit to a tree level's parent-key column
  moves the row and the rows below it. The ops made before the move
  recorded the rows that were above them then, and nothing here says what
  a move does to those records or to the row rule.
- **A child under a row whose save isn't answered.** A child is added only
  under a saved row. Allowing one sooner needs no new ordering, because
  the row rule already makes the child's insert wait for its parent's. It
  does need a rule for saving a child before its parent, and, with a
  server that assigns keys, a rename that rewrites the child's record of
  the rows above it and the parent key in its row.

## Related work

The kernel has the shape of Replicache, and of client prediction with
server reconciliation: a view computed from the last state the server sent
and the local writes not yet in it. Replicache decides inclusion from a
version the server states. This design decides it from the client's event
order. The cost is the cases under [Not promised](#not-promised), and the
gain is that the design needs nothing from the server.

The refresh after writes waits until no write is running. That condition
is the quiet trigger. The updating state is
stale-while-revalidate (RFC 5861; SWR). The two triggers are debounce with
a maximum wait (lodash's `maxWait`, group commit). Of the three ways a
client cache handles derived data (refetch, normalize, declare
dependencies), this is the first, made cheap by the debounce and safe by
`includedIn`.

## Appendix: contract types

```haskell
data CommitOp    = Set RowKey ColId Value (Map ColId Value)   -- the map is the row's other values: context only
                 | Insert TreeNode (Maybe Int)                -- the index is a placement hint
                 | Remove RowKey

data WriteAnswer = WriteAnswer
  { values       :: Maybe (Map ColId Value)     -- Nothing: settled at the submitted value
  , footerRows   :: Maybe [FooterRow]
  , parentValues :: Maybe (Map ColId Value) }

data CommitResult   = Fulfilled (Either WriteAnswer (Either TreeNode ()))
                    | Rejected Reason           -- the server said no
                    | Unknown  Reason           -- may have been applied
type CommitEndpoint = [CommitOp] -> IO [CommitResult]
  -- the ops of one commit may be applied in any order, or at once;
  -- a throw, a rejection or a wrong count makes every op unknown
-- commitEach builds a CommitEndpoint from one host function per kind of
--   op. Each returns its answer, refused(reason) or unknown(reason), and a
--   throw from one is Rejected for its op

data Resolution     = Applied CommitResult | NotApplied | StillUnknown

data WriteEvent     = Saved  Path CommitOp (Either WriteAnswer (Either TreeNode ()))
                    | Failed Path CommitOp Reason
  -- the only two events the host gets about a write

hasUnsavedWork :: IO Bool
  -- what disposing the data source now would drop

data LevelSnapshot = LevelSnapshot
  { nodes :: [TreeNode]
  , epoch :: Epoch                                           -- required
  , cellWrites :: Map RowKey (Map ColId CellWriteState)      -- pending, rejected, unconfirmed
  , updating :: Updating                                     -- computed
  , footerRows :: Maybe [FooterRow]
  , treeContextRowKeys :: Maybe [RowKey]
  , grouping :: Maybe SnapshotGrouping }

data Updating = Updating { level :: Bool         -- dirty: footer, group headers
                         , rows  :: [RowKey] }   -- master rows above a dirty write

data Adapter = Adapter
  { level          :: Path -> AdapterLevel
  , refreshDelay   :: Millis                                   -- 5000; in memory 0
  , refreshMaxWait :: Millis                                   -- 30000
  , resolveUnknown :: Maybe ([CommitOp] -> IO [Resolution])
  , onRowsChanged  :: (Path -> IO ()) -> IO () }               -- rows changed outside the grid

data AdapterLevel = AdapterLevel
  { fetch  :: Request -> IO [TreeNode]                         -- may carry a CellsChange
  , commit :: Maybe CommitEndpoint
  , query  :: QueryState                                       -- with its setters
  , canAppendRow :: Request -> Bool
  , refetchOnChildWrite :: Bool }                              -- True

-- An adapter's IO is the answer, or a promise of it
-- A draft's state includes MayHaveSaved
```
