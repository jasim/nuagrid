// Rules module (properties; no actions): rules for an open editor that
// something other than the user closes or moves (sort, filter, page turn,
// refetch, collapse, regroup, host write or `removeRow`, server delete).
// Used by spec/edit-under-motion.ts; the reach* builders feed
// spec/reach/edit-under-motion.ts. Compares the edit kept from the previous
// state (extract/edit-close.ts) with what the data source received since
// and where the row is now.
// - editCloseOutcome: a grid-made close ends as the design says (stays
//   open if displayed; commits the reported value once if the row left the
//   view or a query ran; writes nothing if the grid's own remove took it).
// - editCommitsOnce: a close writes its cell at most once.
// - editorCloseKeepsFocusInGrid: when an editor that held focus closes,
//   focus stays in the grid.
// - editorFollowsRowThroughMotion: motion that keeps the row displayed
//   keeps the edit and its text.
// - groupCollapseHidesEditRow: collapsing the edit row's group closes the
//   edit and the group stays collapsed (judged from the DOM).
//
// Oracles: the expectations come from the documentation (runtime README) and
// the data source's own write log, not from the grid's report of its edits:
// the open edit is read through the public host API (the grid's own
// `editing` state, so the edit itself is the grid's), the writes from the
// source (`sourceWritesSince`), "held" from the source, "displayed" from the
// bridge's rows, a collapsed group from the DOM. A filter that rejects the
// reported value is the spec-local `matcherFor` (extract/sort-filter.ts).
// Consistency check, not a correctness check: `displayed` and `held` take
// the grid's own `levels()` rows and registered levels (no DOM row index
// exists for a row the window left out).
//
// Where the rules come from. Each restates the grid's documentation and
// nothing more (packages/grid/src/core/runtime/README.md, "Writes and
// drafts"):
//
// - An open edit belongs to a displayed cell of a shown level. When its row
//   stops being displayed, the runtime closes the edit when the new rows
//   arrive, and commits the value the editor last reported through
//   `CellEditorProps.setValue`, on every route: a collapse, a sort, filter,
//   page turn or refetch, a refresh, another client's delete brought in by
//   a fetch, a host query outside `level.data.query`. Only the grid's own
//   remove of the row or a row above it (`removeRow`, a draft discarded)
//   cancels it (`editFate`, the snapshot causal design; it used to cancel
//   an edit whose row a refresh dropped). An editor that never reported (a
//   select or lookup with no pick, number text the column cannot read:
//   owner question 14c) is cancelled. A commit of the value the edit opened
//   with writes nothing (owner ruling 28(c), U10, every commit route).
// - When an edit closes while focus is in the editor, focus returns to the
//   level's container.
// - A cursor move commits the edit it leaves before it lands (runtime.ts
//   `leaveCell`, the cursor manager's Move and ResolveMove).
// - A host write into the editor's own cell: owner ruling 28, judged by
//   `editorCommitAfterHostWrite` and `hostWriteKeepsOtherEditor`
//   (properties/host-api.ts), not here.
//
// The user's own Enter, Tab, Escape and clicks close edits as other rules
// describe (properties/data.ts, interaction.ts); these rules judge every
// other close: one the step's action made through the grid's API or the
// page, and one that lands later, in a `Wait` or typing step, when a
// pending load, removal or refetch is answered.
//
// What the rules compare: the edit as the reader saw it in the state before
// (its row, column, the value its editor reported, the value it opened
// with, its text) with what the data source received for that cell since
// (`sourceWritesSince`, src/host.ts) and where the row is now: still
// displayed, held by its level but not displayed, or gone from the level's
// source (extract/edit-close.ts). Whether a row is held is read from the
// source the fixture gave the level (`__nuagridHost.sourceValue`).
// A `removeRow` the host aimed at the edit's row, or at a row above it, is
// classed as a removal from the call alone, since the edit closes before the
// source answers.
//
// Runs in Bombadil's engine (plain ES2021, no DOM). Reads the `editClose`
// reader, `hostCalls` (extract/host.ts: the row a `removeRow` aimed at and
// the cell a host write landed on) and `lastAction`.
import { next, always, type Formula } from "@antithesishq/bombadil";
import { editClose, type EditClose, type EditPrev } from "../extract/edit-close.ts";
import { hostCalls, type HostSnapshot } from "../extract/host.ts";
import { actionLog } from "../extract/core.ts";
import { currentAction, type NormalAction } from "../lib/formulas.ts";
import { isFixtureActionName } from "../lib/action-names.ts";
import { GROUPED_SHAPES, PARENT_SHAPES } from "../../shared/scenario.ts";
import { paged, reached, shapeOf, slowRest, type Query } from "../lib/reach.ts";
import { COLUMN_KIND, numberTextLabel, sameValue, showsText } from "../lib/values.ts";
import type { JSON } from "@antithesishq/bombadil";

