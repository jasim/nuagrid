// The promises of snapshot-causal-design.md, as checks over the model's
// state (model/sync-model.ts). Where a check needs to know what really
// happened, it reads the ghost state (the user's intents, the server version
// at which the server first held each one, and the version that served each
// fetch) instead of the kernel's own `includedIn`, so a bug in the kernel
// can't hide from it. Two checks do call `includedIn` (`shownUnsaved`, for
// an unknown remove, and `hostTold`, for a "may have been saved" draft):
// whether a fetch was sent after an op settled has no ghost counterpart, so a
// bug in `includedIn` can hide from those two clauses. `recover` adds the one liveness check: once the server
// cooperates, the user can get what they asked for.
import {
  ALL_COLS,
  cellMark,
  COLS,
  childPath,
  footer,
  onTop,
  reaches,
  serverFooter,
  dirty,
  intentKey,
  displayed,
  held,
  includedIn,
  initial,
  isDraftKind,
  parentOf,
  reachable,
  resolutionOf,
  rowMark,
  isSavedKeyOf,
  serverRows,
  isGridStep,
  step,
  unsaved,
  upOf,
  type Cells,
  type Col,
  type Event,
  type Fetch,
  type GridStep,
  type Intent,
  type Op,
  type Scope,
  type State,
  type Step,
  type Val,
  view,
} from "./sync-model.ts";

// The shown fetch observed the user's ask: the server held it at or before
// the version that served the fetch. That is "the server's latest word", and
// the ask no longer constrains the cell.
function observed(i: Exclude<Intent, { kind: "absent" }>, last: Fetch | null): boolean {
  return last !== null && i.reachedAt !== undefined && last.servedAt >= i.reachedAt;
}

// No silent loss: what the user last asked for on a cell or row is shown, or
// carried by a mark, until the shown fetch observed it, or the user replaced
// or dropped it.
function intentsShown(s: State): string | null {
  for (const i of Object.values(s.intents)) {
    const rows = displayed(s, i.path);
    const last = s.levels[i.path]?.last ?? null;
    if (i.kind === "absent") {
      const r = rows?.[i.key];
      if (r && !isDraftKind(r.kind) && !rowMark(s, i.path, i.key))
        return `lost-remove-of-draft: the user removed draft ${i.path}:${i.key} while its insert was in flight, and the row is back, unmarked`;
      continue;
    }
    const op = s.log.find((o) => o.id === i.opId) ?? s.gone.find((o) => o.id === i.opId);
    if (!op) return `bookkeeping: intent ${i.kind} on ${i.path}:${i.key} points at op ${i.opId}, which the grid never had`;
    if (!rows || observed(i, last)) continue;
    if (i.kind === "cell") {
      const r = rows[i.key];
      if (!r) continue;
      const m = cellMark(s, i.path, i.key, i.c);
      if (r.cells[i.c] !== i.v && !(m && m.v === i.v && (m.kind === "rejected" || m.kind === "unconfirmed")))
        return `lost-set: cell ${i.path}:${i.key}${colText(i.c)} shows ${r.cells[i.c]} with no mark, but the user's set of ${i.v} (op ${op.id}, ${op.outcome.tag}) isn't settled`;
    }
    if (i.kind === "remove") {
      if (rows[i.key] && !rowMark(s, i.path, i.key))
        return `lost-remove: row ${i.path}:${i.key} is shown with no mark, but the user's remove (op ${op.id}, ${op.outcome.tag}) isn't settled`;
    }
    if (i.kind === "insert") {
      if (rows[i.key] || op.outcome.tag === "answered") continue; // answered: another epoch, or the query decides
      // In a tree level a draft goes from view with a row above it, as a
      // detail level does with its master row.
      if (upOf(s, i.path, i.key).some((k) => !rows[k])) continue;
      return `lost-draft: draft ${i.path}:${i.key} (op ${op.id}, ${op.outcome.tag}) is not shown at a displayed level`;
    }
  }
  return null;
}

