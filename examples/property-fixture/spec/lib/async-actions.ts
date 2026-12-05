// Disruptors for the async-truth spec (spec/async-truth.ts): actions offered
// only while a stateful moment is open, read from the `asyncTruth` reader
// (extract/async-truth.ts, `openMoments`, which follows the fake server's
// ledger; what a moment is, and what closes one, is its doc). Each
// generator returns nothing while its moment is closed (as
// `whenRootIdle` in lib/paging-actions.ts holds its actions back), and each
// handler of this file checks the moment again in the page with the same
// `openMoments` and counts a miss (lib/custom.ts) when it closed meanwhile.
//
// - `rewritePending`: `host:rewrite-pending(valueIdx)`, a host cell write:
//   the host's `writeCell` (through `window.__nuagridHost`) on the cell
//   whose grid write arrived last and is still unanswered at the server,
//   with a fixed value (`REWRITE_VALUES`; the other one when the pending
//   write carries it). Two writes to one cell are then in flight; with
//   `reorder` they are answered in reverse (R5). The editor's own cell is
//   left alone (a host write there has its own documented meaning, owner
//   ruling 28). It keeps no host log (lib/host.ts).
// - `outsideWritePending`: `async:outside-write-pending`, an out-of-band
//   write (`outsideWrite`, src/sources/server-store.ts) of the fixed
//   `OUTSIDE_VALUES` value to the cell whose grid write arrived last and is
//   unanswered, so the server takes another user's write between the grid's
//   write and its answer.
// - `createRowWhileFetching`: `async:create-row(path)`, the host's
//   `level(path).createRow` while a grid fetch of that level is unanswered.
//   The new row copies the columns of the level's first data row, with a
//   fresh key `a-N` (a page counter, so a replay makes the same keys) and
//   `name` "async row". The server reads the fetch before it takes the
//   insert in, and with `reorder` may answer it after (R3, insert half).
//   The draft row cannot do this: a draft commit is refused while its level
//   is not ready (runtime/drafts.ts), and a refetch makes it `refreshing`.
// - `removeWhileFetching`: lib/host.ts's `host:remove-row` (piece E4) on the
//   row after the cursor's and on a child level's row, while a grid fetch is
//   unanswered. The server reads the fetch before it takes the delete in,
//   and with `reorder` may answer it after (R3, delete half). The handler is
//   E4's; it records in the host log and does not check the moment again.
// - `refetchWhileInserting`: `level:refetch` (lib/drafts.ts) of a level with
//   a grid insert unanswered (a saving draft, a created row). The server
//   reads the fetch after it took the insert in, and with `reorder` may
//   answer it first (R4).
// - `waitWhileQuiet`: `Wait` while the page is quiet, so quiet states last
//   long enough for the quiet-only rules (lib/quiet.ts) to compare.
// - `refetchUntoldWhenQuiet`: lib/server-actions.ts's `serverRefetch` (a
//   refetch of each level an out-of-band change has not reached), offered
//   only while the page is quiet. A level is told only by an answered fetch
//   that is its latest, so a refetch offered while one is in flight
//   supersedes it, and offered every state it kept the level untold and
//   the grid on its first, never-answered load for the whole run (batch 7).
// - `betweenRaces(gen)`: `gen` held back while a race is in flight (the
//   reader's `racing`), so a race settles into a quiet state the settled
//   rules compare.
//
// Generators run in Boa; handlers in the page.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator, JSON } from "@antithesishq/bombadil";
import type { OutsideResult, OutsideTarget } from "../../src/sources/server-store.ts";
import { asyncTruth, openMoments, type AsyncTruth, type OpenCall, type Server } from "../extract/async-truth.ts";
import { customAction } from "./custom.ts";
import { refetchLevel } from "./drafts.ts";
import { ctxOf, editorOf, hostAction, hostRemoveRowAction } from "./host.ts";
import { quietState } from "./quiet.ts";
import { OUTSIDE_VALUES, serverRefetch } from "./server-actions.ts";
import { sameValue } from "./values.ts";

type Gen = ActionGenerator<ActionTemplate>;

/** Two fixed values per column for `host:rewrite-pending` (valid for each column's kind). */
export const REWRITE_VALUES: Record<string, [JSON, JSON]> = {
  name: ["rewrite-a", "rewrite-b"],
  qty: [31, 32],
  price: [4100, 4200],
  due: ["2026-03-01", "2026-03-02"],
  color: [2, 3],
  done: [true, false],
};

const ROW_SEQ = "__nuagridAsyncRowSeq";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Runtime = { registeredLevels(): ReadonlyArray<{ path: string }>; level(path: string): any };
type Host = { runtime(): Runtime | null; makeRowId(path: string, rowKey: string): string };
type Page = { server: Server & { outsideWrite(target: OutsideTarget, colId: string, value: unknown): OutsideResult }; host: Host; runtime: Runtime };

function at(): AsyncTruth | null {
  return asyncTruth.current as unknown as AsyncTruth | null;
}

