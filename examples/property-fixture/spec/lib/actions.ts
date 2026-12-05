// Shared action generators: one small named generator per gesture, and
// `defaultActions`, one `weighted([...])` over all of them, used by
// checkpoint.ts.
//
// Each runnable spec exports exactly one `weighted([...])` built from the
// named generators, because separately exported generators all get the same
// weight. Weights are integers from 0 to
// 65535; keep Reload, the mount toggle and SetViewport one to two orders of
// magnitude below keys.
//
// Every generator offers only actions valid in the current state; an empty
// branch counts as weight zero. `wait` is unconditional so the composed tree
// is never empty (an empty tree ends the run with exit 1).
//
// Generators run in Bombadil's Boa engine and read extractor cells; custom
// action handlers run in the page. Keep the Boa side plain ES2021.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { cursor, editor, focus, levelStatus, rows, targets } from "../extract/core.ts";
import { customAction, nextFrame } from "./custom.ts";
import { FIXTURE_FILTER, FOCUS_CLICK_MOUNT_TOGGLE, modCellClickName, TOGGLE_NO_BLUR } from "./action-names.ts";
import { CHORDS, DIGIT_CODES, LETTER_CODES, chord, press, type PlainKey } from "./keys.ts";
import { SEL, levelRoots, pathOf, rowsOfLevel, testIdFingerprint } from "./dom.ts";
import pasteTexts from "./paste-texts.json";
import filterTerms from "./filter-terms.json";
import typedValues from "./typed-values.json";

type Gen = ActionGenerator<ActionTemplate>;

// ---------------------------------------------------------------------------
// Cell readers (Boa side). Each tolerates the "not ready" value.

export type Target = { testId: string; x: number; y: number; path: string; rowId: string | null; colId: string | null };
type Targets = {
  /** "x\ty\tpath\trowId\tcolId" per sampled cell (extract/core.ts). */
  cells: string[];
  area: { x: [number, number]; y: [number, number] } | null;
  controls: Target[];
  resize: Target[];
  headers: Array<Target & { sortable: boolean }>;
  fixture: Array<{ testId: string; x: number; y: number }>;
};

function t(): Targets {
  return targets.current as unknown as Targets;
}

/** The sampled data cells, as targets with testId `cell:<path>:<colId>`. */
export function cellTargets(): Target[] {
  return (t().cells || []).map((line) => {
    const f = line.split("\t");
    return {
      testId: "cell:" + f[2] + ":" + f[4], x: Number(f[0]), y: Number(f[1]),
      path: f[2], rowId: f[3] || null, colId: f[4] || null,
    };
  });
}

function focusKind(): string {
  const f = focus.current as { kind?: string } | null;
  return (f && f.kind) || "body";
}

function editorKind(): string | null {
  const e = editor.current as { kind?: string | null } | null;
  return (e && e.kind) || null;
}

/** A cell cursor (status `focus`) exists in the level that has DOM focus. */
function cellCursorInFocusedLevel(): boolean {
  const f = focus.current as { kind?: string; path?: string | null } | null;
  const c = cursor.current as { cells?: Array<{ path: string; status: string | null }> } | null;
  if (!f || f.kind !== "grid" || !c || !c.cells) return false;
  return c.cells.some((x) => x.path === f.path && x.status === "focus");
}

/** A level is loading (its status band says so) or refreshing (a refetch, or a REST sort or filter, in flight). */
export function levelLoading(): boolean {
  const ls = levelStatus.current as Record<string, { band: string | null; refreshing: boolean }> | null;
  if (ls) {
    for (const k of Object.keys(ls)) {
      if (ls[k].band === "loading" || ls[k].refreshing) return true;
    }
  }
  return false;
}

function busy(): boolean {
  if (levelLoading()) return true;
  const r = rows.current as Record<string, { pendingWrites?: number }> | null;
  if (r) {
    for (const k of Object.keys(r)) {
      if ((r[k].pendingWrites || 0) > 0) return true;
    }
  }
  return false;
}

function click(testId: string, role: string | null, x: number, y: number): ActionTemplate {
  return { Click: { fingerprint: testIdFingerprint("div", role, testId), point: { x, y } } };
}

// ---------------------------------------------------------------------------
// Waiting

/** `Wait`, unconditional. Keeps the tree from ever being empty. */
export const wait: Gen = actions(() => ["Wait"]);

/**
 * `Wait` while a level is loading or refreshing or a write is pending.
 * Custom actions do not wait for loading, so this is how a run lets the
 * work finish and sees the states that follow.
 */