// One verdict per cell: a mark on a cell (pending, couldn't confirm,
// rejected) is about the user's latest set to it. A set the user replaced,
// or dropped with keep server value, never comes back as a mark.
function marksNameLatest(s: State): string | null {
  for (const [path, l] of Object.entries(s.levels)) {
    if (!l.live) continue;
    for (const key of Object.keys(displayed(s, path) ?? {}))
      for (const c of COLS) {
        const m = cellMark(s, path, key, c);
        if (!m) continue;
        const i = s.intents[intentKey("cell", path, key, c)];
        if (!i || i.kind !== "cell" || i.v !== m.v)
          return `stale-mark: cell ${path}:${key}${colText(c)} is marked ${m.kind} ${m.v}, but the user's latest ask there is ${i && i.kind === "cell" ? `${i.v}` : "none (dropped)"}`;
      }
  }
  return null;
}

// Answered means accepted, and refused means the server said no: an op the
// server refused was never applied.
// A host that throws after the server saved is outside the check: Q1 counts
// the throw as a refusal.
function refusalsTrue(s: State): string | null {
  const o = s.log.find(
    (x) => x.outcome.tag === "refused" && x.outcome.by === "server" && x.appliedAt !== null && !s.thrown.some((t) => t.opId === x.id),
  );
  return o ? `refused-but-applied: op ${o.id} shows as refused, but the server applied it` : null;
}

// Quiet: nothing in flight, nothing on its way, and every live level's last
// fetch was sent after everything settled and saw the server's latest state.
export function quiet(s: State): boolean {
  if (s.commit || s.late.length > 0) return false;
  const maxT = Math.max(0, ...s.log.map((o) => (o.outcome.tag === "answered" || o.outcome.tag === "unknown" ? o.outcome.t : 0)));
  for (const l of Object.values(s.levels)) {
    if (!l.live) continue;
    if (l.out || !l.last || l.last.sentAt <= maxT || l.last.servedAt !== s.server.version) return false;
  }
  return true;
}

// Once quiet, the grid shows the server: every row the server returns is
// shown as a row with the server's value, every other row shown is a draft,
// and no answered op is left in the log.
function convergence(s: State): string | null {
  if (!quiet(s)) return null;
  for (const [path, l] of Object.entries(s.levels)) {
    const rows = displayed(s, path);
    if (!l.live || !rows) continue;
    const truth = serverRows(s, path, l.hidden);
    for (const [k, v] of Object.entries(truth)) {
      const r = rows[k];
      if (!r) return `quiet-missing: server row ${path}:${k} is not shown after a quiet refresh`;
      if (isDraftKind(r.kind)) return `quiet-draft-over-row: server row ${path}:${k} is shown as a ${r.kind} after a quiet refresh`;
      if (cellsText(r.cells) !== cellsText(v)) return `quiet-value: ${path}:${k} shows ${cellsText(r.cells)}, the server holds ${cellsText(v)}, after a quiet refresh`;
    }
    for (const [k, r] of Object.entries(rows))
      if (truth[k] === undefined && !isDraftKind(r.kind)) return `quiet-ghost-row: ${path}:${k} is shown as ${r.kind}, the server doesn't return it`;
    const truthFooter = serverFooter(s, path, l.hidden);
    if (footer(s, path) !== truthFooter) return `quiet-footer: ${path} shows footer ${footer(s, path)}, the server's is ${truthFooter}, after a quiet refresh`;
  }
  const answered = s.log.find((o) => o.outcome.tag === "answered");
  if (answered) return `quiet-log: answered op ${answered.id} is still in the log after a quiet refresh`;
  return null;
}

// Pending ends: the channel is never idle while an op is eligible to go
// out. With head-of-line (checked in the model's sendNext), an op goes out
// after at most one commit per eligible op ahead of it.
function channelBusy(s: State): string | null {
  if (s.commit) return null;
  const o = s.log.find((x) => x.outcome.tag === "queued" && !held(s, x));
  return o ? `idle-channel: no commit is in flight, and op ${o.id} is eligible to go out` : null;
}

