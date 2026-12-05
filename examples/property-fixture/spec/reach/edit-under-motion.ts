// Reach run of `edit-under-motion`: its rules and mix (../edit-under-motion.ts)
// plus the evidence that the rules' cases came up and that each disruptor
// family landed while an editor was open (lib/reach.ts). Run it on the
// spec's queries:
//
//   pnpm property:test spec/reach/edit-under-motion.ts "?source=rest&latency=300&pageSize=20&rows=120&columns=extended" --port 4780 --time-limit 5m
//   pnpm property:test spec/reach/edit-under-motion.ts "?source=rest&latency=300&failRate=0.2&shape=nested" --port 4780 --time-limit 5m
//   pnpm property:test spec/reach/edit-under-motion.ts "?shape=tree-mixed&columns=extended" --port 4780 --time-limit 5m
//   pnpm property:test spec/reach/edit-under-motion.ts "?shape=grouped" --port 4780 --time-limit 5m
//   pnpm property:test spec/reach/edit-under-motion.ts "?interaction=CELL_EDITING_GRID&shape=tree-deep&memoryLatency=1&latency=200" --port 4780 --time-limit 5m
//
// - The grid closed an edit whose row was held but not displayed (tree,
//   nested and grouped shapes: `reachEditClosedHeld`), one whose row
//   left the source (`reachEditClosedRemoved`), and one a host cursor
//   command moved off (`reachEditClosedByCursor`, closeKind `cursor`).
// - Motion that left the editor's row displayed was judged and the edit
//   stayed open (`reachEditKeptThroughMotion`).
// - Paged REST: a sort, page turn or refetch took the edit's row off the
//   page and the edit was judged a commit (`reachQueryCommitOffPage`).
// - Slow REST: an editor was open in a state where a level went from
//   refreshing to ready (`reachEditUnderRestLoad`).
// - Enter or Tab committed an edit on a sorted or filtered column and its
//   row moved or left the display (`reachEditCommitMovesRow`).
// - With an editor open: a host `removeRow` of its row
//   (`reachHostRemoveEditor`), a server delete of its row (REST,
//   `reachServerDeleteEditor`), a host sort (`reachSortWithEditor`), a host
//   filter (`reachFilterWithEditor`), a host refetch
//   (REST: `reachHostRefetchWithEditor`; the in-memory source has no
//   refetch), the refetch that brings a server change
//   in (REST, `reachLevelRefetchWithEditor`), a host write into its row
//   (`reachHostWriteWithEditor`), a page turn (paged REST,
//   `reachPageWithEditor`), a collapse that closed it (tree, nested,
//   grouped: `reachCollapseWithEditor`) and a regroup (grouped,
//   `reachRegroupWithEditor`).
export * from "../edit-under-motion.ts";
import * as rules from "../properties/edit-under-motion.ts";

export const reachEditClosedHeld = rules.reachEditClosedHeld();
export const reachEditClosedRemoved = rules.reachEditClosedRemoved();
export const reachEditClosedByCursor = rules.reachEditClosedByCursor();
export const reachEditKeptThroughMotion = rules.reachEditKeptThroughMotion();
export const reachQueryCommitOffPage = rules.reachQueryCommitOffPage();
export const reachEditUnderRestLoad = rules.reachEditUnderRestLoad();
export const reachEditCommitMovesRow = rules.reachEditCommitMovesRow();
export const reachHostRemoveEditor = rules.reachHostRemoveEditor();
export const reachServerDeleteEditor = rules.reachServerDeleteEditor();
export const reachSortWithEditor = rules.reachSortWithEditor();
export const reachFilterWithEditor = rules.reachFilterWithEditor();
export const reachHostRefetchWithEditor = rules.reachHostRefetchWithEditor();
export const reachLevelRefetchWithEditor = rules.reachLevelRefetchWithEditor();
export const reachHostWriteWithEditor = rules.reachHostWriteWithEditor();
export const reachPageWithEditor = rules.reachPageWithEditor();
export const reachCollapseWithEditor = rules.reachCollapseWithEditor();
export const reachRegroupWithEditor = rules.reachRegroupWithEditor();
