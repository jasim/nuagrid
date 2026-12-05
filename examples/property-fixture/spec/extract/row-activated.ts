// Reader for the row-activation rules (spec/properties/row-activated.ts):
// one cell, `ra`.
//
// Same rules as extract/core.ts: never throws (errors go to the action log
// and the "not ready" value is returned), digests not dumps, page-side state
// is idempotent.
//
// What it reads:
// - the `rowActivated` entries of the debug bridge's event log
//   (`window.__nuagridDebug.events()`) recorded since the previous read. The
//   last `seq` read is kept on `window` (`__nuagridRowActivatedSeen`), so it
//   starts again at zero in a new document; the log and its `seq` live for
//   the page's lifetime (src/debug.ts), so a remount does not reset them.
//   When the log's ring dropped entries the reader had not seen yet
//   (`unreadEvents`, event-ring.ts), `lost` is set and a rule that counts
//   events stands aside;
// - the live interaction configuration (`interactionConfig()`): its `mode`
//   and the gestures its `activeRow.activation.startsOn` names, `[]` when it
//   has none;
// - the cursor after the action, from the DOM: in a cell grid the cell with
//   `data-cell-status` `focus` or `editing`, in a row list the row whose
//   `data-row-interaction-status` is `cursor` or `cursor-selected`; with the
//   `data-row-kind` its row is rendered with (the cursor's row is always
//   mounted). Which of the two applies is the configuration's `mode`;
// - for each new event, the `data-row-kind` of its row as the DOM renders it
//   (`renderedKind`), "" when the level does not render it;
// - the level root that holds DOM focus.
//
// Bounds: only the first `MAX_EVENTS` new events of a state are listed
// (`count` has them all), and an event the ring dropped before it was read is
// not seen at all (`lost` is set). Both need hundreds of events between two
// states.
//
// Page-side code here uses plain loops: extractors run in a forced debugger
// pause, where a callback handed to a native browser method never runs.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type { JSON } from "@antithesishq/bombadil";
import { pageActionLog } from "../lib/custom.ts";
import { SEL, levelRoots, pathOf, rootOf } from "../lib/dom.ts";
import { pageSpecState } from "./core.ts";
import { unreadEvents, type RingEvent } from "./event-ring.ts";

/** One `rowActivated` event. `trigger` is `<kind>:<gesture>`, e.g. `pointer:click`, `keyboard:enter`. */
export type RaEvent = { seq: number; path: string; rowId: string; trigger: string; kind: string };

export type Ra = {
  /** A live runtime is mounted and the bridge answered. */
  ready: boolean;
  /** "cell-grid" or "row-list". */
  mode: string;
  /** The configured activation gestures ("click", "doubleClick", "enter"); [] without activation. */
  startsOn: string[];
  /** The new events, oldest first, at most `MAX_EVENTS`. */
  events: RaEvent[];
  /** How many new events there were. */
  count: number;
  /** Some events since the previous read were dropped from the log before they were read. */
  lost: boolean;
  /** The cursor's row (cell cursor in a cell grid, row cursor in a row list) and its rendered `data-row-kind` ("" when not rendered). */
  cursor: { path: string; rowId: string; kind: string } | null;
  /** Path of the level root that holds DOM focus, or null. */
  focusPath: string | null;
};

const MAX_EVENTS = 10;
const SEEN_KEY = "__nuagridRowActivatedSeen";
const NOT_READY: Ra = { ready: false, mode: "", startsOn: [], events: [], count: 0, lost: false, cursor: null, focusPath: null };

type Bridge = {
  runtime(): string;
  events(): RingEvent[];
  eventsDropped?(): number;
  interactionConfig?(): unknown;
};

/** The page-side memory: the last `seq` read, the dropped count then, and this state's answer (by `tick`). */
type Seen = { seq: number; dropped: number; tick: number; out: Ra | null };

export const ra = extract((state: State): JSON => {
  try {
    return compute(state) as unknown as JSON;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("extractor ra: " + String(e));
    } catch {
      // nothing left to do
    }
    return NOT_READY as unknown as JSON;
  }
});

