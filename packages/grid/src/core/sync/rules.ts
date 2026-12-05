// Every rule the kernel's planner applies, by name. They are the rules of
// the reference model (examples/property-fixture/model/sync-model.ts, RULES)
// under the same names, and a step names the rule that produced it, so a
// plan the kernel makes can be read against the model's and the design's
// tables.

export const RULES = {
  // What an input does.
  "edit.set": "An edit to a row makes a set, queued at the back.",
  "edit.coalesce": "A new set to a cell takes the place of the queued set to it (coalescing).",
  "edit.draft": "An edit to a draft that is unsent or refused changes the insert's row. No set is made.",
  "edit.draft-clears-refused": "An edit to an unsent or refused draft retires the refused sets on its cell.",
  "retry.set": "Retrying a set the grid couldn't confirm queues a new set of the value at the back.",
  "retry.remove": "Retrying a remove the grid couldn't confirm puts a new remove in its place.",
  keep: "Keep server value drops the op and sends nothing.",
  remove: "A remove of a row is queued at the back. A draft that may have reached the server is removed like any row.",
  "remove.discards-draft": "A remove of a draft no attempt of which may have reached the server discards it.",
  "draft.new": "A new draft is an insert in the log, unsent.",
  "save.insert": "Saving a draft queues a new insert at the back, with the values the user sees. It remembers an earlier attempt in doubt.",
  "save.dependent": "Saving a draft queues again, behind it, the ops on it or below it that were waiting or refused.",
  discard: "Discarding a draft drops its insert and the ops on it or below it.",
  query: "A query change starts a new epoch and fetches.",
  expand: "Expanding a level starts a subscription: a new epoch and a fresh fetch.",
  collapse: "Collapsing a level ends its subscription. It holds no fetch.",
  refetch: "A level fetches its current request.",
  editor: "An editor opens or closes at a level. An open editor holds the level's refresh.",
  close: "Disposing the data source drops every op unsent and closes every level.",
  "answer.received": "A commit's answer is handled: the clock is stamped and the channel is free.",
  "answer.fulfilled": "A fulfilled result settles the op as answered. An insert answered under another key renames the draft's key.",
  "answer.unknown": "A result the adapter can't vouch for leaves the op unknown, never refused.",
  "answer.refused": "A rejected result refuses the op.",
  "insert.refused-again": "A refusal of an insert with an earlier attempt in doubt leaves it unknown.",
  "insert.refused-nothing-to-remove": "The server refused the only attempt of a draft the user removed: the draft is discarded.",
  "insert.local-refusal": "The queued ops on a refused insert's row or below it are refused locally.",
  land: "The level's latest fetch lands and becomes its last fetch.",
  "land.confirms-set": "A fetch sent after an unknown set settled, showing the set's value, confirms it.",
  "land.retires-insert": "A fetch showing an unknown insert's key retires it as saved.",
  "fetch.failed": "The level's latest fetch fails: the level shows the error, and keeps its rows.",
  "refresh.quiet": "A dirty level whose writes are quiet fetches, unless an editor is open there or a fetch sent after its last settle is out.",
  "refresh.max-wait": "A dirty level fetches once its maximum wait has passed, even with writes out, unless an editor is open there.",
  "refresh.at-once": "A level with an unknown op, or an insert answered under another epoch, that no fetch includes fetches at once, unless an editor is open there.",
  "resolve.ask": "The host's resolveUnknown is asked about the unknown ops in place of a fetch.",
  "resolve.applied": "The host says an unknown op was applied: it becomes answered.",
  "resolve.not-applied": "The host says an unknown op wasn't applied: it becomes refused.",
  "resolve.unknown": "The host can't tell: a fetch resolves the op instead.",
  // What follows from the state, after any input. Tried in this order, to a
  // fixpoint.
  "retire.refused-insert": "A last fetch showing a refused insert's key retires it as saved.",
  "retire.requeue": "The ops refused locally for an insert that is retired as saved are queued again.",
  "retire.resend-edit": "A cell of a retired draft that differs from the fetched row, with no later set, becomes a set.",
  supersede: "An answered op supersedes the earlier ops it covers.",
  replace: "A later op of the user's replaces a refused or unknown op.",
  release: "An answered op leaves once no fetch that can still land was sent before it settled.",
  "level.closes": "A detail level whose master row left the view closes. The grid remembers it when its own remove took the row.",
  "level.reopens": "A level closed by the grid's own remove opens again, with a fresh fetch, when the row is back.",
  // What goes out.
  "commit.next": "With no commit in flight, the next commit goes out, and it carries the oldest eligible op.",
  // What the host is told.
  "host.saved": "The host is told saved when an op becomes answered.",
  "host.failed": "The host is told failed when an op's mark that asks the user to act appears.",
  // The promises the grid gave the host.
  "promise.made": "The host's save or remove returns a promise of the op it queues.",
  "promise.follows": "A promise follows its op into the op that takes its place doing the same thing: a save again, a newer set to its cell, or a remove of its row or a row above it.",
  "promise.saved": "A promise settles as saved when the host is told its op was saved.",
  "promise.failed": "A promise settles as failed when the host is told its op failed.",
  "promise.dropped": "A promise settles as dropped when its op leaves the log unanswered and no op takes its place, with the reason it left.",
  "promise.closed": "Disposing the data source rejects every unsettled promise.",
} as const;

export type Rule = keyof typeof RULES;
