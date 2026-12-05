// Reach run of the server-truth rules (properties/server-truth.ts) on a
// slow REST server, with out-of-band changes (lib/server-actions.ts) mixed
// into editing, expansion, sorting, filtering, refetches and drafts. Its
// evidence (lib/reach.ts): an out-of-band change was seen missing from the
// grid and later reached it through a refetch (`reachOutsideLanded`), a
// level with an out-of-band change was compared in a quiet state
// (`reachComparedAfterOutside`), a change aimed at each role's row was
// applied (`reachRoleEditorApplied`, `reachRoleCursorApplied`,
// `reachRoleOpenParentApplied`), a row was deleted with its children open
// (`reachOpenParentDeleted`; these two only on a shape whose rows can have
// children, not the flat URL), and the quiet gate was both open and closed
// while a grid was mounted (`reachQuietOpen`, `reachQuietClosed`).
//
// It carries its own mix, because no runnable spec mixes out-of-band
// changes in yet: the data rules of `edit` and `all` (an Escape keeps the
// stored value, a repeated paste changes nothing) compare two states and
// would read a refetch carrying another user's change as the grid's doing.
// The phase 13 specs that weight these changes up own that problem; this
// file only shows the pieces work.
//
//   pnpm property:test spec/reach/server-truth.ts "?source=rest&latency=300" --port 4770 --time-limit 4m
//   pnpm property:test spec/reach/server-truth.ts "?shape=nested&source=rest&latency=300&drafts=1" --port 4770 --time-limit 4m
//   pnpm property:test spec/reach/server-truth.ts "?shape=tree-mixed&source=rest&latency=300&failRate=0.2" --port 4770 --time-limit 4m
import { weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, filter, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy } from "../lib/actions.ts";
import { chevronClicks, grid, headerClicks } from "../lib/09-extra.ts";
import { draftCommit, draftEnter, levelRefetch } from "../lib/drafts.ts";
import { serverActions } from "../lib/server-actions.ts";
import * as rules from "../properties/server-truth.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "../lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "../lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, oneEditor, editorMatchesCell, uniqueRows, completeRows, emptyState, statusBand,
  bridgeCursorAgrees, bridgeEditingAgrees, bridgeHealthy,
} from "../properties/structure.ts";
export { settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows } from "../properties/server-truth.ts";

export const reachOutsideLanded = rules.reachOutsideLanded();
export const reachComparedAfterOutside = rules.reachComparedAfterOutside();
export const reachRoleEditorApplied = rules.reachRoleEditorApplied();
export const reachRoleCursorApplied = rules.reachRoleCursorApplied();
export const reachRoleOpenParentApplied = rules.reachRoleOpenParentApplied();
export const reachOpenParentDeleted = rules.reachOpenParentDeleted();
export const reachQuietOpen = rules.reachQuietOpen();
export const reachQuietClosed = rules.reachQuietClosed();

export const serverTruthActions = weighted([
  [10, wait],
  [200, waitWhileBusy],
  [150, serverActions],
  [150, grid(plainKeys)],
  [60, grid(typeToEdit)],
  [120, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [80, grid(cellClicks)],
  [40, chevronClicks],
  [15, headerClicks],
  [10, grid(filter)],
  [30, grid(levelRefetch)],
  [20, grid(draftEnter)],
  [10, grid(draftCommit)],
]);