// RULING 14, the unsaved-work answer, read from the display instead of the
// log. The first thing the user can get to that isn't saved: an op waiting
// to go out or out, a shown row that is a draft, pending or marked, or an op
// that isn't answered at a level that isn't live.
function shownUnsaved(s: State): string | null {
  const waiting = s.log.find((o) => o.outcome.tag === "queued" || o.outcome.tag === "inFlight");
  if (waiting) return `op ${waiting.id} is ${waiting.outcome.tag}`;
  for (const [path, l] of Object.entries(s.levels)) {
    if (!reachable(s, path)) continue;
    if (!l.live) {
      const o = s.log.find((x) => x.op.path === path && x.outcome.tag !== "answered");
      if (o) return `op ${o.id} at "${path}", which isn't live, is ${o.outcome.tag}`;
      continue;
    }
    for (const [key, r] of Object.entries(view(s, path) ?? {})) {
      if (isDraftKind(r.kind)) return `${path}:${key} is shown as a ${r.kind}`;
      for (const c of COLS) {
        const cm = cellMark(s, path, key, c);
        if (cm) return `cell ${path}:${key}${colText(c)} is marked ${cm.kind}`;
      }
      const rm = rowMark(s, path, key);
      if (rm) return `row ${path}:${key} is marked ${rm.kind}`;
    }
    const hidden = s.log.find((o) => o.op.path === path && o.op.kind === "remove" && o.outcome.tag === "unknown" && !includedIn(o, l.last));
    if (hidden) return `the remove of ${path}:${hidden.op.key} (op ${hidden.id}) is still pending`;
  }
  return null;
}

// The answer is yes exactly when the display has something to show for it.
// And when it is no, closing the grid drops nothing the server accepted:
// every ask whose op was answered has reached the server. The asks left
// over belong to a refused or unknown op whose row the user can't get to,
// which the design doesn't count (Not promised).
function unsavedTrue(s: State): string | null {
  const shown = shownUnsaved(s);
  if (unsaved(s))
    return shown ? null : "unsaved-unseen: the grid says it holds unsaved work, and nothing the user can get to is a draft, pending or marked";
  if (shown) return `unsaved-missed: the grid says it holds no unsaved work, but ${shown}`;
  for (const i of Object.values(s.intents)) {
    if (i.kind === "absent" || i.reachedAt !== undefined) continue;
    const op = s.log.find((o) => o.id === i.opId) ?? s.gone.find((o) => o.id === i.opId);
    if (op?.outcome.tag === "answered")
      return `unsaved-missed: the grid says it holds no unsaved work, but the user's ${i.kind} on ${i.path}:${i.key} (op ${op.id}, answered) never reached the server`;
  }
  return null;
}

// RULING 15: a row the grid's own remove took from view comes back as it
// was. While that remove is in the log and the row shows again, a level the
// user had open under it when they removed it is open, unless they have
// collapsed it since.
function levelsRestored(s: State): string | null {
  for (const [path, opId] of Object.entries(s.openAtRemove)) {
    if (!s.log.some((o) => o.id === opId) || s.levels[path].live) continue;
    const par = parentOf(path)!;
    const r = displayed(s, par.path)?.[par.key];
    if (r && !isDraftKind(r.kind))
      return `closed-on-return: row ${par.path}:${par.key} is back after the user's remove (op ${opId}), and level "${path}", open when they removed it, is closed`;
  }
  return null;
}

// What the host is told, read from the display instead of the planner's own
// test. An op the grid holds as answered was told as saved. And for every
// mark on screen that asks the user to act, the last thing the host was told
// of that op is that it failed: a rejected or couldn't-confirm cell or row,
// a rejected draft, and a draft marked "may have been saved" once a fetch
// that includes its insert has landed or the server refused a second save.
// An op refused locally is left out: the insert it needs was told.
function hostTold(s: State): string | null {
  const answered = s.log.find((o) => o.outcome.tag === "answered" && s.told[o.id] !== "saved");
  if (answered) return `untold-save: op ${answered.id} is answered, and the host was last told ${s.told[answered.id] ?? "nothing"} of it`;
  for (const [path, l] of Object.entries(s.levels)) {
    if (!l.live) continue;
    for (const [key, r] of Object.entries(displayed(s, path) ?? {})) {
      const marked: number[] = [];
      for (const c of COLS) {
        const cm = cellMark(s, path, key, c);
        if (cm && cm.kind !== "pending") marked.push(cm.opId);
      }
      const rm = rowMark(s, path, key);
      if (rm) marked.push(rm.opId);
      const ins = s.log.find((o) => o.op.kind === "insert" && o.op.path === path && o.op.key === key);
      if (ins && r.kind === "rejectedDraft") marked.push(ins.id);
      if (ins && r.kind === "maybeSaved" && ins.outcome.tag === "unknown" && (ins.outcome.refused || includedIn(ins, l.last))) marked.push(ins.id);
      for (const id of marked) {
        const o = s.log.find((x) => x.id === id);
        if (!o || (o.outcome.tag === "refused" && o.outcome.by === "local")) continue;
        if (s.told[id] !== "failed")
          return `untold-mark: ${path}:${key} shows a mark that asks the user to act for op ${id}, and the host was last told ${s.told[id] ?? "nothing"} of it`;
      }
    }
  }
  return null;
}

