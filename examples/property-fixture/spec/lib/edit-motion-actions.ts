// Actions for the edit-under-motion spec (spec/edit-under-motion.ts): the
// gate that offers disruptors only while an editor is open, the host
// removals aimed at the editor's row and the rows above it, a root sort by
// the editor's own column, and Enter, Tab and Shift+Tab in an editor whose
// commit can move or hide its row.
//
// Generators run in Bombadil's Boa engine and read the `editClose` reader
// (extract/edit-close.ts), which reads the page (the grid's public API), not
// the URL query.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { editClose, type EditClose } from "../extract/edit-close.ts";
import { hostRemoveRowAction } from "./host.ts";
import { rootSortsOn } from "./virtualization-actions.ts";
import { chord, press } from "./keys.ts";

type Gen = ActionGenerator<ActionTemplate>;

function ec(): EditClose | null {
  return editClose.current as unknown as EditClose | null;
}

function editorOpen(): boolean {
  const x = ec();
  return !!x && x.ready && x.editor !== null;
}

/** `gen`, offered only while an editor is open on the page. */
export function whileEditing(gen: Gen): Gen {
  return gen.when(editorOpen);
}

/**
 * `host:remove-row` aimed at the editor's row, at the first row with open
 * children, and at the row above the cursor (the parent of a child level
 * the editor sits in, or a tree parent).
 */
export const editorRowRemovals: Gen = actions(() =>
  editorOpen()
    ? [hostRemoveRowAction("editor-row"), hostRemoveRowAction("editor-row"), hostRemoveRowAction("open-parent"), hostRemoveRowAction("cursor-parent")]
    : [],
);

/**
 * `anchor:sort` by the open editor's column, while that column is not yet one
 * the level's sort or filter reads. The sort saves and closes the editor open
 * now (phase 13 owner ruling 2), and makes the next editor opened on that
 * column one whose commit can move its row (`commitOnMovingColumn`). The
 * plain `rootSorts` pick a sort at random, which seldom orders by the column
 * an editor is open on.
 */
export const sortOnEditorColumn: Gen = actions(() => {
  const x = ec();
  if (!x || !x.ready || !x.editor || x.editor.moving) return [];
  return rootSortsOn(x.editor.colId);
});

/**
 * Enter, Tab and Shift+Tab while the editor holds focus on a column the
 * level's sort or filter reads: the commit can move or hide its row
 * (runtime.ts, nested `beforeNotify`).
 */
export const commitOnMovingColumn: Gen = actions(() => {
  const x = ec();
  if (!x || !x.ready || !x.editor || !x.editor.moving || !x.editor.focusIn) return [];
  return [press("Enter"), press("Tab"), chord("Shift+Tab")];
});