function cur(): EditClose {
  return (editClose.current as unknown as EditClose | null) || { ready: false, editor: null, prev: null, landed: [], refreshingBefore: [], focus: { kind: "body", path: null } };
}

function host(): HostSnapshot | null {
  return hostCalls.current as unknown as HostSnapshot | null;
}

/** Custom actions that are the user's own input (keys, clipboard, a date pick, the fixture's controls). */
const USER_CUSTOM = ["paste", "copy", "date:set", "editor:open-close", "roundtrip"];

/** The step's action is the user's own gesture: it may close an edit as other rules say. */
function userGesture(a: NormalAction): boolean {
  if (a.kind === "PressKey" || a.kind === "Click" || a.kind === "DoubleClick" || a.kind === "MouseDrag") return true;
  if (a.kind !== "Custom") return false;
  return a.name.indexOf("key:") === 0 || isFixtureActionName(a.name) || USER_CUSTOM.indexOf(a.name) >= 0;
}

function named(a: NormalAction, ...names: string[]): boolean {
  return a.kind === "Custom" && names.indexOf(a.name) >= 0;
}

/**
 * The step asked for a sort, filter or refetch through `data.query` of the
 * edit's level or a level above it: the root's filter (`anchor:filter`, or
 * the fixture's filter box without a click), sort (`anchor:sort`) or page
 * turn (`page:turn`: the page sets the page and refetches the root,
 * src/App.tsx `turnPage`), a host refetch (`host:refetch`, of the level its
 * call names) or `level:refetch` (of its path argument).
 */
function queryAction(a: NormalAction, p: EditPrev): boolean {
  if (a.kind !== "Custom") return false;
  if (named(a, "anchor:filter", "filter", "anchor:sort", "page:turn")) return true;
  if (a.name === "level:refetch") return atOrAbove([String(a.args[0] ?? "")], p);
  if (a.name !== "host:refetch") return false;
  const h = host();
  for (const c of (h && h.calls) || []) {
    if (c.call === "data.query.refetch" && c.outcome !== "miss" && c.path !== null && atOrAbove([c.path], p)) return true;
  }
  return false;
}

/** A host cursor command: a cursor move commits the edit it leaves. */
function cursorAction(a: NormalAction): boolean {
  return named(a, "host:cursor", "host:focus-row", "host:focus", "host:clear-cursor");
}

/**
 * The step's host calls include a `writeCell` on the kept edit's own cell
 * (owner ruling 28): that write is the host's, not the edit's, and it
 * reaches the source as a write to the cell.
 */
function hostWroteEditCell(p: EditPrev): boolean {
  const h = host();
  for (const c of (h && h.calls) || []) {
    if (c.call === "writeCell" && c.outcome !== "miss" && c.path === p.edit.path && c.rowId === p.edit.rowId && c.colId === p.edit.colId) return true;
  }
  return false;
}

/** The step's `host:remove-row` aimed at the edit's row or a row above it. */
function removedByHost(a: NormalAction, p: EditPrev): boolean {
  if (!named(a, "host:remove-row")) return false;
  const h = host();
  for (const c of (h && h.calls) || []) {
    if (c.call === "removeRow" && c.outcome === "ok" && c.rowId !== null && p.edit.ancestors.indexOf(c.rowId) >= 0) return true;
  }
  return false;
}