// RULING 23: restated footers and parent values show at once, and a fetch
// sent before the answer doesn't overwrite them. Read from the ghost
// versions: once the grid holds an answer whose restatement the server
// computed after the version that served the level's last fetch, the level
// shows a restatement from an answer on top, not the fetch's value. Which
// restatement is not promised: the ops of one commit may run in any order.
function derivedKept(s: State): string | null {
  if (!s.derived) return null;
  const restating = [...s.log, ...s.gone].filter((o) => o.outcome.tag === "answered" && o.outcome.restated && o.appliedAt !== null);
  for (const [path, l] of Object.entries(s.levels)) {
    const rows = displayed(s, path);
    if (!rows || !l.last) continue;
    const top = onTop(s, path);
    const newer = restating.filter((o) => o.appliedAt! > l.last!.servedAt);
    const shown = footer(s, path);
    if (newer.some((o) => o.op.path === path)) {
      const ok = top.some((o) => o.op.path === path && o.outcome.tag === "answered" && o.outcome.restated?.footer === shown);
      if (!ok) return `derived-regress: level "${path}" shows footer ${shown}, older than an answer's restatement the grid received`;
    }
    for (const [key, r] of Object.entries(rows)) {
      const below = childPath(path, key);
      const parentNewer = newer.filter((o) => o.op.path === below && o.outcome.tag === "answered" && o.outcome.restated?.parent !== undefined && reaches(s, o).includes(path));
      if (parentNewer.length === 0) continue;
      const ok = top.some((o) => o.op.path === below && o.outcome.tag === "answered" && o.outcome.restated?.parent === r.cells.d);
      if (!ok) return `derived-regress: row ${path}:${key} shows d=${r.cells.d}, older than an answer's restatement of it the grid received`;
    }
  }
  return null;
}

// RULING 24: no promise the grid gave the host is left hanging. Every
// unsettled promise is of an op in the log, and closing settles them all.
function promisesHeld(s: State): string | null {
  const lost = s.promises.find((id) => !s.log.some((o) => o.id === id));
  if (lost !== undefined) return `promise-hangs: the host's promise of op ${lost} is unsettled, and the op isn't in the log`;
  return null;
}

export function checkState(s: State): string | null {
  return (
    promisesHeld(s) ??
    intentsShown(s) ??
    marksNameLatest(s) ??
    refusalsTrue(s) ??
    channelBusy(s) ??
    unsavedTrue(s) ??
    levelsRestored(s) ??
    hostTold(s) ??
    derivedKept(s) ??
    convergence(s)
  );
}

export const codeOf = (message: string): string => message.slice(0, message.indexOf(":"));

// ------------------------------------------------------------ recoverable

