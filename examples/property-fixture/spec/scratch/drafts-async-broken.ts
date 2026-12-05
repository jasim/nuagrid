// Breaks the page on purpose, one way per run (`break=<mode>` in the URL),
// to show each drafts-under-async rule (properties/drafts-async.ts) can
// fail. Test code only: one custom action wraps a test-only page view once
// (the insert log and the debug bridge live for the page's lifetime) so it
// misreports; the grid and its data sources are untouched. Each run should
// trip its rule well within 2 minutes:
//
//   node scripts/property.mjs test spec/scratch/drafts-async-broken.ts "?drafts=1&source=memory&memoryLatency=1&latency=200&break=committed-refused" --port 4792 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/drafts-async-broken.ts "?drafts=1&source=rest&latency=200&failRate=0.5&break=hide-refused" --port 4792 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/drafts-async-broken.ts "?drafts=1&source=memory&memoryLatency=1&latency=200&break=hide-saved-rows" --port 4792 --time-limit 2m --keep-going
//
// Modes, and the rule each should trip. An unknown or missing mode is an
// action error (`noActionErrors`), never a clean run.
// - `committed-refused`: the insert log (`window.__nuagridFixtureInserts`)
//   reports every saved insert of the newest runtime (`newestRuntimeId`) as refused, so the
//   grid's `saved` event meets an insert the source refused, as R7
//   looks from the other side (`draftEventsMatchInsert`).
// - `hide-refused`: the insert log leaves out every refused insert, so each
//   `failed` event (a `failRate` refusal) has no insert behind it,
//   as when the grid refuses a reused key before the source (R9,
//   `draftKeyUnique`).
// - `hide-saved-rows`: the debug bridge's `levels()` leaves out every data
//   row whose key the insert log reports saved, so a saved draft's row is
//   not held by its level once quiet (`savedInsertHeld`, `source=memory`).
//
// The mix: draft saves only (reach the draft row, fill it, commit it), no
// refetches, filters, page turns or removals.
import { weighted, actions } from "@antithesishq/bombadil/browser";
import { plainKeys, typeInEditorByColumn, wait, waitWhileBusy } from "../lib/actions.ts";
import { grid } from "../lib/09-extra.ts";
import { customAction } from "../lib/custom.ts";
import { draftCommit, draftEnter, draftSetCell } from "../lib/drafts.ts";
import { q } from "../lib/reach.ts";
import { newestRuntimeId } from "../extract/lifecycle.ts";
import type { InsertRecord } from "../../src/insert-log-view.ts";

export { noActionErrors } from "../lib/formulas.ts";
export { draftEventsMatchInsert, draftKeyUnique, savedInsertHeld } from "../properties/drafts-async.ts";

const FLAG = "__nuagridDraftsAsyncBroken";
const MODES = ["committed-refused", "hide-refused", "hide-saved-rows"];

/* eslint-disable @typescript-eslint/no-explicit-any */
function wrap(view: Record<string, any>, overrides: Record<string, (...args: any[]) => unknown>): Record<string, any> {
  const wrapped: Record<string, any> = Object.create(null);
  for (const k of Object.keys(view)) wrapped[k] = (...args: unknown[]) => view[k](...args);
  return Object.assign(wrapped, overrides);
}

const install = customAction("break:drafts-async", (_document, window, mode: string) => {
  if (MODES.indexOf(mode) < 0) throw new Error("unknown break mode: " + JSON.stringify(mode));
  const w = window as unknown as Record<string, any>;
  if (w[FLAG]) return true;
  if (mode === "hide-saved-rows") {
    const bridge = w.__nuagridDebug;
    const host = w.__nuagridHost;
    const log = window.__nuagridFixtureInserts;
    if (!bridge || !host || !log) return false;
    w.__nuagridDebug = wrap(bridge, {
      levels: () => {
        const saved: Record<string, true> = {};
        const newest = newestRuntimeId(window);
        for (const r of log.all()) if (r.runtime === newest && r.status === "saved") saved[r.path + "\n" + (r.savedKey ?? r.rowKey)] = true;
        const out: any[] = [];
        for (const level of bridge.levels()) {
          const rows: any[] = [];
          for (const row of level.rows) if (!(row.kind === "data" && saved[level.path + "\n" + String(host.rowKeyOfRowId(row.id))])) rows.push(row);
          out.push({ ...level, rows });
        }
        return out;
      },
    });
    w[FLAG] = true;
    return true;
  }
  const inserts = window.__nuagridFixtureInserts;
  if (!inserts) return false;
  window.__nuagridFixtureInserts = {
    all: () => {
      const newest = newestRuntimeId(window);
      const out: InsertRecord[] = [];
      for (const r of inserts.all()) {
        if (r.runtime !== newest) {
          out.push(r);
          continue;
        }
        if (mode === "hide-refused" && r.status === "refused") continue;
        if (mode === "committed-refused" && r.status === "saved") out.push({ ...r, status: "refused", savedKey: null });
        else out.push(r);
      }
      return out;
    },
  };
  w[FLAG] = true;
  return true;
});
/* eslint-enable @typescript-eslint/no-explicit-any */

function mode(): string {
  return q().break ?? "";
}

export const brokenActions = weighted([
  [5, actions(() => [install(mode())])],
  [10, wait],
  [150, waitWhileBusy],
  [60, grid(plainKeys)],
  [80, grid(draftEnter)],
  [60, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [60, grid(draftSetCell)],
  [40, grid(draftCommit)],
]);
