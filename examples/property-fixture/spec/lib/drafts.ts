// Actions that reach the draft rows (`drafts=1`), for spec/drafts.ts:
//
// - `draftEnter`: puts the cell cursor on a level's draft row the way a user
//   does, by a press on the last row's `name` cell and ArrowDown (the grid
//   adds the draft when the cursor moves past the last row).
// - `draftCellClicks`: real `Click`s on rendered draft cells.
// - `draftCommit`: the host's `level(path).drafts.commit(rowKey)` on every
//   draft, in any level state.
// - `draftSetCell`: the host's `level(path).drafts.setCell(...)` with fixed
//   values. It logs whether the data source held an insert for the draft at
//   the call, the level's status and the answer (for `draftHostWriteAnswer`
//   and `draftHostWriteNeverThrows`), and enters a written value in the
//   reader's ledger (extract/drafts.ts).
// - `levelRefetch`: the host's `data.query.refetch()` on a level, so drafts
//   are committed while a refetch is in flight (REST source).
//
// Host calls go through `window.__nuagridFixture` (src/commands.ts on the
// test page). Generators run in Boa; handlers in the page.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { drafts, enter, pageDraftState, type Drafts } from "../extract/drafts.ts";
import { currentRuntimeId } from "../extract/lifecycle.ts";
import { customAction } from "./custom.ts";
import { LEVEL_REFETCH } from "./action-names.ts";
import { SEL, cellsOfRow, levelRoots, pathOf, rowsOfLevel, testIdFingerprint } from "./dom.ts";

type Gen = ActionGenerator<ActionTemplate>;

type FixtureCommands = {
  commitDraft(path: string, rowKey: string): string;
  setDraftCell(path: string, rowKey: string, colId: string, value: unknown): string;
  refetch(path: string): string;
};

type BridgeLevels = { levels(): Array<{ path: string; status: string; rows: Array<{ id: string }> }> };

function commands(window: Window): FixtureCommands | null {
  return (window as unknown as { __nuagridFixture?: FixtureCommands }).__nuagridFixture ?? null;
}

/** Fixed host values per column: one that fills the cell, one that clears it. */
export const DRAFT_VALUES: Array<[string, JSON_]> = [
  ["name", "draft row"],
  ["name", ""],
  ["qty", 7],
  ["price", 1250],
  ["done", true],
];
type JSON_ = string | number | boolean | null;

function d(): Drafts | null {
  return drafts.current as unknown as Drafts | null;
}

// ---------------------------------------------------------------------------

const enterDraft = customAction("draft:enter", (document, window, path: string) => {
  const root = levelRoots(document).find((r) => pathOf(r) === path);
  if (!root) return false;
  const list = rowsOfLevel(root);
  const last = list[list.length - 1];
  if (!last) return false;
  const cell = cellsOfRow(last).find((c) => c.getAttribute("data-col-id") === "name");
  if (!cell) return false;
  const ME = (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;
  const KE = (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
  const r = cell.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  cell.dispatchEvent(new ME("mousedown", { ...at, buttons: 1 }));
  cell.dispatchEvent(new ME("mouseup", { ...at, buttons: 0 }));
  cell.dispatchEvent(new ME("click", { ...at, buttons: 0 }));
  const target = document.activeElement && document.activeElement.matches(SEL.root) ? document.activeElement : root;
  target.dispatchEvent(new KE("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true, cancelable: true }));
  return true;
});

/** `draft:enter` on each rendered level whose last row is a data row. */
export const draftEnter: Gen = actions(() => {
  const x = d();
  return x && x.on ? x.enter.map((path) => enterDraft(path)) : [];
});

/** Real `Click`s on rendered draft cells (testId `draft-cell:<path>:<colId>`). */
export const draftCellClicks: Gen = actions(() => {
  const x = d();
  if (!x) return [];
  return x.points.map((line) => {
    const f = line.split("\t");
    return { Click: { fingerprint: testIdFingerprint("div", "gridcell", "draft-cell:" + f[2] + ":" + f[4]), point: { x: Number(f[0]), y: Number(f[1]) } } };
  });
});

// ---------------------------------------------------------------------------

export const commitDraft = customAction("draft:commit", (_document, window, path: string, key: string) => {
  const c = commands(window);
  if (!c) return false;
  return c.commitDraft(path, key) === "started";
});

/**
 * `draft:commit` on every draft the grid holds, in any level state: blank
 * drafts and levels that are not ready included, where the grid refuses the
 * commit (a refused commit leaves the draft savable, bug 25).
 */
export const draftCommit: Gen = actions(() => {
  const x = d();
  if (!x) return [];
  const out: ActionTemplate[] = [];
  for (const path of Object.keys(x.levels)) {
    for (const row of x.levels[path].drafts) out.push(commitDraft(path, row.k));
  }
  return out;
});

const setDraftCell = customAction("draft:set-cell", (_document, window, path: string, key: string, colId: string, value: JSON_) => {
  const c = commands(window);
  const bridge = (window as unknown as { __nuagridDebug?: BridgeLevels }).__nuagridDebug;
  const inserts = window.__nuagridFixtureInserts;
  if (!c || !bridge || !inserts) return false;
  const level = bridge.levels().find((l) => l.path === path);
  if (!level || !level.rows.some((r) => r.id === path + "#phantom#" + key)) return false;
  // Whether the data source holds an insert for this draft right now: the
  // ground truth of "saving", taken from the source, not the grid.
  const runtime = currentRuntimeId(window);
  const pending = inserts.all().some((r) => r.runtime === runtime && r.path === path && r.rowKey === key && r.status === "pending");
  const result = c.setDraftCell(path, key, colId, value);
  const page = pageDraftState(window);
  if (result === "true") enter(page, path, key, colId, value, true);
  if (page.hostWrites.length < 20) page.hostWrites.push({ path, key, pending, level: level.status, result });
  return true;
});

/** `draft:set-cell` with each fixed value on every draft. */
export const draftSetCell: Gen = actions(() => {
  const x = d();
  if (!x) return [];
  const out: ActionTemplate[] = [];
  for (const path of Object.keys(x.levels)) {
    for (const row of x.levels[path].drafts) {
      for (const [colId, value] of DRAFT_VALUES) out.push(setDraftCell(path, row.k, colId, value));
    }
  }
  return out;
});

/** `level:refetch`: the host's `data.query.refetch()` on the level at `path`. */
export const refetchLevel = customAction(LEVEL_REFETCH, (_document, window, path: string) => {
  const c = commands(window);
  if (!c) return false;
  return c.refetch(path) === "started";
});

/** `level:refetch` on every ready or refreshing level (REST source only). */
export const levelRefetch: Gen = actions(() => {
  const x = d();
  if (!x || x.source !== "rest") return [];
  return Object.keys(x.levels)
    .filter((path) => x.levels[path].status === "ready")
    .map((path) => refetchLevel(path));
});