// Recoverable: once the server cooperates, the user can get what they asked
// for. From the end of a run, no late request arrives, the server answers
// every request truly and refuses only an invalid value, and every live
// level fetches. The user shows every row (clears queries, expands detail
// levels), saves again every draft marked "may have been saved" or
// rejected, retries every "couldn't confirm", and makes again every set or
// remove the server rejected. Afterwards every valid thing the user asked
// for has reached the server, and the grid is quiet.
export function recover(start: State, scope: Scope): { trace: Event[]; message: string | null } {
  let s: State = { ...start, budget: { user: 1e9, fetch: 1e9, other: 0 } };
  const trace: Event[] = [];
  const go = (ev: Event): string | null => {
    trace.push(ev);
    try {
      const r = step(s, ev, scope);
      s = r.s;
      return r.violations[0] ?? checkState(s);
    } catch (e) {
      return `step-total: ${(e as Error).message}`;
    }
  };
  const valid = (v: Val): boolean => v !== scope.invalid;
  let bad: string | null = null;
  for (const r of s.late) if (r.state === "pending") bad ??= go({ e: "lose", opId: r.opId });
  for (let round = 0; round < 8 && !bad; round++) {
    const resolving = s.log.filter((o) => o.outcome.tag === "unknown" && o.outcome.resolving === "out");
    if (resolving.length > 0 && !bad)
      bad = go({ e: "resolved", results: resolving.map((o) => ({ opId: o.id, r: resolutionOf(s, o.id) })) });
    for (let k = 0; k < 20 && s.commit && !bad; k++) {
      for (const r of s.commit) if (r.state === "pending") bad ??= go({ e: "deliver", opId: r.opId, refuse: false });
      bad ??= go({ e: "answer", results: s.commit!.map((r) => (r.state === "applied" ? "ok" : "refused")) });
    }
    for (const path of Object.keys(s.levels).sort()) {
      const l = s.levels[path];
      if (l.live && l.hidden !== null && scope.allow.query) bad ??= go({ e: "query", path });
      const par = path === "" ? null : path;
      if (!l.live && par !== null && scope.allow.expand && displayed(s, "")?.[par] && !isDraftKind(displayed(s, "")![par].kind))
        bad ??= go({ e: "expand", path });
    }
    for (const path of Object.keys(s.levels).sort()) {
      const l = s.levels[path];
      if (!l.live || bad) continue;
      if (!l.out) bad ??= go({ e: "fetch", path });
      if (!s.levels[path].out?.served) bad ??= go({ e: "serve", path });
      bad ??= go({ e: "land", path });
    }
    let acted = 0;
    for (let next = userAction(s, scope); next && acted < 12 && !bad; next = userAction(s, scope), acted++) bad = go(next);
    if (!bad && acted === 0 && !s.commit && quiet(s)) break;
  }
  if (bad) return { trace, message: bad };
  if (!quiet(s)) return { trace, message: "unrecoverable: the grid isn't quiet after the server cooperated" };
  for (const i of Object.values(s.intents)) {
    const has =
      s.server.rows[i.path]?.[i.key] !== undefined ||
      (scope.serverKeys === true && i.kind === "insert" && Object.keys(s.server.rows[i.path] ?? {}).some((k) => isSavedKeyOf(k, i.key)));
    if (i.kind === "absent") {
      if (has) return { trace, message: `unrecoverable: the user removed draft ${i.path}:${i.key}, and the server holds it` };
      continue;
    }
    const op = s.log.find((o) => o.id === i.opId) ?? s.gone.find((o) => o.id === i.opId);
    if (op?.outcome.tag === "draft") continue; // never saved: the user hasn't asked the server for it
    if (COLS.some((c) => { const x = s.intents[intentKey("cell", i.path, i.key, c)]; return x?.kind === "cell" && !valid(x.v); })) continue;
    if (i.kind !== "remove" && removedLater(s, i.path, i.key, i.opId)) continue; // the user's later ask is that the row goes
    if (i.reachedAt !== undefined) continue;
    // A set can't bring back a row the server no longer has, and an insert
    // can't go under a master row it no longer has: a late remove can
    // delete either after the user edited (Not promised). A draft's row is
    // checked through its insert.
    if (i.kind === "cell" && has && s.server.rows[i.path]?.[i.key]?.[i.c] !== i.v)
      return { trace, message: `unrecoverable: the user set ${i.path}:${i.key}${colText(i.c)} to ${i.v}, and it never reached the server` };
    if (i.kind === "remove" && has)
      return { trace, message: `unrecoverable: the user removed ${i.path}:${i.key}, and the server still holds it` };
    const par = parentOf(i.path);
    const treeParent = s.tree[i.path]?.[i.key];
    const parentGone =
      (par !== null && s.server.rows[par.path]?.[par.key] === undefined) ||
      (treeParent !== undefined && s.server.rows[i.path]?.[treeParent] === undefined);
    if (i.kind === "insert" && !has && !parentGone)
      return { trace, message: `unrecoverable: the user saved draft ${i.path}:${i.key}, and the server never got it` };
  }
  return { trace, message: null };
}

// The user asked, after op `opId`, for the row or a row above it to go.
function removedLater(s: State, path: string, key: string, opId: number): boolean {
  const rows: { path: string; key: string }[] = [{ path, key }, ...upOf(s, path, key).map((k) => ({ path, key: k }))];
  for (let r = parentOf(path); r; r = parentOf(r.path)) rows.push(r);
  return rows.some((r) => {
    const x = s.intents[`row|${r.path}|${r.key}`];
    return x?.kind === "remove" && x.opId > opId;
  });
}