function isDataRow(rowId: string): boolean {
  return rowId.split("#")[1] === "data";
}

/**
 * A collapse of a group that holds the edit's row, without a blur:
 * `tree:toggle-no-blur` on one of the edit's group rows (its `ancestors`;
 * a group above a displayed row is expanded, so the toggle collapses it), or
 * `group:all(false)`. Returns the groups above the row that the action
 * collapsed (every one for `group:all(false)`), or null for any other
 * action. Bug 37: the collapse
 * hid the row, the edit committed, and the commit opened the group again.
 */
function groupCollapse(a: NormalAction, p: EditPrev): string[] | null {
  if (a.kind !== "Custom") return null;
  const groups = p.edit.ancestors.filter((id) => id.indexOf("#group#") >= 0);
  if (a.name === "group:all") return a.args[0] === false ? groups : null;
  const row = a.args[1];
  return a.name === "tree:toggle-no-blur" && typeof row === "string" && groups.indexOf(row) >= 0 ? [row] : null;
}

/** One of `paths` is the edit's level or a level above it. */
function atOrAbove(paths: string[], p: EditPrev): boolean {
  for (const path of paths) if (p.edit.path === path || p.edit.path.indexOf(path + ".") === 0) return true;
  return false;
}

/**
 * How the design says a close the grid made must end, or null when the step
 * is not judged: the edit is still open, it was on a draft or summary row,
 * the user's own gesture closed it, or the host wrote its own cell in the
 * step (ruling 28).
 *
 * - `displayed`: its row is still displayed after an action that asked the
 *   grid for something; the edit should not have closed.
 * - `commit`: its row left the view (held but not displayed, gone from its
 *   level's rows by a refresh, a filter, a page turn, a server delete
 *   another client made, or its level released because its parent row
 *   left), or the step asked for a sort, filter or refetch of its level or
 *   a level above it (`queryAction`); the editor's reported value is
 *   written.
 * - `cursor`: a host cursor command moved the cursor off it; it may commit.
 * - `removed`: the grid's own remove took its row or a row above it (the
 *   step's `removeRow` aimed at one of them); nothing is written.
 *
 * Changed with the build (audit summary, cause 3; U3, U4, E1): under the
 * snapshot causal design an edit whose row leaves the view is committed
 * unless the grid's own remove took the row (or a row above it), and the
 * edit is judged when the new rows arrive, on every route. This used to
 * class a refresh, a page turn or a load answered before the query that
 * took the row away as `removed`, expecting no write; and an edit whose
 * level was released as `cursor`.
 *
 * A group collapse that closes an edit on a row of the collapsed group
 * (`groupCollapse`) is judged as `commit` even when the row is displayed
 * after the step: the collapse hid the row, so the write is the documented
 * one; that the group stays collapsed is `groupCollapseHidesEditRow`'s.
 *
 * A close in a step whose action asked for nothing (a `Wait`, typing) while
 * its row is still displayed is judged as `displayed` only when the editor
 * held DOM focus in the state before: a select or lookup editor cancels a
 * task after focus leaves it (packages/grid/src/column-preset/editors/
 * cancel-on-blur.ts), so a blur in one step can close it in the next. An
 * open editor without focus is always such an editor: text, number and date
 * editors focus themselves on mount (editors/editor-focus.ts) and commit or
 * cancel on blur in the same step (TextEditor.tsx, DateEditor.tsx), so no
 * close is left unjudged that the grid could get wrong.
 */
type CloseKind = "displayed" | "commit" | "cursor" | "removed";

function closeKind(s: EditClose, a: NormalAction): CloseKind | null {
  const p = s.prev;
  if (!s.ready || !p || p.open || !isDataRow(p.edit.rowId)) return null;
  if (userGesture(a) || hostWroteEditCell(p)) return null;
  if (removedByHost(a, p)) return "removed";
  if (queryAction(a, p)) return "commit";
  if (cursorAction(a)) return "cursor";
  if (p.displayed) {
    if (groupCollapse(a, p) !== null) return "commit";
    return a.kind === "Custom" || p.edit.focusIn ? "displayed" : null;
  }
  return "commit";
}

