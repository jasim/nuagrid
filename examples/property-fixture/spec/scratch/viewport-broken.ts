// Scratch spec: breaks the test page on purpose, one way per run, to show
// each viewport rule (properties/viewport.ts) can fail. Each break plays a
// grid that mishandles a resize or a load, from outside the grid, after
// React renders: it presses Escape, blurs or scrolls. The grid's source and
// the fixture's src/ are unchanged.
//
// The break is chosen by the `break` URL parameter, which the page ignores,
// and is installed by the first extractor run in each document (as in
// spec/scratch/virt-broken.ts).
//
//   node scripts/property.mjs test spec/scratch/viewport-broken.ts "?shape=flat&vh=300&vw=400&break=<kind>" --port 4830 --time-limit 2m --keep-going
//   node scripts/property.mjs test spec/scratch/viewport-broken.ts "?shape=flat&vh=300&vw=400&source=rest&latency=200&break=<kind>" --port 4830 --time-limit 2m --keep-going
//
// Kind, what it plays, the rule it must fail (the last two need
// `source=rest`, whose refetches and sorts go through `refreshing`):
//
//   resize-close-editor  a resize of the scroll box presses Escape in an open
//                        editor                                              editorKeptAcrossResize
//   resize-blur          a resize of the scroll box blurs the focused element focusKeptAcrossResize
//   refetch-scroll-top   a level leaving `refreshing` scrolls the box to the
//                        top (a window redrawn from offset 0)                scrollKeptOnSameOrderRefetch
//   load-reveal-cursor   a level entering or leaving `refreshing` scrolls the
//                        cursor cell into view                               cursorPinnedThroughLoad
//
// A row that unmounts is `pinnedRowsMounted`'s failure, shown by
// virt-broken.ts (`row-window-no-pin`).
import { always } from "@antithesishq/bombadil";
import { extract, weighted } from "@antithesishq/bombadil/browser";
import { plainKeys, typeInEditor, typeToEdit, wait, waitWhileBusy } from "../lib/actions.ts";
import { grid } from "../lib/09-extra.ts";
import { pageActionLog } from "../lib/custom.ts";
import { levelRefetch } from "../lib/drafts.ts";
import { scrolls, viewportCellClicks } from "../lib/virtualization-actions.ts";
import { viewportResizes, whileEditing, whileLoading, whileScrolledAway } from "../lib/viewport-actions.ts";

export { noActionErrors } from "../lib/formulas.ts";
export {
  editorKeptAcrossResize, focusKeptAcrossResize, scrollKeptOnSameOrderRefetch, cursorPinnedThroughLoad,
} from "../properties/viewport.ts";

export const viewportBrokenActions = weighted([
  [10, wait],
  [150, waitWhileBusy],
  [200, grid(scrolls)],
  [150, grid(plainKeys)],
  [40, grid(typeToEdit)],
  [60, grid(typeInEditor)],
  [80, grid(viewportCellClicks)],
  [30, grid(viewportResizes)],
  [30, grid(levelRefetch)],
  [150, grid(whileEditing)],
  [120, grid(whileScrolledAway)],
  [150, grid(whileLoading)],
]);

type W = Window & { __viewportBreak?: string };

const ROOT0 = '[data-grid-part="root"][data-grid-depth="0"]';
const BOX = '[data-testid="viewport-scroller"][data-viewport="box"]';

function onBoxResize(document: Document, window: Window, run: () => void): void {
  const box = document.querySelector<HTMLElement>(BOX);
  if (!box) return;
  // Compare sizes rather than skip the first callback: an observer made
  // during Bombadil's paused extractor run does not always get the initial
  // observation, and a content-box change (a scrollbar appearing) is no
  // resize either.
  const sizeOf = () => box.offsetWidth + "x" + box.offsetHeight;
  let last = sizeOf();
  const RO = (window as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver;
  new RO(() => {
    const now = sizeOf();
    if (now === last) return;
    last = now;
    run();
  }).observe(box);
}

/** Calls `run(leaving)` whenever a level root enters or leaves `refreshing`. */
function onRefreshing(document: Document, window: Window, run: (leaving: boolean) => void): void {
  const MO = (window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver;
  new MO((records) => {
    for (const r of records) {
      const el = r.target as Element;
      if (el.getAttribute("data-grid-part") !== "root") continue;
      const was = r.oldValue === "refreshing";
      const is = el.getAttribute("data-grid-status") === "refreshing";
      if (was !== is) run(was);
    }
  }).observe(document.body, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["data-grid-status"] });
}

function cursorCell(document: Document): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-grid-part="cell"][data-cell-status="focus"]');
}

function install(document: Document, window: Window, kind: string): void {
  switch (kind) {
    case "resize-close-editor":
      onBoxResize(document, window, () => {
        const input = document.querySelector('[data-grid-part="editor-overlay"] input, [data-grid-part="editor-overlay"] textarea');
        if (input) input.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      return;
    case "resize-blur":
      onBoxResize(document, window, () => {
        const a = document.activeElement as HTMLElement | null;
        if (a && a !== document.body) a.blur();
      });
      return;
    case "refetch-scroll-top":
      onRefreshing(document, window, (leaving) => {
        const box = document.querySelector(BOX);
        if (leaving && box) box.scrollTop = 0;
      });
      return;
    case "load-reveal-cursor":
      onRefreshing(document, window, () => {
        cursorCell(document)?.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
      return;
    default:
      throw new Error("unknown break " + kind);
  }
}

/** Installs the break once per document; reports which. */
const viewportBreak = extract((state) => {
  const { document, window } = state;
  try {
    const w = window as W;
    const kind = new URLSearchParams(window.location.search).get("break") ?? "";
    if (!document.body || !document.querySelector(ROOT0)) return w.__viewportBreak ?? "";
    if (w.__viewportBreak === undefined) {
      w.__viewportBreak = kind;
      if (kind) install(document, window, kind);
    }
    return w.__viewportBreak;
  } catch (e) {
    try {
      pageActionLog(state.window).errors.push("viewportBreak: " + String(e));
    } catch {
      // nothing left to do
    }
    return "error";
  }
});

/** The break was installed without an error (and keeps the extractor in the run). */
export const viewportBreakInstalled = always(() => viewportBreak.current !== "error");