// The next thing a user does to recover, or null when nothing is marked. A
// user told of a refusal of an invalid value changes it to a valid one.
function userAction(s: State, scope: Scope): Event | null {
  const valid = (v: Val): boolean => v !== scope.invalid;
  const fix = (x: Val): Val | undefined => scope.values.find((v) => valid(v) && v !== x);
  for (const path of Object.keys(s.levels).sort()) {
    if (!s.levels[path].live) continue;
    for (const [key, r] of Object.entries(displayed(s, path) ?? {})) {
      const ins = s.log.find((o) => o.op.kind === "insert" && o.op.path === path && o.op.key === key);
      const toldRefused = r.kind === "rejectedDraft" || (r.kind === "maybeSaved" && ins?.outcome.tag === "unknown" && ins.outcome.refused === true);
      const bad = COLS.find((c) => r.cells[c] !== undefined && !valid(r.cells[c]!));
      if (toldRefused && bad !== undefined) {
        const v = fix(r.cells[bad]!);
        if (v !== undefined) return editOf(path, key, bad, v);
        continue;
      }
      // RULING 21: with a server that assigns keys, no fetch can show a
      // draft's own key, so a draft in doubt stays marked. A user who sees
      // the saved row beside it discards the draft; otherwise saves it again.
      if (r.kind === "maybeSaved" && scope.serverKeys && Object.keys(displayed(s, path) ?? {}).some((k) => isSavedKeyOf(k, key)))
        return { e: "discard", path, key };
      if (r.kind === "maybeSaved" || r.kind === "rejectedDraft") return { e: "save", path, key };
      for (const c of COLS) {
        const cm = cellMark(s, path, key, c);
        const shown = r.cells[c];
        if (cm?.kind === "unconfirmed") return { e: "retry", opId: cm.opId };
        if (cm?.kind === "rejected" && valid(cm.v) && shown !== cm.v) return editOf(path, key, c, cm.v);
        const fixed = shown === undefined ? undefined : fix(shown);
        if (cm?.kind === "rejected" && !valid(cm.v) && fixed !== undefined && fixed !== cm.v) return editOf(path, key, c, fixed);
      }
      const rm = rowMark(s, path, key);
      if (rm?.kind === "deleteUnconfirmed") return { e: "retry", opId: rm.opId };
      // A user told that a row can't be removed while it has rows below it
      // removes the whole branch.
      const branch = Object.keys(displayed(s, path) ?? {}).some((k) => upOf(s, path, k).includes(key));
      if (rm?.kind === "deleteRejected") return { e: branch ? "removeBranch" : "remove", path, key };
    }
  }
  return null;
}

const editOf = (path: string, key: string, c: Col, v: Val): Event => (c === "x" ? { e: "edit", path, key, v } : { e: "edit", path, key, v, c });

// ------------------------------------------------------------------ traces

// A column after a key: nothing for `x`, the model's one column before
// RULING 22, so the plans of the stories read as they did.
export const colText = (c: Col | undefined): string => (c === undefined || c === "x" ? "" : `.${c}`);

// A row's values: `1` for a row with only `x`, `x=1,y=2` otherwise.
export function cellsText(cells: Partial<Cells>): string {
  const cols = ALL_COLS.filter((c) => cells[c] !== undefined);
  return cols.length === 1 && cols[0] === "x" ? `${cells.x}` : cols.map((c) => `${c}=${cells[c]}`).join(",");
}

