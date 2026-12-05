// Selectors and attribute readers used inside extractors and custom action
// handlers. Every function takes the document or an element and runs in the
// page; nothing here runs at module top level.
//
// The grid gains no test-only attributes: everything below reads what it
// renders for real users. Facts the scoping rests on:
// - a level root is `[data-grid-part="root"]` and carries `data-grid-path`;
//   `data-grid-path` is also on the status band and the empty state;
// - a child level's root is a DOM descendant of its parent's root, inside a
//   `child-level` wrapper that follows the row it belongs to;
// - `data-col-id` is also on header cells and card fields.
// So all scoping goes through `rowsOfLevel(root)`, `childLevelsOfRow(row)`
// and its reverse `parentRowOfLevel(root)`.
import type { Fingerprint } from "@antithesishq/bombadil/browser";

export const SEL = {
  root: '[data-grid-part="root"]',
  row: '[data-grid-part="row"]',
  cell: '[data-grid-part="cell"]',
  childLevel: '[data-grid-part="child-level"]',
  body: '[data-grid-part="body"]',
  headerCell: '[data-grid-part="header-cell"]',
  sortIndicator: '[data-grid-part="header-sort-indicator"]',
  resizeHandle: '[data-grid-part="column-resize-handle"]',
  levelStatus: '[data-grid-part="level-status"]',
  levelEmpty: '[data-grid-part="level-empty"]',
  retry: '[data-grid-part="level-status-retry"]',
  editorOverlay: '[data-grid-part="editor-overlay"]',
  editorInput: '[data-grid-part="editor-input"]',
  treeChevron: '[data-grid-part="tree-chevron"]',
  expandChevron: '[data-grid-part="expand-chevron"]',
  rowHeaderControl: '[data-grid-part="row-header-control"]',
  popover: '[role="listbox"],[role="menu"],[role="dialog"],[data-grid-part="cell-popover"]',
  /** The cell cursor as the screen marks it: the cell whose status is `focus` or `editing` (a cell grid). */
  cursorCell: '[data-grid-part="cell"][data-cell-status="focus"],[data-grid-part="cell"][data-cell-status="editing"]',
  /** The row cursor as the screen marks it: the row whose interaction status is `cursor` or `cursor-selected` (a row list, or the active row). */
  cursorRow: '[data-grid-part="row"][data-row-interaction-status="cursor"],[data-grid-part="row"][data-row-interaction-status="cursor-selected"]',
} as const;

export function levelRoots(document: Document): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(SEL.root));
}

export function pathOf(root: Element): string {
  return root.getAttribute("data-grid-path") ?? "";
}

/** The level root an element belongs to (its closest root). */
export function rootOf(el: Element): HTMLElement | null {
  return el.closest<HTMLElement>(SEL.root);
}

/** Elements matching `selector` inside `root` and not inside a nested level. */
export function ownedBy(root: Element, selector: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter((el) => rootOf(el) === root);
}

/** Rendered rows of one level, in DOM order. */
export function rowsOfLevel(root: Element): HTMLElement[] {
  return ownedBy(root, SEL.row);
}

/** Data cells of one row, in DOM order. */
export function cellsOfRow(row: Element): HTMLElement[] {
  return Array.from(row.querySelectorAll<HTMLElement>(SEL.cell)).filter(
    (c) => c.closest(SEL.row) === row,
  );
}

/**
 * The level roots rendered under one row: the roots inside the
 * `child-level` wrappers that follow it, up to the next row.
 */
export function childLevelsOfRow(row: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let el = row.nextElementSibling; el; el = el.nextElementSibling) {
    if (el.matches(SEL.row)) break;
    if (el.matches(SEL.childLevel)) {
      const root = el.querySelector<HTMLElement>(SEL.root);
      if (root) out.push(root);
    }
  }
  return out;
}

/**
 * The row a child level's root hangs from: the nearest row before the
 * `child-level` wrapper that holds it, in the enclosing level (its path and
 * row id). Null for the root level, or when either is not rendered.
 */
export function parentRowOfLevel(root: Element): { path: string; rowId: string } | null {
  const wrapper = root.parentElement ? root.parentElement.closest(SEL.childLevel) : null;
  if (!wrapper || !wrapper.parentElement) return null;
  const owner = rootOf(wrapper.parentElement);
  if (!owner) return null;
  for (let el = wrapper.previousElementSibling; el; el = el.previousElementSibling) {
    if (el.matches(SEL.row)) {
      const rowId = el.getAttribute("data-row-id");
      return rowId === null ? null : { path: pathOf(owner), rowId };
    }
  }
  return null;
}

export function rowIdOf(el: Element): string | null {
  return el.closest(SEL.row)?.getAttribute("data-row-id") ?? null;
}

export function colIdOf(el: Element): string | null {
  return el.getAttribute("data-col-id");
}

// Copied from Bombadil's private `browser/dom` module, which has no
// `exports` entry: clickable point, visibility, viewport test.

export function inViewport(window: Window, point: { x: number; y: number }): boolean {
  return point.x >= 0 && point.y >= 0 && point.x < window.innerWidth && point.y < window.innerHeight;
}

export function isVisible(window: Window, el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
}

