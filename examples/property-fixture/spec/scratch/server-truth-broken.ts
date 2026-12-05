// Breaks the page on purpose, one way per run (`break=<mode>` in the URL),
// to show each server-truth rule (properties/server-truth.ts) can fail.
// Test code only: one custom action installs the break once per server (a
// remount builds a new one); the grid is untouched. Each run should trip
// its rule well within 2 minutes:
//
//   node scripts/property.mjs test spec/scratch/server-truth-broken.ts "?source=rest&latency=200&break=drop-writes" --port 4771 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/server-truth-broken.ts "?source=rest&latency=200&drafts=1&break=store-then-refuse" --port 4771 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/server-truth-broken.ts "?source=rest&latency=200&drafts=1&break=drop-inserts" --port 4771 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/server-truth-broken.ts "?source=rest&latency=200&break=twice" --port 4771 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/server-truth-broken.ts "?source=rest&latency=200&break=hide-outside" --port 4771 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/server-truth-broken.ts "?source=rest&latency=200&apply=arrival&reorder=0.5&break=reverse" --port 4771 --time-limit 2m --keep-going
//
// Modes, and the rule each should trip. A mode named after a server fault
// sets that fault (`setFault`, src/sources/rest.ts). An unknown or missing
// mode is an action error (`noActionErrors`), never a clean run.
// - `drop-writes`: the server answers writes as saved without storing them;
//   the grid keeps the written value (`settledEqualsServer`).
// - `store-then-refuse`: the server stores a draft's insert, then answers
//   it with an error: the server holds a row the grid never shows, beside
//   the failed draft (`settledShowsServerRows`, "server row not shown").
// - `drop-inserts`: the server answers a draft's insert with the row without
//   storing it: the grid shows a row the server does not hold
//   (`settledEqualsServer`, "not on server").
// - `twice`: the debug bridge reports the root level's first data row twice
//   (a duplicate only the grid could make, and it is not changed for tests:
//   this shows the predicate reads the right rows) (`settledNoDuplicateRows`).
// - `hide-outside`: the server view reports no out-of-band change in its
//   level summaries, so every level counts as told at once: an out-of-band
//   change is compared before any refetch carried it, which is documented
//   behaviour, not a grid bug. It shows the told rule is what keeps the
//   rules quiet about it (`settledEqualsServer`, `settledShowsServerRows`).
// - `reverse`: no break. The server takes writes in on arrival and holds
//   some answers until a later call to the level is answered
//   (`apply=arrival&reorder=0.5`), and the mix writes the cursor's `name`
//   cell again and again through the host, clicking now and then to leave a
//   cell behind, so two writes to one cell are taken in one order and
//   answered in the other (R5): the server holds the later write, and the
//   grid shows the earlier answer (`settledEqualsServer`, naming the last
//   accepted write). This tripped because of the grid's own handling of a
//   superseded write's answer, so it was R5's first evidence too. The REST
//   source now sends one commit at a time per level (core/sync/DESIGN.md), so two writes to one
//   cell are never out together and this mode should go clean.
//
// Evidence that the break or race happened, in the `serverTruth` cell
// (`bombadil browser inspect` on the trace): `gridFaults` counts answered
// grid calls per fault name (`drop-writes`, `drop-inserts`,
// `store-then-refuse`), `reversedWrites` the writes answered in another
// order than the server took them in.
//
// The mix per mode. A refetch carries the server's rows back and heals an
// injected divergence (a dropped write or insert, a stored row the grid was
// told failed), so the fault modes and `twice` run the grid's own edits,
// host writes and draft saves, with no refetches, sorts, filters or
// out-of-band changes. `hide-outside` needs out-of-band changes, so it runs
// the server-truth reach mix.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy } from "../lib/actions.ts";
import { grid } from "../lib/09-extra.ts";
import { customAction } from "../lib/custom.ts";
import { draftCommit, draftEnter, draftSetCell } from "../lib/drafts.ts";
import { hostWriteAction } from "../lib/host.ts";
import { q } from "../lib/reach.ts";
import { serverTruthActions } from "../reach/server-truth.ts";

