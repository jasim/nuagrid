// Kind of module: names (no imports of its own beyond other names modules).
// Which actions the re-anchoring rules (spec/properties/re-anchoring.ts)
// count as the user's own cursor gesture, and which as a change that must
// not move the cursor by itself. One home for both the rules (Boa) and the
// reader (extract/re-anchoring.ts, page side), which tracks whether the
// user moved the cursor while a boundary load was pending. It imports only
// the names modules (no imports of their own) and a type, so it loads in
// both engines.
//
// An action not listed here counts as a gesture: a new disruptor must be
// added to NEUTRAL_CUSTOM, or the landing rules leave its steps unjudged and
// the reader counts its cursor moves as the user's.
import type { NormalAction } from "./formulas.ts";
import {
  FIXTURE_FILTER, GROUP_ALL, GROUP_SET, LEVEL_REFETCH, PAGE_TURN, REPLACE_CHILDREN, REPLACE_DROP, REPLACE_LEVEL,
  SERVER_DELETE, SERVER_INSERT, SERVER_INSERT_UNDER, SERVER_WRITE, TOGGLE_NO_BLUR,
} from "./action-names.ts";
import { isChevronTestId } from "./control-names.ts";
import {
  HOST_COLLAPSE, HOST_EXPAND, HOST_EXPANSION_ALL, HOST_REFETCH, HOST_REMOVE_ROW, HOST_WRITE,
} from "./host-names.ts";
import { ANCHOR_FILTER, ANCHOR_SORT } from "./virtualization-names.ts";

/**
 * Custom actions that change rows, queries or expansion without being a
 * cursor command: host writes, refetches, expansion and removals; root sort
 * and filter through the host API and the fixture's filter box (set without
 * a click); regroup and group collapse; the in-memory replacements; the
 * out-of-band server changes and the refetch that carries them; a chevron
 * toggle without a press; a page turn by `click()`.
 */
export const NEUTRAL_CUSTOM = [
  HOST_WRITE, HOST_REFETCH, HOST_COLLAPSE, HOST_EXPAND, HOST_EXPANSION_ALL, HOST_REMOVE_ROW,
  ANCHOR_SORT, ANCHOR_FILTER, FIXTURE_FILTER, GROUP_SET, GROUP_ALL,
  REPLACE_DROP, REPLACE_CHILDREN, REPLACE_LEVEL,
  SERVER_WRITE, SERVER_INSERT, SERVER_INSERT_UNDER, SERVER_DELETE, LEVEL_REFETCH,
  TOGGLE_NO_BLUR, PAGE_TURN,
];

/**
 * A step whose action does not move the cursor itself: `Wait`, a neutral
 * custom action, or a real click on a tree or expand chevron (a control
 * that keeps the grid's press and focus out of it: `CellActivationButton`
 * prevents the mousedown, and the cell's handlers ignore own-pointer
 * controls).
 */
export function neutralAction(a: NormalAction): boolean {
  if (a.kind === "Wait") return true;
  if (a.kind === "Custom") return NEUTRAL_CUSTOM.indexOf(a.name) >= 0;
  if (a.kind === "Click") return isChevronTestId(a.testId);
  return false;
}

/**
 * Anything else the user does may move the cursor: keys, typing, clicks,
 * chords, host cursor commands, checkbox and activation gestures, paste.
 * `none` (the first state) and page-level actions (Reload, SetViewport) are
 * neither.
 */
export function cursorGesture(a: NormalAction): boolean {
  if (a.kind === "none" || a.kind === "Reload" || a.kind === "SetViewport" || a.kind === "Back" || a.kind === "Forward") return false;
  return !neutralAction(a);
}