function page(window: Window): Page | null {
  const w = window as unknown as { __nuagridFixtureServer?: Page["server"]; __nuagridHost?: Host };
  const server = w.__nuagridFixtureServer;
  const host = w.__nuagridHost;
  const runtime = host ? host.runtime() : null;
  if (!server || typeof server.ledger !== "function" || !host || !runtime) return null;
  return { server, host, runtime };
}

/** The grid write that arrived last and is unanswered. */
function latestWrite(p: Page): OpenCall | null {
  for (const c of openMoments(p.server, p.runtime)) if (c.kind === "write") return c;
  return null;
}

const rewrite = hostAction("host:rewrite-pending", (document, window, valueIdx: number) => {
  const p = page(window);
  if (!p) return false;
  const ctx = ctxOf(document, window);
  const ed = ctx ? editorOf(ctx) : null;
  let cell: OpenCall | null = null;
  let rowId = "";
  for (const c of openMoments(p.server, p.runtime)) {
    if (c.kind !== "write") continue;
    rowId = p.host.makeRowId(c.path, c.rowKey);
    if (ed && ed.path === c.path && ed.rowId === rowId && ed.colId === c.colId) continue;
    cell = c;
    break;
  }
  if (!cell) return false;
  const values = REWRITE_VALUES[cell.colId];
  if (!values) return false;
  let value = values[valueIdx === 1 ? 1 : 0];
  if (sameValue(value, cell.value)) value = values[valueIdx === 1 ? 0 : 1];
  try {
    p.runtime.level(cell.path).writeCell({ rowId, colId: cell.colId }, value);
  } catch {
    // The row left the level (a refetch, a filter) since the write was sent.
    return false;
  }
  return true;
});

const outsideWrite = customAction("async:outside-write-pending", (_document, window) => {
  const p = page(window);
  const cell = p ? latestWrite(p) : null;
  if (!p || !cell) return false;
  let value: unknown = undefined;
  for (const [colId, v] of OUTSIDE_VALUES) if (colId === cell.colId) value = v;
  if (value === undefined) return false;
  return p.server.outsideWrite({ rowKey: cell.rowKey }, cell.colId, value).ok === true;
});

const createRow = customAction("async:create-row", (_document, window, path: string) => {
  const p = page(window);
  if (!p) return false;
  let fetching = false;
  for (const c of openMoments(p.server, p.runtime)) if (c.kind === "fetch" && c.path === path) fetching = true;
  if (!fetching) return false;
  let level: any;
  let template: any;
  try {
    level = p.runtime.level(path);
    for (const n of level.data.state().snapshot.nodes) {
      if (!n.kind) {
        template = n;
        break;
      }
    }
  } catch {
    return false;
  }
  if (!level || !template) return false;
  const w = window as unknown as Record<string, number>;
  const rowKey = "a-" + (w[ROW_SEQ] = (w[ROW_SEQ] ?? 0) + 1);
  const node = { rowKey, levelName: template.levelName, columns: { ...template.columns, id: rowKey, name: "async row" } };
  // The answer (a refused insert, a key the grid already holds) is the
  // rules' business, not the action's.
  Promise.resolve(level.createRow(node)).catch(() => {});
  return true;
});
/* eslint-enable @typescript-eslint/no-explicit-any */

/** `host:rewrite-pending` with each value index, while a grid write is unanswered. */
export const rewritePending: Gen = actions(() => {
  const x = at();
  return x && x.writePending.length > 0 ? [rewrite(0), rewrite(1)] : [];
});

/** `async:outside-write-pending`, while a grid write is unanswered. */
export const outsideWritePending: Gen = actions(() => {
  const x = at();
  return x && x.writePending.length > 0 ? [outsideWrite()] : [];
});

/** `async:create-row` on each level with a grid fetch unanswered. */
export const createRowWhileFetching: Gen = actions(() => {
  const x = at();
  return x ? x.fetchPending.map((path) => createRow(path)) : [];
});

/** `host:remove-row` on the next row and a child level's row, while a grid fetch is unanswered. */
export const removeWhileFetching: Gen = actions(() => {
  const x = at();
  return x && x.fetchPending.length > 0 ? [hostRemoveRowAction("next"), hostRemoveRowAction("child")] : [];
});

/** `level:refetch` of each level with a grid insert unanswered. */
export const refetchWhileInserting: Gen = actions(() => {
  const x = at();
  return x ? x.insertPending.map((path) => refetchLevel(path)) : [];
});

/** `Wait` while the page is quiet. */
export const waitWhileQuiet: Gen = actions(() => (quietState().quiet ? ["Wait"] : []));

/** `level:refetch` of every level an out-of-band change has not reached, while the page is quiet. */
export const refetchUntoldWhenQuiet: Gen = serverRefetch.when(() => quietState().quiet);

/** `gen`, held back while a race is in flight (`racing`). */
export function betweenRaces(gen: Gen): Gen {
  return gen.when(() => {
    const x = at();
    return !x || !x.racing;
  });
}