export { noActionErrors } from "../lib/formulas.ts";
export { settledEqualsServer, settledShowsServerRows, settledNoDuplicateRows } from "../properties/server-truth.ts";

const FLAG = "__nuagridServerTruthBroken";

const install = customAction("break:server-truth", (_document, window, mode: string) => {
  const m = Object.prototype.hasOwnProperty.call(MODES, mode) ? MODES[mode]! : null;
  if (!m) throw new Error("unknown break mode: " + JSON.stringify(mode));
  const w = window as unknown as Record<string, any>;
  const server = w.__nuagridFixtureServer;
  // A remount builds a new server view; break that one too.
  if (w[FLAG] === server && server) return true;
  w[FLAG] = server;
  if (m.fault && server) server.setFault(mode);
  if (mode === "twice" && w.__nuagridDebug && !w.__nuagridDebug.__twice) {
    const real = w.__nuagridDebug;
    const wrapped: Record<string, any> = Object.create(null);
    for (const k of Object.keys(real)) wrapped[k] = (...args: unknown[]) => real[k](...args);
    wrapped.__twice = true;
    wrapped.levels = () =>
      real.levels().map((l: any, i: number) => {
        if (i !== 0) return l;
        const first = l.rows.find((r: any) => r.kind === "data");
        return first ? { ...l, rows: [...l.rows, first] } : l;
      });
    w.__nuagridDebug = wrapped;
  }
  if (mode === "hide-outside" && server) {
    const wrapped: Record<string, any> = Object.create(null);
    for (const k of Object.keys(server)) wrapped[k] = (...args: unknown[]) => server[k](...args);
    wrapped.level = (levelKey: string) => ({ ...server.level(levelKey), lastOutside: 0 });
    w.__nuagridFixtureServer = wrapped;
    w[FLAG] = wrapped;
  }
  return true;
});

function mode(): string {
  return q().break ?? "";
}

/** The grid's own edits and draft saves; no out-of-band changes, no refetches, sorts or filters. */
const ownCalls = weighted([
  [10, wait],
  [200, waitWhileBusy],
  [150, grid(plainKeys)],
  [60, grid(typeToEdit)],
  [120, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [80, grid(cellClicks)],
  [40, grid(actions(() => [hostWriteAction("cursor", "name", 0), hostWriteAction("cursor", "qty", 1)]))],
  [20, grid(draftEnter)],
  [30, grid(draftSetCell)],
  [15, grid(draftCommit)],
]);

/**
 * Host writes of both values to the cursor's `name` cell, and a click now
 * and then that moves the cursor and leaves a reversed cell behind; waits
 * give quiet time between writes.
 */
const sameCellWrites = weighted([
  [60, wait],
  [200, waitWhileBusy],
  [20, grid(cellClicks)],
  [30, grid(actions(() => [hostWriteAction("cursor", "name", 0), hostWriteAction("cursor", "name", 1)]))],
]);

/** Each mode's mix, and whether it is the server fault of that name (`setFault`). */
const MODES: Record<string, { mix: typeof ownCalls; fault: boolean }> = {
  "drop-writes": { mix: ownCalls, fault: true },
  "drop-inserts": { mix: ownCalls, fault: true },
  "store-then-refuse": { mix: ownCalls, fault: true },
  twice: { mix: ownCalls, fault: false },
  "hide-outside": { mix: serverTruthActions, fault: false },
  reverse: { mix: sameCellWrites, fault: false },
};

export const brokenActions = weighted([
  [5, actions(() => [install(mode())])],
  ...Object.keys(MODES).map((name): [number, typeof ownCalls] => [300, MODES[name]!.mix.when(() => mode() === name)]),
]);