/**
 * Whether a written value is the one the editor reported, and, for a text,
 * number or date editor, the text it showed (lib/values.ts `showsText`: the
 * same text, or the same number within the rounding the text shows). Number
 * text is judged by its hand label as `commitShowsTyped` does: text not
 * labelled a number gets no text claim.
 */
function carries(p: EditPrev, v: JSON): boolean {
  if (!p.edit.reported || !sameValue(v, p.edit.pending)) return false;
  const text = p.edit.text;
  if (text === null || (p.edit.input !== "text" && p.edit.input !== "date" && p.edit.input !== "number")) return true;
  const kind = COLUMN_KIND[p.edit.colId] || "";
  if ((kind === "number" || kind === "currency") && numberTextLabel(text) !== "number") return true;
  if (v === null || v === "") return text.trim() === "";
  return showsText(kind, String(v), text, p.edit.colId);
}

function blank(v: JSON): boolean {
  return v === null || v === "";
}

/**
 * A commit's writes: none when the editor never reported, none when it
 * reported the value the edit opened with (owner ruling 28(c), U10,
 * restated here from the runtime README: equal, or both empty; written out,
 * not imported from the grid's `sameCellValue`), else exactly one carrying
 * the reported value. With a commit out at the adapter (`queued`) the write
 * may still wait its turn (one commit at a time per data source), so none
 * yet is accepted then: that it arrives is `writesSettle`'s and the
 * server-truth rules'.
 */
function committedAsDocumented(p: EditPrev): boolean {
  if (!p.edit.reported) return p.writes.length === 0;
  const unchanged = sameValue(p.edit.pending, p.edit.startValue) || (blank(p.edit.pending) && blank(p.edit.startValue));
  if (unchanged) return p.writes.length === 0;
  if (p.writes.length === 0 && p.queued) return true;
  return p.writes.length === 1 && carries(p, p.writes[0]!);
}

/**
 * @rule An editor the grid closes, rather than the user, ends as the design
 *   says: it stays open while its row is displayed; it writes its reported
 *   value once when its row leaves the view, or when a sort, filter or
 *   refetch of its level is asked for; it writes nothing when the grid's
 *   own remove took its row or a row above it.
 * @why Typed text lost by a sort, collapse, refetch or another client's
 *   change, or written into a row the user deleted, is data the user cannot
 *   see go wrong.
 *
 * Transition, read from the edit the reader kept from the state before
 * (extract/edit-close.ts) and the step's action. On the state where an edit
 * on a data row closed, unless the user's own gesture (a key, a click, a
 * paste, a date pick) closed it or the host wrote its own cell in the step
 * (ruling 28):
 * - its row is still displayed and the step's action asked the grid for
 *   something (a custom action that is not a cursor command or a query of
 *   its level): fails, the editor should still be open;
 * - the step asked for a sort, filter or refetch (a page turn included) of
 *   its level or a level above it, or its row left the view in any other
 *   way than the grid's own remove (hidden by a collapse, dropped by a
 *   refresh, a filter, a page turn or a server delete, its level released):
 *   when the editor never reported a value, nothing was written to the
 *   cell; nothing either when it reported the value the edit opened with
 *   (ruling 28(c), U10); else exactly one write carrying the reported value
 *   (and the text shown, for text, number and date editors), or none yet
 *   while a commit is out at the adapter;
 * - a host cursor command moved the cursor: at most one write, carrying the
 *   reported value;
 * - the step's `removeRow` aimed at its row or a row above it: nothing was
 *   written to the cell.
 * A close that lands in a `Wait` or typing step (a load, removal or
 * refetch answered) is judged the same way, except that a close there with
 * the row still displayed is judged only when the editor held focus (a
 * select or lookup editor that lost focus cancels a task later). A paged
 * REST sort, page turn or refetch that takes the row off the page is a
 * query step, judged as a commit (phase 13 owner ruling 2; it used to
 * cancel the typed text, and the rule accepted that).
 *
 * A collapse of the edit's group is judged on its write only; whether the
 * group stays collapsed is `groupCollapseHidesEditRow`'s.
 */
