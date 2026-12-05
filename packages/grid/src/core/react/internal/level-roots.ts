import type { GridRuntime } from "../../runtime/runtime";
import { trailingEdge, type GridPath } from "../../types/identity";

// The mounted grid root of each level, per runtime, and the rule for where
// focus goes when a child level's root, or a row, leaves the page with focus
// inside it.
//
// A child level unmounts when its parent row collapses, is hidden, or leaves
// the parent level. When DOM focus was inside it, the browser drops focus on
// <body> and the keyboard stops reaching the grid. The root that unmounts
// hands focus to:
//
//   1. the mounted root of the level that holds the cursor, else
//   2. the nearest mounted ancestor level: for a collapse, the collapsed
//      row's level.
//
// A row that leaves the page with DOM focus inside it, on one of its own
// controls such as its selection checkbox, hands focus to the mounted root of
// its own level, else of the nearest mounted ancestor level.
//
// Only focus already inside the leaving root or row moves, so focus outside
// the grid (a search box, a toolbar button that collapsed through the API)
// stays where it is. A level at a root path unmounts only when the app
// removes it, and is left alone.
const rootsByRuntime = new WeakMap<GridRuntime, Map<GridPath, HTMLElement>>();

export function registerLevelRoot(
  runtime: GridRuntime,
  path: GridPath,
  root: HTMLElement,
): () => void {
  let roots = rootsByRuntime.get(runtime);
  if (!roots) {
    roots = new Map();
    rootsByRuntime.set(runtime, roots);
  }
  const map = roots;
  map.set(path, root);
  return () => {
    if (map.get(path) === root) map.delete(path);
  };
}

// Called as `root` leaves the page, while it is still attached.
// `cursorPath` is the level that holds the cursor, after the change that
// unmounts `root` has moved it.
export function keepFocusInGridOnUnmount(
  runtime: GridRuntime,
  path: GridPath,
  root: HTMLElement,
  cursorPath: GridPath | null,
): void {
  if (!trailingEdge(path)) return;
  if (!holdsFocus(root)) return;
  // A candidate must stay on the page: attached, and not inside the root
  // that is leaving (a deeper level of the same subtree leaves with it).
  const target =
    stayingRoot(runtime, cursorPath, root) ??
    nearestStayingAncestorRoot(runtime, path, root);
  target?.focus({ preventScroll: true });
}

// Called as `row`, a row of the level at `path`, leaves the page, while it is
// still attached. Deletion cleanups run outer first, so when the row leaves
// with its whole level, that level's root has already moved the focus.
export function keepFocusInLevelOnRowUnmount(
  runtime: GridRuntime,
  path: GridPath,
  row: HTMLElement,
): void {
  if (!holdsFocus(row)) return;
  focusLevelRootOrAncestor(runtime, path);
}

// Focuses the mounted root of `path`, else of the nearest mounted ancestor
// level (a child level that has never loaded has no root yet). For a row
// that leaves with focus inside it, and for focus that fell to <body> when a
// Retry control left the page.
export function focusLevelRootOrAncestor(
  runtime: GridRuntime,
  path: GridPath,
): void {
  const target =
    stayingRoot(runtime, path, null) ??
    nearestStayingAncestorRoot(runtime, path, null);
  target?.focus({ preventScroll: true });
}

function holdsFocus(el: HTMLElement): boolean {
  const active = el.ownerDocument.activeElement;
  return !!active && el.contains(active);
}

// The mounted root of `candidate`, if it stays on the page when `leaving`
// goes (null: nothing is leaving).
function stayingRoot(
  runtime: GridRuntime,
  candidate: GridPath | null,
  leaving: HTMLElement | null,
): HTMLElement | null {
  if (candidate === null) return null;
  const el = rootsByRuntime.get(runtime)?.get(candidate);
  return el && el.isConnected && !leaving?.contains(el) ? el : null;
}

function nearestStayingAncestorRoot(
  runtime: GridRuntime,
  path: GridPath,
  leaving: HTMLElement | null,
): HTMLElement | null {
  for (
    let edge = trailingEdge(path);
    edge;
    edge = trailingEdge(edge.parentPath)
  ) {
    const el = stayingRoot(runtime, edge.parentPath, leaving);
    if (el) return el;
  }
  return null;
}
