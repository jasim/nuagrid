// Runnable spec `server-modes`: the fake REST server in each of its modes
// (README "Server modes"), with the grid's usual work (editing, drafts,
// expansion, sort, filter, refetches) mixed with another client's out-of-band
// changes (`serverActions`, and with `clients=2` its draft saves,
// `serverPeerInserts`). The rules are the ones that hold on every mode:
// health and structure, and the server-truth rules, which judge a
// well-behaved server only (properties/server-truth.ts: with a sticky
// replica or a misbehaving mode they compare nothing, and `settledNoDuplicateRows`
// alone judges) plus `settledDerivedMatchesServer` with `derived=1`. What a
// misbehaving server must not make the grid lose (the reference model's
// view, every op ending in one outcome) is judged by the model rules, not
// here.
//
//   Well-behaved (the control, and the modes that leave answers true):
//   pnpm property:test spec/server-modes.ts "?source=rest&latency=300&rows=60" --port 4790 --time-limit 4m
//   pnpm property:test spec/server-modes.ts "?shape=nested&source=rest&latency=300&rows=60&drafts=1&derived=1" --port 4790 --time-limit 4m
//   pnpm property:test spec/server-modes.ts "?source=rest&latency=300&rows=60&drafts=1&clients=2" --port 4790 --time-limit 4m
//   pnpm property:test spec/server-modes.ts "?source=rest&latency=300&rows=60&drafts=1&clients=2&draftKeys=taken" --port 4790 --time-limit 4m
//   Sticky replica, and each misbehaving fault (mix them in one URL):
//   pnpm property:test spec/server-modes.ts "?source=rest&latency=300&rows=60&drafts=1&replica=sticky&readLag=6" --port 4790 --time-limit 4m
//   pnpm property:test spec/server-modes.ts "?source=rest&latency=300&rows=60&drafts=1&lagRead=0.4&missingValues=0.5&normalize=1" --port 4790 --time-limit 4m
//   pnpm property:test spec/server-modes.ts "?source=rest&latency=300&rows=60&drafts=1&failAfter=0.3&recreate=0.5&lateApply=0.2&lateMs=600" --port 4790 --time-limit 4m
//   pnpm property:test spec/server-modes.ts "?source=rest&latency=300&rows=60&drafts=1&apply=arrival&reorder=0.5&failRate=0.2" --port 4790 --time-limit 4m
import { weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, filter, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy } from "./lib/actions.ts";
import { chevronClicks, grid, headerClicks } from "./lib/09-extra.ts";
import { draftCommit, draftEnter, levelRefetch } from "./lib/drafts.ts";
import { serverActions, serverPeerInserts } from "./lib/server-actions.ts";

export { noActionErrors, noConsoleErrors, noHttpErrorCodes, noUnhandledPromiseRejections } from "./lib/formulas.ts";
export { noNewUncaughtExceptions, noObserverErrors } from "./lib/09-extra.ts";
export {
  oneFocusCell, oneEditingCell, oneEditor, editorMatchesCell, uniqueRows, completeRows, emptyState, statusBand,
  bridgeCursorAgrees, bridgeEditingAgrees, bridgeHealthy,
} from "./properties/structure.ts";
export {
  settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows, settledDerivedMatchesServer,
} from "./properties/server-truth.ts";

export const serverModesActions = weighted([
  [10, wait],
  [200, waitWhileBusy],
  [150, serverActions],
  [40, serverPeerInserts],
  [150, grid(plainKeys)],
  [60, grid(typeToEdit)],
  [120, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [80, grid(cellClicks)],
  [40, chevronClicks],
  [15, headerClicks],
  [10, grid(filter)],
  [30, grid(levelRefetch)],
  [40, grid(draftEnter)],
  [20, grid(draftCommit)],
]);