export const waitWhileBusy: Gen = actions(() => (busy() ? ["Wait"] : []));

// ---------------------------------------------------------------------------
// Keys

const PLAIN: PlainKey[] = [
  "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Enter", "Tab", "Escape",
  "Home", "End", "PageUp", "PageDown", "Delete", "Backspace", "Space",
];

/** Unmodified named keys, when focus is in a grid root or an editor. */
export const plainKeys: Gen = actions(() => {
  const k = focusKind();
  return k === "grid" || k === "editor" ? PLAIN.map((name) => press(name)) : [];
});

/**
 * Letters and digits as trusted `PressKey`s on a grid root with a cell
 * cursor: starts an edit seeded with the character.
 */
export const typeToEdit: Gen = actions(() =>
  cellCursorInFocusedLevel() ? LETTER_CODES.concat(DIGIT_CODES).map((code) => press(code)) : [],
);

/**
 * Text into an open editor: `TypeText` for text, number, multi-line and
 * combobox inputs; `PressKey` digits for date inputs, since `TypeText`
 * does not change a date input. Select and
 * lookup are driven on from there by `plainKeys` (arrows, Enter).
 *
 * The number editor is a plain text input with no marker in the DOM, so a
 * text input gets both the text and the number generator.
 * `typeInEditorByColumn` tells them apart by the edited column's kind.
 */
export const typeInEditor: Gen = actions(() => (focusKind() === "editor" ? typingFor(editorKind(), null) : []));

export type ColumnKind = "text" | "number" | "date" | "select" | "lookup" | "multiline";

/** `typeInEditor` with the column kind looked up by the edited column's id. */
export function typeInEditorByColumn(kinds: Record<string, ColumnKind>): Gen {
  return actions(() => {
    if (focusKind() !== "editor") return [];
    const e = editor.current as { colId?: string | null } | null;
    const colId = e && e.colId;
    return typingFor(editorKind(), colId ? kinds[colId] || null : null);
  });
}

function typingFor(inputKind: string | null, columnKind: ColumnKind | null): ActionTemplate[] {
  const text: ActionTemplate = { TypeText: { text: typedValues.text } };
  const number: ActionTemplate = { TypeText: { text: typedValues.number } };
  if (inputKind === "date") return DIGIT_CODES.map((code) => press(code));
  if (inputKind === "combobox") return [{ TypeText: { text: typedValues.combobox } }];
  if (inputKind === "number" || columnKind === "number") return [number];
  if (inputKind === "multiline") return [text];
  if (inputKind === "text") return columnKind === "text" ? [text] : [text, number];
  return [];
}

/** Modified keys as `key:<chord>` custom actions, where the grid acts on them. */
export const chords: Gen = actions(() => {
  const k = focusKind();
  if (k !== "grid" && k !== "editor") return [];
  const multiline = editorKind() === "multiline";
  return CHORDS.filter((c) =>
    c.where === "any" || c.where === k && (c.where !== "editor" || multiline),
  ).map((c) => chord(c.name));
});

// ---------------------------------------------------------------------------
// Clipboard

/**
 * `paste(text)`: a `ClipboardEvent("paste")` with a `DataTransfer` holding
 * `text/plain`, dispatched on the focused level root. The grid acts only when
 * the event's target is the root itself.
 */
