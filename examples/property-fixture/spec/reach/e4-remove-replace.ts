// Reach spec (reach/): evidence run for host `removeRow` and the in-memory
// replacements, not a green-bar spec. It carries its own mix and exports its
// own health rules plus the host rules (properties/host-api.ts), so a removal
// of the editor's or cursor's row is judged by the cursor and editor rules.
//
// Actions (lib/): host `removeRow` (`host:remove-row`, lib/host.ts) aimed at
// the cursor's row, the editor's row, a row with open children and, on
// `shape=ledger`, a rollup row (whose key names its data row); the in-memory
// replacements (`memory:replace-*`, lib/replace-actions.ts, only with
// `replace=1`); `replaceDescend`, which takes the cursor two levels down
// (expand the cursor's row, move to its first child) so a subtree drop can
// land; plus the user's keys, typing, cell clicks, chevron clicks, and the
// host's cursor, draft and expansion commands. All act on the grid through
// `window.__nuagridHost` or on the rows it draws.
//
// Rules: the default health rules (uncaught exceptions, unhandled
// rejections, console errors, HTTP errors, `noObserverErrors`,
// `noActionErrors`, `bridgeHealthy`) and the host rules. Reach rules:
// `reachRemoveRowSettles` (each removal role resolved, and a removal
// documented to reject settled; properties/host-api.ts
// `reachHostRemoveRowSettles`) and `reachReplace` (each replacement mode
// landed, including a level replaced while a dropped row's child level was
// open; properties/replace.ts `reachReplacements`). spec/lazy-tree.ts mixes
// the same actions in as lazy-tree disruptors.
//
// Depth. A subtree drop (`memory:replace-drop`) needs the cursor two or more
// levels below a row: on nested, a note under a line under an item; on
// tree-mixed, a grandchild. Reaching that took a chain of low-weight
// expansions and cursor moves while removals and level replacements kept
// collapsing it, so the drop group of `reachReplace` stayed unreached on
// those two URLs; `replaceDescend` is weighted in to take the cursor down.
// The ledger run sets no `replace=1`, so `reachReplace` holds there at once.
//
//   pnpm property:test spec/reach/e4-remove-replace.ts "?shape=nested&drafts=1&replace=1" --port 4760 --time-limit 4m
//   pnpm property:test spec/reach/e4-remove-replace.ts "?shape=tree-mixed&drafts=1&replace=1" --port 4760 --time-limit 4m
//   pnpm property:test spec/reach/e4-remove-replace.ts "?shape=ledger&rollups=1" --port 4760 --time-limit 4m
import { weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, plainKeys, typeToEdit, wait, waitWhileBusy } from "../lib/actions.ts";
import { chevronClicks, grid, treeKeys } from "../lib/09-extra.ts";
import { hostCursor, hostDrafts, hostExpansion, hostRemoveRow } from "../lib/host.ts";
import { memoryReplace, replaceDescend } from "../lib/replace-actions.ts";
import * as hostRules from "../properties/host-api.ts";
import * as replaceRules from "../properties/replace.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "../lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "../lib/09-extra.ts";
export { bridgeHealthy } from "../properties/structure.ts";
export {
  hostWriteReachesSource, hostWriteShown, hostWriteKeepsOtherEditor, hostWriteSavingDraftRefused,
  hostThrowsOnlyWhenDocumented, hostOutcomeAsDocumented, hostSettlesAsDocumented, hostCursorFooterThrows,
  hostCursorLands, hostCursorTakesFocus, hostEditorKeepsCursor, editorCommitAfterHostWrite, hostDraftAddShown,
} from "../properties/host-api.ts";

export const reachRemoveRowSettles = hostRules.reachHostRemoveRowSettles();
export const reachReplace = replaceRules.reachReplacements();

export const removeReplaceActions = weighted([
  [5, wait],
  [60, waitWhileBusy],
  [80, grid(plainKeys)],
  [30, treeKeys],
  [30, grid(typeToEdit)],
  [40, grid(cellClicks)],
  [30, chevronClicks],
  [40, grid(hostCursor)],
  [20, grid(hostDrafts)],
  [30, grid(hostExpansion)],
  [60, grid(hostRemoveRow)],
  [60, grid(memoryReplace)],
  [60, grid(replaceDescend)],
]);