export const editCloseOutcome = always(() => {
  const s = cur();
  const kind = closeKind(s, currentAction());
  if (kind === null) return true;
  const p = s.prev!;
  switch (kind) {
    case "displayed":
      return false;
    case "removed":
      return p.writes.length === 0;
    case "commit":
      return committedAsDocumented(p);
    case "cursor":
      return p.writes.length === 0 || (p.writes.length === 1 && carries(p, p.writes[0]!));
  }
  return true;
});

/**
 * @rule Closing an edit writes its cell at most once.
 * @why A second write of the same commit (a nested pass committing again)
 *   doubles a save, can reorder with the user's next edit, and on a server
 *   is a second request the user never made.
 *
 * Strict, read from the kept edit: on the state where an edit closed,
 * whatever closed it, the data source received at most one write for its
 * cell since the state before. A host write to that cell in the step is
 * the host's own write, so such a step is not judged.
 */
export const editCommitsOnce = always(() => {
  const s = cur();
  const p = s.prev;
  if (!s.ready || !p || p.open || hostWroteEditCell(p)) return true;
  return p.writes.length <= 1;
});

/**
 * @rule When the grid closes an editor that held focus, focus stays in the
 *   grid, never on the page body.
 * @why Focus dropped to the body makes the next key do nothing; the user
 *   was typing and loses their place without a sign.
 *
 * Transition: on the state where an edit that held DOM focus (in the state
 * before) closed, unless the user's own gesture closed it, focus is on a
 * grid level root, in an editor or in an open popup. The actions judged here
 * do not move focus themselves: a host call, a page-side change, a page turn
 * by `click()` without a press, a collapse without a press, or a load
 * answered while the user waits.
 */
export const editorCloseKeepsFocusInGrid = always(() => {
  const s = cur();
  const p = s.prev;
  if (!s.ready || !p || p.open || !p.edit.focusIn || userGesture(currentAction())) return true;
  return s.focus.kind === "grid" || s.focus.kind === "editor" || s.focus.kind === "popover";
});

/**
 * Actions that reorder, regroup or reload rows without asking to close
 * anything. A refetch counts only when it is of a level the edit is not in
 * or under (`queryAction`): a sort or refetch of the edit's level commits it.
 */
const MOTION = ["group:set", "host:refetch", "level:refetch", "host:remove-row", "server:delete"];

/**
 * @rule A regroup, a refetch of another level, or a removal of another row
 *   that leaves the editor's row displayed leaves the editor open on that
 *   row and column, with the same text.
 * @why The user is mid-sentence; rows moving around them must not take the
 *   text or move the editor to another cell.
 *
 * Transition, read from the kept edit: after `group:set`, `server:delete`,
 * a `host:refetch` or `level:refetch` of a level that is not the edit's or
 * above it, or a `host:remove-row` that did not aim at the edit's row or a
 * row above it, and after a `Wait`
 * in which a level at or above the edit's level went from refreshing to
 * ready (a REST sort, refetch or page answered) while the editor held focus
 * (a select or lookup editor that lost focus cancels a task later,
 * cancel-on-blur.ts), when the edit's row is
 * displayed: the same edit is open, on the same row key and column, and its
 * editor shows the same text.
 */
export const editorFollowsRowThroughMotion = always(() => {
  const s = cur();
  const p = s.prev;
  if (!s.ready || !p || !p.displayed || !isDataRow(p.edit.rowId)) return true;
  const a = currentAction();
  const motion = (a.kind === "Custom" && MOTION.indexOf(a.name) >= 0 && !removedByHost(a, p) && !queryAction(a, p)) ||
    (a.kind === "Wait" && p.edit.focusIn && atOrAbove(s.landed, p));
  if (!motion) return true;
  return p.open && p.rowKeyNow === p.edit.rowKey && p.colIdNow === p.edit.colId && p.textNow === p.edit.text;
});

