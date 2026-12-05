// In-memory replacements (`source=memory&replace=1`): the host hands the
// in-memory source a level's rows again through the source's own
// `replaceNodes` (`window.__nuagridFixtureReplace`, src/sources/memory.ts,
// whose header is the rule for what each kind replaces). The grid sees the
// change at once, as it would an application's push of rows it fetched
// itself. Without the view (`source=rest`, or no `replace=1`) every action is
// a miss.
//
// Arguments are fixed JSON naming a target by its role, resolved on the
// page when the action runs (`rowByRole` and `parentRowOf`, lib/host.ts):
// - `memory:replace-drop(up)`: drops the cursor row's ancestor `up` steps
//   above it ("2", "3", or "top": the farthest one, when it is 2 or more
//   up), with its subtree, so the cursor's row goes with it;
// - `memory:replace-children(role)`: replaces the children of the row
//   `cursor-parent` (so the cursor's row is among them), `cursor` or
//   `open-parent`;
// - `memory:replace-level(role)`: replaces every row of the level of
//   `cursor` (dropping none), `cursor-parent` (dropping that row: race R14
//   when the cursor is in its child level) or `open-parent` (dropping that
//   row, whose child level or tree children are open).
//
// Each replacement made counts once in `window[REPLACE_APPLIED]` under
// `<name>:<role>` (read by spec/extract/replace.ts); an action whose
// replacement was not made counts as a miss (lib/custom.ts). Generators run
// in Boa; handlers in the page.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { REPLACE_APPLIED } from "../extract/replace.ts";
import { customAction } from "./custom.ts";
import { REPLACE_CHILDREN, REPLACE_DROP, REPLACE_LEVEL } from "./action-names.ts";
import { ctxOf, cursorOf, hostCursorAction, hostExpandAction, live, parentRowOf, rowByRole, type Ctx } from "./host.ts";

type Gen = ActionGenerator<ActionTemplate>;

// The page's view, as src/sources/memory.ts sets it (`FixtureReplaceView`;
// that module imports the grid, which the specs cannot).
type ReplaceResult =
  | { ok: true; path: string; removed: string[]; added: string[]; renamed: string[] }
  | { ok: false; reason: string };
type FixtureReplaceView = {
  dropSubtree(path: string, rowKey: string): ReplaceResult;
  replaceChildren(path: string, rowKey: string): ReplaceResult;
  replaceLevel(path: string, dropRowKey: string | null): ReplaceResult;
};

type Row = { path: string; rowId: string };

/** The rows above the cursor's row, nearest first. */
function ancestorsOfCursor(c: Ctx): Row[] {
  const out: Row[] = [];
  let at: Row | null = cursorOf(c);
  while (at) {
    at = parentRowOf(c, at.path, at.rowId);
    if (at) out.push(at);
  }
  return out;
}

/** Runs one replacement on the row `target` names; true when it was made. */
function run(
  document: Document,
  window: Window,
  name: string,
  role: string,
  target: (c: Ctx) => Row | null,
  call: (view: FixtureReplaceView, path: string, rowKey: string) => ReplaceResult,
): boolean {
  const w = window as unknown as Record<string, unknown>;
  const view = w.__nuagridFixtureReplace as FixtureReplaceView | undefined;
  const c = ctxOf(document, window);
  if (!view || !c) return false;
  const row = target(c);
  if (!row) return false;
  if (!call(view, row.path, c.h.rowKeyOfRowId(row.rowId) as string).ok) return false;
  const applied = (w[REPLACE_APPLIED] ??= {}) as Record<string, number>;
  const key = name + ":" + role;
  applied[key] = (applied[key] ?? 0) + 1;
  return true;
}

const drop = customAction(REPLACE_DROP, (document, window, up: string) =>
  run(document, window, REPLACE_DROP, up, (c) => {
    const above = ancestorsOfCursor(c);
    if (up === "top") return above.length >= 2 ? above[above.length - 1]! : null;
    return above[Number(up) - 1] ?? null;
  }, (view, path, rowKey) => view.dropSubtree(path, rowKey)),
);

const children = customAction(REPLACE_CHILDREN, (document, window, role: string) =>
  run(document, window, REPLACE_CHILDREN, role, (c) => rowByRole(c, role), (view, path, rowKey) =>
    view.replaceChildren(path, rowKey),
  ),
);

const level = customAction(REPLACE_LEVEL, (document, window, role: string) =>
  run(document, window, REPLACE_LEVEL, role, (c) => rowByRole(c, role), (view, path, rowKey) =>
    view.replaceLevel(path, role === "cursor" ? null : rowKey),
  ),
);

/**
 * Takes the cursor down a level, so `memory:replace-drop` has an ancestor
 * two or more levels above it: the host expands the cursor's row, then moves
 * the cursor to the next row (a tree row's first child once it is expanded)
 * or to the first row of the newest child level (`child`). Host actions of
 * lib/host.ts, recorded in the host log as any other.
 */
export const replaceDescend: Gen = actions(() =>
  live() ? [hostExpandAction("cursor-row"), hostCursorAction("next", "same"), hostCursorAction("child", "same")] : [],
);

/** Every replacement, each aimed from the cursor or at a row with open children. */
export const memoryReplace: Gen = actions(() =>
  live()
    ? [
        drop("2"), drop("3"), drop("top"),
        children("cursor-parent"), children("cursor"), children("open-parent"),
        level("cursor"), level("cursor-parent"), level("open-parent"),
      ]
    : [],
);