export const pasteText = customAction("paste", (document, window, text: string) => {
  const root = document.activeElement;
  if (!root || !root.matches(SEL.root)) return false;
  const DT = (window as unknown as { DataTransfer: typeof DataTransfer }).DataTransfer;
  const CE = (window as unknown as { ClipboardEvent: typeof ClipboardEvent }).ClipboardEvent;
  const data = new DT();
  data.setData("text/plain", text);
  root.dispatchEvent(new CE("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  return true;
});

/** `copy`, dispatched on the focused level root; the copied text is read through the debug bridge's `lastCopy`. */
export const copyRange = customAction("copy", (document, window) => {
  const root = document.activeElement;
  if (!root || !root.matches(SEL.root)) return false;
  const DT = (window as unknown as { DataTransfer: typeof DataTransfer }).DataTransfer;
  const CE = (window as unknown as { ClipboardEvent: typeof ClipboardEvent }).ClipboardEvent;
  root.dispatchEvent(new CE("copy", { clipboardData: new DT(), bubbles: true, cancelable: true }));
  return true;
});

/** One paste template per fixed text, in cell-grid presets with focus on a root. */
export const paste: Gen = actions(() =>
  cellCursorInFocusedLevel() ? pasteTexts.texts.map((text) => pasteText(text)) : [],
);

export const copy: Gen = actions(() => (cellCursorInFocusedLevel() ? [copyRange()] : []));

// ---------------------------------------------------------------------------
// Clicks. Each gets a synthetic testId by gesture and column, which checks
// the replay and groups clicks for `--swarm`.

/**
 * `Click` on the cursor cell, its neighbours and every k-th visible data
 * cell (testId `cell:<path>:<colId>`), plus one low-weight click anywhere in
 * the body rectangle (testId `cell-area`).
 */
export const cellClicks: Gen = weighted([
  [20, actions(() => cellTargets().map((c) => click(c.testId, "gridcell", c.x, c.y)))],
  [1, actions(() => {
    const a = t().area;
    return a ? [{ Click: { fingerprint: testIdFingerprint("div", null, "cell-area"), point: { x: a.x, y: a.y } } }] : [];
  })],
]);

/** `DoubleClick` on the same cell targets: one press with `clickCount: 2`. */
export const cellDoubleClicks: Gen = actions(() =>
  cellTargets().map((c) => ({ DoubleClick: { fingerprint: testIdFingerprint("div", "gridcell", c.testId), point: { x: c.x, y: c.y } } })),
);

/**
 * `Click` on tree and expand chevrons, row header controls, row-selection
 * checkboxes, Retry, and header labels (testIds `tree-toggle`,
 * `expand-toggle`, `row-header`, `row-select`, `retry`, `header:<colId>`).
 */
export const controlClicks: Gen = actions(() => {
  const x = t();
  return x.controls.map((c) => click(c.testId, null, c.x, c.y))
    .concat(x.headers.map((h) => click(h.testId, "columnheader", h.x, h.y)));
});

function findHeader(document: Document, path: string, colId: string): HTMLElement | null {
  for (const root of levelRoots(document)) {
    if (pathOf(root) !== path) continue;
    for (const h of Array.from(root.querySelectorAll<HTMLElement>(SEL.headerCell))) {
      if (h.closest(SEL.root) === root && h.getAttribute("data-col-id") === colId) return h;
    }
  }
  return null;
}

/** The data cell `colId` of row `rowId` in level `path`, or null. */
export function findCell(document: Document, path: string, rowId: string, colId: string): HTMLElement | null {
  for (const root of levelRoots(document)) {
    if (pathOf(root) !== path) continue;
    for (const row of rowsOfLevel(root)) {
      if (row.getAttribute("data-row-id") !== rowId) continue;
      for (const c of Array.from(row.querySelectorAll<HTMLElement>(SEL.cell))) {
        if (c.closest(SEL.row) === row && c.getAttribute("data-col-id") === colId) return c;
      }
    }
  }
  return null;
}

function findInRow(document: Document, path: string, rowId: string, selector: string): HTMLElement | null {
  for (const root of levelRoots(document)) {
    if (pathOf(root) !== path) continue;
    for (const row of rowsOfLevel(root)) {
      if (row.getAttribute("data-row-id") === rowId) return row.querySelector<HTMLElement>(selector);
    }
  }
  return null;
}

type Mods = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };
const MODS: Record<string, Mods> = {
  shift: { shiftKey: true, ctrlKey: false, metaKey: false },
  ctrl: { shiftKey: false, ctrlKey: true, metaKey: false },
  meta: { shiftKey: false, ctrlKey: false, metaKey: true },
};

function mouse(window: Window, el: Element, type: string, mods: Mods): void {
  const ME = (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new ME(type, {
    bubbles: true, cancelable: true, button: 0, buttons: type === "mousedown" ? 1 : 0,
    clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, ...mods,
  }));
}

/**
 * Shift+click on a sortable header, to add a sort column.
 * Bombadil's `Click` has no modifier field.
 */
export const shiftClickHeader = customAction("click:shift-header", (document, window, path: string, colId: string) => {
  const h = findHeader(document, path, colId);
  if (!h) return false;
  mouse(window, h.querySelector('[data-grid-part="header-label"]') ?? h, "click", MODS.shift);
  return true;
});

export const headerShiftClick: Gen = actions(() =>
  t().headers.filter((h) => h.sortable).map((h) => shiftClickHeader(h.path, h.colId ?? "")),
);

// Modified clicks on data cells: mousedown then click, because the cell
// reacts on mouse down (GridDataCell.tsx). One action per modifier, so swarm
// can switch them separately. The specs use Shift; Ctrl and Meta are here
// for rules about modified clicks.
const modCellClick: Record<string, (path: string, rowId: string, colId: string) => ActionTemplate> = {};
for (const m of Object.keys(MODS)) {
  modCellClick[m] = customAction(modCellClickName(m), (document, window, path: string, rowId: string, colId: string) => {
    const c = findCell(document, path, rowId, colId);
    if (!c) return false;
    mouse(window, c, "mousedown", MODS[m]);
    mouse(window, c, "mouseup", MODS[m]);
    mouse(window, c, "click", MODS[m]);
    return true;
  });
}

/**
 * `click:<mod>-cell` on the sampled data cells; `mods` picks which
 * modifiers, `keep` (when given) which cells.
 */
export function modifiedCellClicks(mods: Array<"shift" | "ctrl" | "meta">, keep?: (c: Target) => boolean): Gen {
  return actions(() => {
    const out: ActionTemplate[] = [];
    for (const c of cellTargets()) {
      if (!c.rowId || !c.colId) continue;
      if (keep && !keep(c)) continue;
      for (const m of mods) out.push(modCellClick[m](c.path, c.rowId, c.colId));
    }
    return out;
  });
}

/** Shift+click on data cells. */
export const cellShiftClick: Gen = modifiedCellClicks(["shift"]);

// Modified clicks on row header controls.
const modRowHeaderClick: Record<string, (path: string, rowId: string) => ActionTemplate> = {};
for (const m of Object.keys(MODS)) {
  modRowHeaderClick[m] = customAction("click:" + m + "-row-header", (document, window, path: string, rowId: string) => {
    const b = findInRow(document, path, rowId, SEL.rowHeaderControl);
    if (!b) return false;
    mouse(window, b, "mousedown", MODS[m]);
    mouse(window, b, "mouseup", MODS[m]);
    mouse(window, b, "click", MODS[m]);
    return true;
  });
}

export function modifiedRowHeaderClicks(mods: Array<"shift" | "ctrl" | "meta">): Gen {
  return actions(() => {
    const out: ActionTemplate[] = [];
    for (const c of t().controls) {
      if (c.testId !== "row-header" || !c.rowId) continue;
      for (const m of mods) out.push(modRowHeaderClick[m](c.path, c.rowId));
    }
    return out;
  });
}

/**
 * `MouseDrag` from the centre of a column resize handle, 40 px right or
 * left, 5 steps, 10 ms. The click that ends the drag lands on the handle,
 * which stops it. All drags share one swarm category.
 */
export const resizeDrag: Gen = actions(() =>
  t().resize.flatMap((r): ActionTemplate[] => [
    { MouseDrag: { from: { x: r.x, y: r.y }, to: { x: r.x + 40, y: r.y }, steps: 5, delayMillis: 10 } },
    { MouseDrag: { from: { x: r.x, y: r.y }, to: { x: Math.max(1, r.x - 40), y: r.y }, steps: 5, delayMillis: 10 } },
  ]),
);

/**
 * `contextmenu` on a data cell, to open the copy menu. Offer it only when
 * the fixture wraps the grid in `GridCopyContextMenu` (not in
 * `defaultActions`; a runnable spec whose page has the menu adds it).
 */
export const openContextMenu = customAction("contextmenu-cell", (document, window, path: string, rowId: string, colId: string) => {
  const c = findCell(document, path, rowId, colId);
  if (!c) return false;
  const ME = (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;
  const r = c.getBoundingClientRect();
  c.dispatchEvent(new ME("contextmenu", {
    bubbles: true, cancelable: true, button: 2, buttons: 2,
    clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
  }));
  return true;
});

export const contextMenu: Gen = actions(() =>
  cellTargets().filter((c) => c.rowId && c.colId).map((c) => openContextMenu(c.path, c.rowId ?? "", c.colId ?? "")),
);

// ---------------------------------------------------------------------------
// Fixture controls

/**
 * `filter(term)`: sets the `fixture-filter` input through the native value
 * setter and dispatches `input`. Terms come from a fixed list
 * (filter-terms.json): random text would almost never match.
 */
export const setFilter = customAction(FIXTURE_FILTER, (document, window, term: string) => {
  const input = document.querySelector<HTMLInputElement>('[data-testid="fixture-filter"]');
  if (!input) return false;
  const proto = (window as unknown as { HTMLInputElement: typeof HTMLInputElement }).HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(input, term);
  else input.value = term;
  const E = (window as unknown as { Event: typeof Event }).Event;
  input.dispatchEvent(new E("input", { bubbles: true }));
  return true;
});

function hasFixture(testId: string): boolean {
  return t().fixture.some((f) => f.testId === testId);
}

export const filter: Gen = actions(() =>
  hasFixture("fixture-filter") ? filterTerms.terms.map((term) => setFilter(term)) : [],
);

/**
 * `Click` on fixture controls by `data-testid`: the filter box (moves focus
 * out of the grid), the mount toggle, and the page buttons. Keep low.
 */
export const fixtureClicks: Gen = actions(() =>
  t().fixture
    .filter((f) => f.testId !== "fixture-reset-counters")
    .map((f) => ({ Click: { fingerprint: testIdFingerprint("button", null, f.testId), point: { x: f.x, y: f.y } } })),
);

/**
 * Focuses the mount toggle and clicks it in one task, so
 * the unmount happens while focus is on the toggle, without a frame between.
 */
export const focusAndClickMountToggleAction = customAction(FOCUS_CLICK_MOUNT_TOGGLE, (document) => {
  const b = document.querySelector<HTMLElement>('[data-testid="fixture-mount-toggle"]');
  if (!b) return false;
  b.focus();
  b.click();
  return true;
});

export const focusAndClickMountToggle: Gen = actions(() =>
  hasFixture("fixture-mount-toggle") ? [focusAndClickMountToggleAction()] : [],
);

// ---------------------------------------------------------------------------
// Actions that reach specific hard-to-hit states

/**
 * Collapses (or expands) a tree row by `click()` on its chevron, with no
 * mousedown, so DOM focus stays where it is. A real click would move focus
 * first and blur an open editor; this one collapses with the editor open.
 */
export const toggleRowWithoutBlur = customAction(TOGGLE_NO_BLUR, (document, _window, path: string, rowId: string) => {
  const b = findInRow(document, path, rowId, SEL.treeChevron + "," + SEL.expandChevron);
  if (!b) return false;
  b.click();
  return true;
});

export const collapseWithoutBlur: Gen = actions(() =>
  t().controls
    .filter((c) => (c.testId === "tree-toggle" || c.testId === "expand-toggle") && c.rowId)
    .map((c) => toggleRowWithoutBlur(c.path, c.rowId ?? "")),
);

/**
 * Opens and closes the editor on the cursor cell `times` times in one action
 * (used on the select editor by the leak rules: opening and closing must
 * leave nothing behind): a synthetic Enter on the
 * focused root, a frame for the editor to mount and take focus, then a
 * synthetic Escape on whatever has focus, and a frame again.
 */
export const editorOpenClose = customAction("editor:open-close", async (document, window, times: number) => {
  const KE = (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
  const root = document.activeElement;
  if (!root || !root.matches(SEL.root)) return false;
  for (let i = 0; i < times; i++) {
    root.dispatchEvent(new KE("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    await nextFrame(window);
    const target = document.activeElement ?? root;
    target.dispatchEvent(new KE("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    await nextFrame(window);
  }
  return true;
});

/**
 * Offered when the cell cursor is on one of `colIds` (the test page's select
 * columns, kind "select" in shared/columns.json).
 */
export function selectEditorOpenClose(colIds: string[], times = 3): Gen {
  return actions(() => {
    if (!cellCursorInFocusedLevel()) return [];
    const c = cursor.current as { cells?: Array<{ colId: string | null; status: string | null }> };
    const on = (c.cells || []).some((x) => x.status === "focus" && x.colId !== null && colIds.indexOf(x.colId) >= 0);
    return on ? [editorOpenClose(times)] : [];
  });
}

// ---------------------------------------------------------------------------
// Page

/** `Reload` and `SetViewport`. Very low weight. */
export const page: Gen = weighted([
  [1, actions(() => ["Reload"])],
  [1, actions(() => [{ SetViewport: { width: [640, 1400], height: [480, 1000] } }])],
]);

// ---------------------------------------------------------------------------

/**
 * The default weighting, used by checkpoint.ts. Keys dominate; clicks next;
 * disruptive actions (Reload, SetViewport, the mount toggle) are one to two
 * orders of magnitude below keys.
 */
export const defaultActions: Gen = weighted([
  [10, wait],
  [400, waitWhileBusy],
  [300, plainKeys],
  [60, typeToEdit],
  [200, typeInEditor],
  [120, chords],
  [30, paste],
  [15, copy],
  [150, cellClicks],
  [20, cellDoubleClicks],
  [40, controlClicks],
  [10, headerShiftClick],
  [10, cellShiftClick],
  [10, resizeDrag],
  [20, filter],
  [5, fixtureClicks],
  [3, page],
]);