export function describeEvent(e: Event): string {
  switch (e.e) {
    case "edit":
      return `user sets ${e.path}:${e.key}${colText(e.c)} to ${e.v}`;
    case "remove":
      return `user removes ${e.path}:${e.key}${e.promise ? " (the host holds a promise)" : ""}`;
    case "removeBranch":
      return `user removes ${e.path}:${e.key} and the rows below it${e.promise ? " (the host holds a promise)" : ""}`;
    case "newDraft":
      return `user adds draft ${e.path}:${e.key}`;
    case "save":
      return `user saves draft ${e.path}:${e.key}${e.promise ? " (the host holds a promise)" : ""}`;
    case "discard":
      return `user discards draft ${e.path}:${e.key}`;
    case "retry":
      return `user retries op ${e.opId}`;
    case "keep":
      return `user keeps the server value over op ${e.opId}`;
    case "query":
      return `user changes the query at "${e.path}"`;
    case "expand":
      return `user expands "${e.path}"`;
    case "collapse":
      return `user collapses "${e.path}"`;
    case "close":
      return "host closes the grid (the data source is disposed)";
    case "fetch":
      return `grid sends a fetch at "${e.path}"`;
    case "serve":
      return `server serves the fetch at "${e.path}"`;
    case "land":
      return `fetch at "${e.path}" lands`;
    case "deliver":
      return e.refuse ? `server refuses op ${e.opId}` : `request for op ${e.opId} reaches the server`;
    case "answer":
      return `commit answered: ${e.results.join(", ")}`;
    case "lose":
      return `request for op ${e.opId} is lost for good`;
    case "other":
      return `another client sets ${e.path}:${e.key}${colText(e.c)} to ${e.v}`;
    case "failFetch":
      return `the fetch at "${e.path}" fails`;
    case "due":
      return `a refresh of "${e.path}" comes due (${e.why === "atOnce" ? "at once" : e.why === "maxWait" ? "maximum wait" : "quiet"})`;
    case "editor":
      return `an editor ${e.open ? "opens" : "closes"} at "${e.path}"`;
    case "resolved":
      return `the host's resolveUnknown answers: ${e.results.map((r) => `#${r.opId} ${r.r}`).join(", ")}`;
  }
}

const describeOp = (op: Op): string => {
  if (op.kind === "remove") return `remove ${op.path}:${op.key}`;
  if (op.kind === "set") return `set ${op.path}:${op.key}${colText(op.c)}=${op.v}`;
  const written = op.written.join(",") === "x" ? "" : ` (wrote ${op.written.join(",")})`;
  return `insert ${op.path}:${op.key}=${cellsText(op.v)}${written}`;
};

// One step of a plan, as one line. Ids, clock stamps and epochs are the
// step's own.
export function describeStep(st: GridStep): string {
  switch (st.step) {
    case "make":
      return `make #${st.id} ${describeOp(st.op)}, ${st.outcome}`;
    case "editDraft":
      return `edit the row of #${st.id}${colText(st.c)} to ${st.v}`;
    case "requeue":
      return `requeue #${st.id} as #${st.newId} ${describeOp(st.op)}${st.earlier === null ? "" : `, an earlier attempt in doubt since @${st.earlier}`}`;
    case "outcome": {
      const o = st.outcome;
      if (o.tag === "answered") {
        const r = o.restated;
        const restated = r ? `, restating footer ${r.footer}${r.parent === undefined ? "" : ` and d=${r.parent}`}` : "";
        return `outcome #${st.id} answered@${o.t}${o.value === null ? "" : ` =${cellsText(o.value)}`}${o.via === "fetch" ? " by the fetch" : ""}${restated}`;
      }
      if (o.tag === "unknown")
        return `outcome #${st.id} unknown@${o.t}${o.refused ? " (refused again)" : ""}${o.resolving === "done" ? ", for a fetch to resolve" : ""}`;
      if (o.tag === "refused") return `outcome #${st.id} refused${o.by === "local" ? " locally" : ""}`;
      return `outcome #${st.id} ${o.tag}`;
    }
    case "drop":
      return `drop #${st.id} ${st.reason}${st.by === null ? "" : ` by #${st.by}`}`;
    case "send":
      return `send "${st.path}" [${st.ids.map((id) => `#${id}`).join(" ")}] @${st.at}`;
    case "received":
      return `received @${st.at}`;
    case "fetch":
      return `fetch "${st.path}" @${st.at}`;
    case "land":
      return `land "${st.path}" @${st.at}`;
    case "query":
      return `query "${st.path}" ${st.hidden === null ? "shows every row" : `hides ${st.hidden}`}, epoch ${st.epoch}`;
    case "open":
      return `open "${st.path}", epoch ${st.epoch}`;
    case "close":
      return `close "${st.path}"${st.reopen ? ", to open again if its row comes back" : ""}`;
    case "dispose":
      return "dispose";
    case "fetchFailed":
      return `fetch "${st.path}" failed @${st.at}`;
    case "rename":
      return `rename "${st.path}" ${st.from} to ${st.to}`;
    case "editor":
      return `editor ${st.open ? "open" : "closed"} at "${st.path}"`;
    case "resolve":
      return `resolve [${st.ids.map((id) => `#${id}`).join(" ")}] @${st.at}`;
    case "emit": {
      const what = st.op.kind === "remove" || st.event === "failed" || st.value === null ? describeOp(st.op) : describeOp({ ...st.op, v: st.value } as Op);
      if (st.event === "saved") return `emit saved #${st.id} ${what}`;
      const why = st.why === "rejected" ? "rejected" : st.why === "unconfirmed" ? "couldn't confirm" : "may have been saved";
      return `emit failed #${st.id} ${what}, ${why}`;
    }
    case "promise":
      if (st.rule === "promise.made") return `promise of #${st.id}`;
      if (st.rule === "promise.follows") return `promise of #${st.id} follows #${st.to}`;
      if (st.rule === "promise.dropped") return `promise of #${st.id} settles: dropped, ${st.reason}`;
      return `promise of #${st.id} settles: ${st.rule.slice("promise.".length)}`;
  }
}

