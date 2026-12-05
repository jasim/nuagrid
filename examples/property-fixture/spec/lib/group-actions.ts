// Grouping actions for `shape=grouped`: what a user does from the header
// menus (group by a column, stop, ungroup all) and the toolbar (collapse
// and expand all), dispatched through the runtime's public API on
// `window.__nuagridHost` (src/host.ts), the same calls the preset's header
// menu makes. Arguments are fixed JSON from the lists below. Group carets are
// clicked by `chevronClicks` (lib/09-extra.ts), and Space and Enter on group
// rows come from the plain keys.
//
// Handlers run in the page; the generators run in Bombadil's Boa engine.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { customAction } from "./custom.ts";
import { GROUP_ALL, GROUP_SET } from "./action-names.ts";
import { grid } from "./09-extra.ts";

type Gen = ActionGenerator<ActionTemplate>;

/** Groupings offered: one column, two, a date, text, and none. */
const GROUPINGS: string[][] = [["color"], ["color", "done"], ["done"], ["due"], ["name"], []];

/* eslint-disable @typescript-eslint/no-explicit-any */
function rootGroups(window: Window): { query: any; groups: any } | null {
  const host = (window as unknown as { __nuagridHost?: { runtime(): any } }).__nuagridHost;
  const runtime = host?.runtime();
  if (!runtime) return null;
  const root = runtime.root;
  if (!root.data.query?.group || !root.groups) return null;
  return { query: root.data.query.group, groups: root.groups };
}

export const setGroupByAction = customAction(GROUP_SET, (_document, window, by: string[]) => {
  const target = rootGroups(window);
  if (!target) return false;
  void target.query.set(by.length > 0 ? by : undefined).catch(() => {});
  return true;
});

export const groupsAllAction = customAction(GROUP_ALL, (_document, window, expanded: boolean) => {
  const target = rootGroups(window);
  if (!target) return false;
  if (expanded) target.groups.expandAll();
  else target.groups.collapseAll();
  return true;
});

export const groupActions: Gen = grid(
  actions(() => [
    ...GROUPINGS.map((by) => setGroupByAction(by)),
    groupsAllAction(true),
    groupsAllAction(false),
  ]),
);