/**
 * @rule A collapse of row groups that closes an open edit stays: the groups
 *   it collapsed above the edit's row stay collapsed.
 * @why A collapse the grid undoes because an edit was open leaves the user's
 *   click without effect and the group's rows still on screen.
 * @bug 37 (fixed by the commit "grid: cursor rules hold when one change sets off another")
 *
 * Transition, read from the kept edit: on the state where an edit on a data
 * row closed after a collapse of a group that holds the row, without a blur
 * (`tree:toggle-no-blur` on one of its group rows, or `group:all(false)`),
 * the collapsed group (for `group:all(false)`, every group the row was
 * under) is not expanded. The row itself can be displayed after the step:
 * a commit that moves it to another group opens the groups it entered
 * (runtime README, "Displayed rows"). `editCloseOutcome` judges the commit's write
 * (and fails a collapse of another group that closed the edit, as
 * `displayed`). A real chevron click closes the edit too, but it is the
 * user's gesture, which these rules leave to others, so only the two custom
 * actions are judged here.
 */
export const groupCollapseHidesEditRow = always(() => {
  const s = cur();
  const p = s.prev;
  if (!s.ready || !p || p.open || !isDataRow(p.edit.rowId)) return true;
  const collapsed = groupCollapse(currentAction(), p);
  if (collapsed === null) return true;
  return collapsed.every((group) => p.groupsOpenNow.indexOf(group) < 0);
});

// ---------------------------------------------------------------------------
// Reach: evidence that the cases above came up (lib/reach.ts).

/** Shapes where rows can hide: under a row's open children, or in a shape's groups (`groupBy`). */
const COLLAPSING_SHAPES: readonly string[] = [...PARENT_SHAPES, ...GROUPED_SHAPES];

function collapsing(x: Query): boolean {
  return COLLAPSING_SHAPES.indexOf(shapeOf(x)) >= 0;
}

/** On shapes where rows can hide, the grid closed an edit whose row was held but not displayed. */
export function reachEditClosedHeld(): Formula {
  return reached(collapsing, () => {
    const s = cur();
    return closeKind(s, currentAction()) === "commit" && !!s.prev && !s.prev.displayed && s.prev.held;
  });
}

/** Paged REST: a sort, page turn or refetch of the edit's level took its row off the page, and the edit was judged a commit. */
export function reachQueryCommitOffPage(): Formula {
  return reached(paged, () => {
    const s = cur();
    const p = s.prev;
    return closeKind(s, currentAction()) === "commit" && !!p && !p.held && !named(currentAction(), "anchor:filter", "filter");
  });
}

/** A host cursor command moved the cursor off an open edit (`closeKind` `cursor`: the close is judged to write at most the reported value). */
export function reachEditClosedByCursor(): Formula {
  return reached(() => true, () => {
    const a = currentAction();
    return cursorAction(a) && closeKind(cur(), a) === "cursor";
  });
}

/**
 * `editorFollowsRowThroughMotion` judged a motion step (a regroup, a refetch
 * of another level, a removal of another row or a server delete) whose
 * editor row stayed displayed, and it passed: the edit stayed open on its
 * row. This is the evidence for the "kept open" case; no reach can show
 * `closeKind`'s `displayed` branch passing, since that branch is reached only
 * when an edit closed.
 */
export function reachEditKeptThroughMotion(): Formula {
  return reached(() => true, () => {
    const s = cur();
    const p = s.prev;
    const a = currentAction();
    return s.ready && !!p && p.open && p.displayed && isDataRow(p.edit.rowId) && a.kind === "Custom" && MOTION.indexOf(a.name) >= 0 && !removedByHost(a, p) && !queryAction(a, p);
  });
}

/** The grid closed an edit whose row left the source (or the host removed it). */
export function reachEditClosedRemoved(): Formula {
  return reached(() => true, () => closeKind(cur(), currentAction()) === "removed");
}