/**
 * The centre of the element's part inside the viewport (and inside the test
 * page's scroll box, when it has one), rounded, or null when less than 2 px
 * of it is visible or something else lies over that point. The point is
 * hit-tested: a sticky header, a frozen cell or another element on top
 * would take the click. An open editor or popup on top is allowed, as
 * before. Bombadil refuses negative coordinates.
 */
export function visibleCentre(window: Window, el: Element): { x: number; y: number } | null {
  const r = el.getBoundingClientRect();
  let left = Math.max(r.left, 0);
  let top = Math.max(r.top, 0);
  let right = Math.min(r.right, window.innerWidth);
  let bottom = Math.min(r.bottom, window.innerHeight);
  // Inside the test page's scroll box (`vh`/`vw`), only the box's client
  // area shows the element: clip to the box.
  const box = el.closest(SCROLL_BOX);
  if (box) {
    const b = box.getBoundingClientRect();
    const bl = b.left + box.clientLeft;
    const bt = b.top + box.clientTop;
    left = Math.max(left, bl);
    top = Math.max(top, bt);
    right = Math.min(right, bl + box.clientWidth);
    bottom = Math.min(bottom, bt + box.clientHeight);
  }
  if (right - left < 2 || bottom - top < 2) return null;
  const p = { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) };
  if (!inViewport(window, p)) return null;
  if (!reaches(el, p)) return null;
  return p;
}

/** The test page's scroll box, when the page has one (`vh` and `vw` set). */
const SCROLL_BOX = '[data-testid="viewport-scroller"][data-viewport="box"]';

/**
 * A click at `p` lands on `el`: the hit is `el` or inside it, or an open
 * editor or popup over it (a click there was always allowed). Anything else
 * on top, such as the sticky header or a frozen cell, takes the click.
 */
function reaches(el: Element, p: { x: number; y: number }): boolean {
  const hit = el.ownerDocument.elementFromPoint(p.x, p.y);
  if (!hit) return false;
  return hit === el || el.contains(hit) || !!hit.closest(SEL.editorOverlay) || !!hit.closest(SEL.popover);
}

/**
 * `visibleCentre`, when that point also hit-tests to the element or a
 * descendant; else null.
 */
export function clickablePoint(document: Document, window: Window, el: Element): { x: number; y: number } | null {
  const p = visibleCentre(window, el);
  if (!p) return null;
  const hit = document.elementFromPoint(p.x, p.y);
  if (!hit || (hit !== el && !el.contains(hit))) return null;
  return p;
}

/**
 * A fingerprint built by the spec and compared by `testId` alone on replay.
 * Clicks replay at the recorded point; the fingerprint only checks the
 * replay and groups clicks for `--swarm`. Null fields are left out of the trace; strings
 * must be non-blank and `structuralPath` null when another field is set.
 */
export function testIdFingerprint(tag: string, role: string | null, testId: string): Fingerprint {
  return {
    testId, role, tag, id: null, accessibleName: null, href: null, nameAttr: null,
    placeholder: null, inputType: null, textContent: null, structuralPath: null,
  };
}

/**
 * What kind of editor input an element inside an editor overlay is:
 * "combobox" (select and lookup editors), "multiline", "date", "number" (an
 * input marked numeric; today the number editor is the text editor and
 * reports "text"), "text", or else its tag name.
 */
export function editorInputKind(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const type = el.getAttribute("type");
  if (el.getAttribute("role") === "combobox") return "combobox";
  if (tag === "textarea") return "multiline";
  if (tag === "input" && type === "date") return "date";
  if (tag === "input" && (el.getAttribute("inputmode") === "decimal" || el.getAttribute("inputmode") === "numeric" || type === "number")) return "number";
  if (tag === "input") return "text";
  return tag;
}

export type FocusKind = "grid" | "editor" | "popover" | "control" | "body" | "other";

/** Where `document.activeElement` is. */
export function describeFocus(document: Document): {
  kind: FocusKind;
  path: string | null;
  testId: string | null;
  tag: string | null;
} {
  const a = document.activeElement;
  if (!a || a === document.body || a === document.documentElement) {
    return { kind: "body", path: null, testId: null, tag: null };
  }
  const tag = a.tagName.toLowerCase();
  const root = rootOf(a);
  const path = root ? pathOf(root) : null;
  if (a.closest(SEL.editorOverlay)) return { kind: "editor", path, testId: null, tag };
  if (a.matches(SEL.root)) return { kind: "grid", path, testId: null, tag };
  if (a.closest(SEL.popover)) return { kind: "popover", path, testId: null, tag };
  const testId = a.closest("[data-testid]")?.getAttribute("data-testid") ?? null;
  if (testId) return { kind: "control", path, testId, tag };
  return { kind: "other", path, testId: null, tag };
}

// The fixture page's own controls (src/App.tsx), not the grid's.

/**
 * What the fixture's mount toggle says: `true` while it offers "Unmount"
 * (the grid component is mounted), `false` while it offers "Mount", `null`
 * on a page without the toggle.
 */
export function mountToggleState(document: Document): boolean | null {
  const toggle = document.querySelector('[data-testid="fixture-mount-toggle"]');
  if (!toggle) return null;
  return (toggle.textContent || "").indexOf("Unmount") >= 0;
}

/** The fixture's error boundary shows in place of the grid (a render crash). */
export function errorBoundaryShown(document: Document): boolean {
  return !!document.querySelector('[data-testid="fixture-error-boundary"]');
}
