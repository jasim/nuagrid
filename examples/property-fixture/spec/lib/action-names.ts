// Names of custom actions declared in lib/actions.ts, lib/drafts.ts,
// lib/paging-actions.ts, lib/group-actions.ts, lib/replace-actions.ts and
// lib/server-actions.ts, in a module with no imports, so rule files and
// readers can recognise an action without registering it (as
// lib/host-names.ts does for the host actions). Each declaration uses the
// constant here.

/** `filter(term)`: the fixture's filter box, set without a click (actions.ts). */
export const FIXTURE_FILTER = "filter";

/** `tree:toggle-no-blur(path, rowId)`: a chevron toggle that leaves focus where it is (actions.ts). */
export const TOGGLE_NO_BLUR = "tree:toggle-no-blur";

/** `click:<mod>-cell(path, rowId, colId)`: a modified press and click on a data cell (actions.ts). */
export function modCellClickName(mod: string): string {
  return "click:" + mod + "-cell";
}

/** `click:shift-cell`. */
export const SHIFT_CELL_CLICK = modCellClickName("shift");

/** `level:refetch(path)`: a refetch of one level (drafts.ts). */
export const LEVEL_REFETCH = "level:refetch";

/** `page:turn(testId)`: a page button pressed by `click()` (paging-actions.ts). */
export const PAGE_TURN = "page:turn";

/** `group:set(by)` and `group:all(expanded)`: regroup and group expansion (group-actions.ts). */
export const GROUP_SET = "group:set";
export const GROUP_ALL = "group:all";

/** The in-memory replacements (replace-actions.ts). */
export const REPLACE_DROP = "memory:replace-drop";
export const REPLACE_CHILDREN = "memory:replace-children";
export const REPLACE_LEVEL = "memory:replace-level";

/** The fake server's out-of-band changes (server-actions.ts). */
export const SERVER_WRITE = "server:write";
export const SERVER_INSERT = "server:insert";
export const SERVER_INSERT_UNDER = "server:insert-under";
export const SERVER_DELETE = "server:delete";
/** The second client saves a draft (`clients=2`, server-actions.ts). */
export const SERVER_PEER_INSERT = "server:peer-insert";

/**
 * The name prefix of the custom actions that work a fixture control from
 * the page: `MOUNT_TOGGLE_ANY` (09-extra.ts) and `FOCUS_CLICK_MOUNT_TOGGLE`
 * (actions.ts).
 */
export const FIXTURE_ACTION_PREFIX = "fixture:";
export const MOUNT_TOGGLE_ANY = FIXTURE_ACTION_PREFIX + "mount-toggle-any";
export const FOCUS_CLICK_MOUNT_TOGGLE = FIXTURE_ACTION_PREFIX + "focus-click-mount-toggle";

/** Whether a custom action's name is one of those fixture actions. */
export function isFixtureActionName(name: string): boolean {
  return name.indexOf(FIXTURE_ACTION_PREFIX) === 0;
}