/** Slow REST: an editor was open in a state where a level went from refreshing to ready. */
export function reachEditUnderRestLoad(): Formula {
  return reached(slowRest, () => {
    const s = cur();
    return s.ready && s.editor !== null && s.landed.length > 0;
  });
}

/** Enter, Tab or Shift+Tab committed an edit on a column the sort or filter reads, and its row moved or left the display. */
export function reachEditCommitMovesRow(): Formula {
  return reached(() => true, () => {
    const s = cur();
    const p = s.prev;
    const a = currentAction();
    const key = (a.kind === "PressKey" && (a.code === 13 || a.code === 9)) || named(a, "key:Shift+Tab");
    return key && !!p && !p.open && p.edit.moving && p.indexNow !== p.edit.index;
  });
}

/** Cumulative dispatches of custom action `name` that found their target. */
function hits(name: string): number {
  const l = actionLog.current as unknown as { hits?: Record<string, number> } | null;
  return (l && l.hits && l.hits[name]) || 0;
}

/** `name` (with first argument `arg`, when given) ran while an editor was open and found its target. */
function landedWithEditor(expected: (x: Query) => boolean, name: string, arg?: (a: JSON) => boolean): Formula {
  return reached(expected, () => {
    const before = hits(name);
    const open = cur().editor !== null;
    return next(() => {
      const a = currentAction();
      return open && a.kind === "Custom" && a.name === name && (!arg || arg(a.args[0] ?? null)) && hits(name) > before;
    });
  });
}

/** `host:remove-row` aimed at the editor's row while it was open. */
export function reachHostRemoveEditor(): Formula {
  return landedWithEditor(() => true, "host:remove-row", (r) => r === "editor-row");
}

/** REST: `server:delete` of the editor's row while it was open. */
export function reachServerDeleteEditor(): Formula {
  return landedWithEditor((x) => x.source === "rest", "server:delete", (t) => !!t && typeof t === "object" && (t as Record<string, JSON>).role === "editor");
}

/** A host sort of the root level while an editor was open. */
export function reachSortWithEditor(): Formula {
  return landedWithEditor(() => true, "anchor:sort");
}

/** A host filter of the root level while an editor was open. */
export function reachFilterWithEditor(): Formula {
  return landedWithEditor(() => true, "anchor:filter");
}

/**
 * REST: a host refetch (the root or the cursor's level) while an editor was
 * open. The in-memory source has no `query.refetch` (its levels' `data.query`
 * holds sort, filter and group only), so `host:refetch` is a miss there.
 */
export function reachHostRefetchWithEditor(): Formula {
  return landedWithEditor((x) => x.source === "rest", "host:refetch");
}

/** REST: the refetch of a level a server change had not reached yet, while an editor was open. */
export function reachLevelRefetchWithEditor(): Formula {
  return landedWithEditor((x) => x.source === "rest", "level:refetch");
}

/** A host write into the editor's row (another cell, or its own) while it was open. */
export function reachHostWriteWithEditor(): Formula {
  return landedWithEditor(() => true, "host:write", (r) => r === "editor-row");
}

/** Paged REST: a page turn that keeps focus while an editor was open. */
export function reachPageWithEditor(): Formula {
  return landedWithEditor(paged, "page:turn");
}

/** A collapse that does not blur: a chevron `click()`, a host collapse, or collapse-all of rows or groups. */
function collapseAction(a: NormalAction): boolean {
  if (named(a, "tree:toggle-no-blur", "host:collapse")) return true;
  if (a.kind !== "Custom") return false;
  return (a.name === "host:expansion-all" && a.args[0] === "collapseAll") || (a.name === "group:all" && a.args[0] === false);
}

/** On shapes with tree rows, child levels or groups: a collapse without a blur while an editor was open, and the editor closed. */
export function reachCollapseWithEditor(): Formula {
  return reached(collapsing, () => {
    const s = cur();
    return collapseAction(currentAction()) && !!s.prev && !s.prev.open;
  });
}

/** Grouped: a regroup while an editor was open. */
export function reachRegroupWithEditor(): Formula {
  return landedWithEditor((x) => x.shape === "grouped", "group:set");
}
