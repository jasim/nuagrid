// Disruptors for the drafts-under-async spec (spec/drafts-under-async.ts),
// each offered only while its moment is open, read from the `draftsAsync`
// reader (extract/drafts-async.ts): a draft saving (the data source holds
// its insert, from the insert log) or a draft failed. Each generator returns
// nothing while its moment is closed. The handlers are other modules'
// actions, reused by name; none checks the moment again in the page, so a
// draft whose save ended meanwhile meets an ordinary refetch, filter, turn,
// removal or commit, which the base mix makes anyway.
//
// While a draft saves:
// - `refetchSavingLevel`: `level:refetch` (lib/drafts.ts) of its own level
//   (R4 on REST: the refetch may bring the new row before the insert's
//   answer; the level stays registered, so R7 needs one of the next ones).
// - `refetchSavingParent`: `level:refetch` of its parent level (a child
//   level's draft): the refetch may drop or rebuild the parent row.
// - `removeSavingParent`: lib/host.ts's `host:remove-row` on
//   `saving-draft-parent` (`rowByRole`), while a child level's draft
//   saves: the level leaves while the insert is pending (R7).
// - `deleteSavingParent`: lib/server-actions.ts's `server:delete` on the
//   same role while a child level's draft saves (REST); `serverRefetch` in
//   the mix then refetches the parent's level, so the level leaves.
// - `collapseWhileSaving`, `filterWhileSaving`, `turnWhileSaving`: chevron
//   clicks, the root filter and the page buttons, held back to the moment.
// - `commitSavingAgain`: `draft:commit` (lib/drafts.ts) on the saving draft:
//   a second `drafts.commit` while its save is in flight.
// While a draft has failed:
// - `retryFailed`: `draft:commit` on it (R4's retry on REST).
// For spec/drafts-dispose.ts (piece S2d), the mount toggle, lib/09-extra.ts's
// `mountToggle` (a real click when the toggle is in view, which blurs an
// open editor first, else a click in the page), gated by the
// `draftsDispose` reader (extract/drafts-dispose.ts):
// - `unmountWhileSaving`: while a draft saves and the grid is mounted. The
//   runtime is disposed (by the page, or under `strict=1` by the grid's
//   `useGridRuntimeEffect`) with the insert in flight.
// - `remountWhenUnmounted`: while the grid is unmounted, so the next mount
//   can be judged. The two cannot chain: once unmounted no draft saves (the
//   reader sees no live runtime), and after the remount `unmountWhileSaving`
//   waits for a new save.
//
// Generators run in Boa.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator, JSON } from "@antithesishq/bombadil";
import { draftsAsync, type DraftsAsync } from "../extract/drafts-async.ts";
import { draftsDispose, type DraftsDispose } from "../extract/drafts-dispose.ts";
import { filter } from "./actions.ts";
import { chevronClicks, mountToggle } from "./09-extra.ts";
import { commitDraft, refetchLevel } from "./drafts.ts";
import { hostRemoveRowAction } from "./host.ts";
import { pageButtons } from "./paging-actions.ts";
import { serverDeleteAction, type ServerTarget } from "./server-actions.ts";

type Gen = ActionGenerator<ActionTemplate>;

function at(): DraftsAsync | null {
  return draftsAsync.current as unknown as DraftsAsync | null;
}

function saving(): boolean {
  const x = at();
  return !!x && x.saving.length > 0;
}

function childSaving(): boolean {
  const x = at();
  return !!x && x.saving.some((s) => s.parent !== null);
}

/** `level:refetch` of each saving draft's level. */
export const refetchSavingLevel: Gen = actions(() => {
  const x = at();
  return x ? x.saving.map((s) => refetchLevel(s.path)) : [];
});

/** `level:refetch` of each saving child-level draft's parent level. */
export const refetchSavingParent: Gen = actions(() => {
  const x = at();
  const out: ActionTemplate[] = [];
  for (const s of x ? x.saving : []) if (s.parent !== null) out.push(refetchLevel(s.parent));
  return out;
});

/** `host:remove-row` on the saving draft's parent row, while a child level's draft saves. */
export const removeSavingParent: Gen = actions(() => (childSaving() ? [hostRemoveRowAction("saving-draft-parent")] : []));

/** `server:delete` of the saving draft's parent row, while a child level's draft saves. */
export const deleteSavingParent: Gen = actions(() =>
  childSaving() ? [serverDeleteAction({ role: "saving-draft-parent" } as unknown as JSON & ServerTarget)] : [],
);

/** Chevron clicks (a collapse of the parent among them), while a child level's draft saves. */
export const collapseWhileSaving: Gen = chevronClicks.when(childSaving);

/** The root filter, while a draft saves. */
export const filterWhileSaving: Gen = filter.when(saving);

/** The page buttons, while a draft saves (with `pageSize`; nothing without). */
export const turnWhileSaving: Gen = pageButtons.when(saving);

/** A second `draft:commit` on each saving draft. */
export const commitSavingAgain: Gen = actions(() => {
  const x = at();
  return x ? x.saving.map((s) => commitDraft(s.path, s.key)) : [];
});

/** `draft:commit` on each failed draft. */
export const retryFailed: Gen = actions(() => {
  const x = at();
  return x ? x.failed.map((f) => commitDraft(f.path, f.key)) : [];
});

function unmounted(): boolean {
  const x = draftsDispose.current as unknown as DraftsDispose | null;
  return !!x && x.unmounted;
}

/** The mount toggle, while a draft saves and the grid is mounted: unmounts it. */
export const unmountWhileSaving: Gen = mountToggle.when(() => saving() && !unmounted());

/** The mount toggle, while the grid is unmounted: mounts it again. */
export const remountWhenUnmounted: Gen = mountToggle.when(unmounted);
