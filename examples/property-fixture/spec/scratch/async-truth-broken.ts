// Breaks the page on purpose, one way per run (`break=<mode>` in the URL),
// to show each async-truth rule (properties/async-truth.ts) can fail. Test
// code only: one custom action wraps a test-only page view once per server
// (a remount builds a new one) so it misreports; the grid and the fake
// server are untouched. Each run should trip its rule well within 2
// minutes:
//
//   node scripts/property.mjs test spec/scratch/async-truth-broken.ts "?source=rest&latency=200&drafts=1&break=refused-saved" --port 4782 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/async-truth-broken.ts "?source=rest&latency=200&drafts=1&break=double-key" --port 4782 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/async-truth-broken.ts "?source=rest&latency=200&break=flip-writes" --port 4782 --time-limit 2m --keep-going
//
// Modes, and the rule each should trip. An unknown or missing mode is an
// action error (`noActionErrors`), never a clean run.
// - `refused-saved`: the insert log (`window.__nuagridFixtureInserts`)
//   reports every saved insert of the newest runtime as refused, as R4
//   leaves it: the server stored the row and the source says it failed
//   (`insertOutcomeMatchesServer`).
// - `double-key`: the server view's `rows(levelKey)` repeats a level's first
//   row, as the server would hold it after the grid sent one key twice
//   (`serverOneRowPerKey`, on every level the grid called).
// - `flip-writes`: the server view's ledger reports every stored grid write
//   as refused, so the grid's `agreed` events meet writes the server
//   refused (`reconcileMatchesLedger`).
//
// The mix per mode: draft saves for the two insert modes, the grid's own
// edits and host writes for `flip-writes`; no refetches, sorts, filters or
// out-of-band changes.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { cellClicks, plainKeys, typeInEditorByColumn, typeToEdit, wait, waitWhileBusy } from "../lib/actions.ts";
import { grid } from "../lib/09-extra.ts";
import { customAction } from "../lib/custom.ts";
import { draftCommit, draftEnter, draftSetCell } from "../lib/drafts.ts";
import { hostWriteAction } from "../lib/host.ts";
import { q } from "../lib/reach.ts";
import { newestRuntimeId } from "../extract/lifecycle.ts";
import type { InsertRecord } from "../../src/insert-log-view.ts";

export { noActionErrors } from "../lib/formulas.ts";
export { insertOutcomeMatchesServer, serverOneRowPerKey, reconcileMatchesLedger } from "../properties/async-truth.ts";

const FLAG = "__nuagridAsyncTruthBroken";
/** Set once the insert log is wrapped (it lives for the page's lifetime, unlike the server view). */
const INSERTS_FLAG = "__nuagridAsyncTruthInsertsBroken";

/* eslint-disable @typescript-eslint/no-explicit-any */
function wrap(view: Record<string, any>, overrides: Record<string, (...args: any[]) => unknown>): Record<string, any> {
  const wrapped: Record<string, any> = Object.create(null);
  for (const k of Object.keys(view)) wrapped[k] = (...args: unknown[]) => view[k](...args);
  return Object.assign(wrapped, overrides);
}

const install = customAction("break:async-truth", (_document, window, mode: string) => {
  if (MODES.indexOf(mode) < 0) throw new Error("unknown break mode: " + JSON.stringify(mode));
  const w = window as unknown as Record<string, any>;
  const server = w.__nuagridFixtureServer;
  // A remount builds a new server view; break that one too.
  if (!server || w[FLAG] === server) return true;
  if (mode === "refused-saved") {
    const inserts = window.__nuagridFixtureInserts;
    if (inserts && !w[INSERTS_FLAG]) {
      window.__nuagridFixtureInserts = {
        all: () => {
          const newest = newestRuntimeId(window);
          const out: InsertRecord[] = [];
          for (const r of inserts.all()) out.push(r.runtime === newest && r.status === "saved" ? { ...r, status: "refused", savedKey: null } : r);
          return out;
        },
      };
      w[INSERTS_FLAG] = true;
    }
    w[FLAG] = server;
    return true;
  }
  const broken = wrap(server, mode === "double-key"
    ? {
        rows: (levelKey: string) => {
          const rows = server.rows(levelKey);
          return rows && rows.length > 0 ? [...rows, rows[0]] : rows;
        },
      }
    : {
        ledger: (since: number) =>
          server.ledger(since).map((e: any) => (e.origin === "grid" && e.kind === "write" && e.outcome === "stored" ? { ...e, outcome: "refused" } : e)),
      });
  w.__nuagridFixtureServer = broken;
  w[FLAG] = broken;
  return true;
});

function mode(): string {
  return q().break ?? "";
}

/** Draft saves: reach the draft row, fill it, commit it. */
const draftSaves = weighted([
  [10, wait],
  [150, waitWhileBusy],
  [60, grid(plainKeys)],
  [80, grid(draftEnter)],
  [60, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [60, grid(draftSetCell)],
  [40, grid(draftCommit)],
]);

/** The grid's own edits and host writes. */
const ownWrites = weighted([
  [10, wait],
  [150, waitWhileBusy],
  [100, grid(plainKeys)],
  [60, grid(typeToEdit)],
  [100, grid(typeInEditorByColumn({ name: "text", qty: "number", price: "number", due: "date", color: "select" }))],
  [60, grid(cellClicks)],
  [60, grid(actions(() => [hostWriteAction("cursor", "name", 0), hostWriteAction("cursor", "qty", 1)]))],
]);

const MODES = ["refused-saved", "double-key", "flip-writes"];

export const brokenActions = weighted([
  [5, actions(() => [install(mode())])],
  [300, draftSaves.when(() => mode() === "refused-saved" || mode() === "double-key")],
  [300, ownWrites.when(() => mode() === "flip-writes")],
]);