/* eslint-disable @typescript-eslint/no-explicit-any */
function configOf(bridge: Bridge): { mode: string; startsOn: string[] } | null {
  const c = bridge.interactionConfig ? (bridge.interactionConfig() as any) : null;
  if (!c || typeof c.mode !== "string") return null;
  const a = c.activeRow && c.activeRow.activation;
  const startsOn: string[] = [];
  if (a && Array.isArray(a.startsOn)) for (const g of a.startsOn) startsOn.push(String(g));
  return { mode: c.mode, startsOn };
}

function triggerOf(t: any): string {
  return t && typeof t === "object" ? String(t.kind) + ":" + String(t.gesture) : String(t);
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function renderedKind(document: Document, window: Window, path: string, rowId: string): string {
  const esc = (window as unknown as { CSS: typeof CSS }).CSS.escape;
  for (const root of levelRoots(document)) {
    if (pathOf(root) !== path) continue;
    for (const row of Array.from(root.querySelectorAll(SEL.row + '[data-row-id="' + esc(rowId) + '"]'))) {
      if (rootOf(row) === root) return row.getAttribute("data-row-kind") ?? "";
    }
  }
  return "";
}

/**
 * The cursor as the DOM shows it (`SEL.cursorRow` in a row list, else
 * `SEL.cursorCell`, lib/dom.ts). The first match in document order: the grid
 * marks the cursor on one level at a time (its per-path mirrors are null off
 * the cursor's path).
 */
function domCursor(document: Document, rowList: boolean): Ra["cursor"] {
  const mark = document.querySelector(rowList ? SEL.cursorRow : SEL.cursorCell);
  const row = mark ? (rowList ? mark : mark.closest(SEL.row)) : null;
  const root = mark ? rootOf(mark) : null;
  if (!row || !root) return null;
  return { path: pathOf(root), rowId: row.getAttribute("data-row-id") ?? "", kind: row.getAttribute("data-row-kind") ?? "" };
}

function compute(state: State): Ra {
  const { document, window } = state;
  const bridge = (window as unknown as { __nuagridDebug?: Bridge }).__nuagridDebug;
  if (!bridge || !document.body) return NOT_READY;
  const w = window as unknown as Record<string, Seen | undefined>;
  const seen = w[SEEN_KEY] ?? (w[SEEN_KEY] = { seq: 0, dropped: 0, tick: -1, out: null });
  // One answer per captured state, so a second read of the same state does
  // not report the events again as read.
  const tick = pageSpecState(window).tick;
  if (seen.tick === tick && seen.out) return seen.out;

  const dropped = bridge.eventsDropped ? bridge.eventsDropped() : 0;
  const { fresh: unread, lost } = unreadEvents(bridge.events(), dropped, seen);
  const fresh: RaEvent[] = [];
  let count = 0;
  for (const e of unread) {
    if (e.type !== "rowActivated") continue;
    count += 1;
    if (fresh.length >= MAX_EVENTS) continue;
    const p = (e.payload ?? {}) as { activeRow?: { path?: string; rowId?: string }; trigger?: unknown };
    fresh.push({
      seq: e.seq ?? 0,
      path: String(p.activeRow?.path ?? ""),
      rowId: String(p.activeRow?.rowId ?? ""),
      trigger: triggerOf(p.trigger),
      kind: "",
    });
  }

  // The kind of each event's row, as the screen renders it.
  for (const ev of fresh) ev.kind = renderedKind(document, window, ev.path, ev.rowId);

  const config = configOf(bridge);
  const ready = bridge.runtime() === "live" && config !== null;
  const cursor = domCursor(document, config !== null && config.mode === "row-list");
  const a = document.activeElement;
  const focusPath = a && a.matches(SEL.root) ? pathOf(a) : null;

  const out: Ra = {
    ready,
    mode: config ? config.mode : "",
    startsOn: config ? config.startsOn : [],
    events: fresh,
    count,
    lost,
    cursor,
    focusPath,
  };
  seen.tick = tick;
  seen.out = out;
  return out;
}