// A plan as lines, each with the rule that produced it. The checks' own
// bookkeeping steps are left out.
export function describePlan(plan: Step[]): string[] {
  const lines = plan.filter(isGridStep).map((st) => ({ text: describeStep(st), rule: st.rule }));
  const width = Math.max(0, ...lines.map((l) => l.text.length));
  return lines.map((l) => `${l.text.padEnd(width)}  [${l.rule}]`);
}

export function describeState(s: State): string {
  const lines: string[] = [];
  if (s.closed) lines.push("    closed: nothing is shown");
  for (const [path, l] of Object.entries(s.levels)) {
    if (!l.live) continue;
    const rows = displayed(s, path) ?? {};
    const shown = Object.entries(rows)
      .map(([k, r]) => {
        const cms = COLS.flatMap((c) => {
          const cm = cellMark(s, path, k, c);
          return cm ? [`[${cm.kind} ${cm.v}${colText(c)}]`] : [];
        });
        const rm = rowMark(s, path, k);
        return `${k}=${cellsText(r.cells)}${r.kind === "fetched" ? "" : `(${r.kind})`}${cms.join("")}${rm ? `[${rm.kind}]` : ""}`;
      })
      .join(" ");
    const f = footer(s, path);
    lines.push(`    level "${path}": ${shown || "(no rows)"}${f === undefined ? "" : `  footer ${f}`}${dirty(s, path) ? "  updating" : ""}`);
  }
  const log = s.log
    .map((o) => {
      const t = o.outcome.tag === "answered" || o.outcome.tag === "unknown" ? `@${o.outcome.t}${o.outcome.tag === "unknown" && o.outcome.refused ? " (refused again)" : ""}` : "";
      return `#${o.id} ${describeOp(o.op)} ${o.outcome.tag}${t}`;
    })
    .join("; ");
  lines.push(`    log: ${log || "(empty)"}${s.closed ? "" : `  unsaved work: ${unsaved(s) ? "yes" : "no"}`}`);
  const server = Object.entries(s.server.rows)
    .map(([p, rows]) => `"${p}" {${Object.entries(rows).map(([k, v]) => `${k}=${cellsText(v)}`).join(" ")}}`)
    .join(" ");
  lines.push(`    server: ${server}${s.late.length ? `; late requests: ${s.late.map((r) => `#${r.opId}`).join(" ")}` : ""}`);
  return lines.join("\n");
}

// `cooperates`: the index in the trace where the server starts to
// cooperate (Recoverable), after which budgets no longer apply.
export function replay(scope: Scope, trace: Event[], cooperates?: number): string {
  let s = initial(scope);
  const out = [`  start\n${describeState(s)}`];
  for (const [n, ev] of trace.entries()) {
    if (n === cooperates) {
      s = { ...s, budget: { user: 1e9, fetch: 1e9, other: 0 } };
      out.push("  -- from here the server cooperates and the user recovers --");
    }
    try {
      const r = step(s, ev, scope);
      s = r.s;
      const plan = describePlan(r.plan).map((line) => `      ${line}\n`).join("");
      out.push(`  ${describeEvent(ev)}\n${plan}${describeState(s)}`);
    } catch (e) {
      out.push(`  ${describeEvent(ev)}  -> throws: ${(e as Error).message}`);
      break;
    }
  }
  return out.join("\n");
}
