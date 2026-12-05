// Actions for the viewport rules (properties/viewport.ts): a host resize of
// the scroll box, and three generators that each hold one stateful moment
// open by offering the changes that disturb it, and nothing while the
// moment is closed.
//
// - `viewport:resize(h, w)`: sets the inline height and width of the
//   fixture's scroll box (`[data-testid=viewport-scroller]` with
//   `data-viewport="box"`, present with `vh` and `vw`), as a host resizes
//   the container it gives the grid; the grid sees it through its
//   ResizeObserver. A miss without the box (the page scrolls) or when the
//   box already has that size. The pairs are fixed.
// - The moments, read from the virtualization reader (`virt`) and the level
//   status reader, never from the URL query (a generator may see it empty):
//   - `whileEditing`: an editor is open while the viewport is scrolled on
//     either axis (an editor on a row or column far from the origin);
//   - `whileScrolledAway`: the cursor exists but its cell is not in view
//     (`virt.cursor.hidden !== null`), so the grid must keep it pinned;
//   - `whileLoading`: a level is loading or refreshing (a REST sort, filter
//     or refetch in flight, or a child level loading) while the viewport
//     is scrolled down.
//   The disruptors are existing actions, imported. A spec weighs each
//   generator high (the design: `whileEditing` about 150,
//   `whileScrolledAway` about 120, `whileLoading` about 150), since each
//   offers nothing outside its moment.
//
// Generators run in Bombadil's Boa engine; handlers in the page.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { scrollElement, virt, type Out } from "../extract/virtualization.ts";
import { chords, levelLoading, plainKeys } from "./actions.ts";
import { customAction, nextFrame } from "./custom.ts";
import { levelRefetch } from "./drafts.ts";
import { hostExpansion, hostRefetch, hostWrite } from "./host.ts";
import { serverRefetch, serverWrites } from "./server-actions.ts";
import { RESIZE_ACTION } from "./viewport-names.ts";
import {
  scrolledDown, scrolls, sorts, toggles, viewportChevronClicks, viewportHeaderClicks,
} from "./virtualization-actions.ts";

type Gen = ActionGenerator<ActionTemplate>;

/** (height, width) pairs for `viewport:resize`, in px: smaller, the usual 300 x 400, taller, wider, narrower. */
const SIZES: Array<[number, number]> = [
  [200, 300],
  [300, 400],
  [480, 560],
  [260, 900],
  [640, 320],
];

/**
 * `viewport:resize(h, w)`: the scroll box gets that inline height and
 * width. The handler then waits two frames, so the grid's ResizeObserver
 * work (re-measuring, redrawing the window) runs inside this action and the
 * next state is the one after the resize, as a host's resize would be by
 * the time the user acts again.
 */
export const resizeViewport = customAction(RESIZE_ACTION, async (document, window, h: number, w: number) => {
  const { el, box } = scrollElement(document);
  if (!box) return false;
  const style = (el as HTMLElement).style;
  if (style.height === h + "px" && style.width === w + "px") return false;
  style.height = h + "px";
  style.width = w + "px";
  await nextFrame(window);
  await nextFrame(window);
  return true;
});

function m(): Out | null {
  const x = virt.current as unknown as Out | null;
  return x && x.ready ? x : null;
}

/** Every `viewport:resize` pair, while the page has its scroll box. */
export const viewportResizes: Gen = actions(() => {
  const x = m();
  return x && x.params.viewport ? SIZES.map(([h, w]) => resizeViewport(h, w)) : [];
});

function editingScrolled(): boolean {
  const x = m();
  return !!x && x.editor.open && (x.scroll.top > 0 || x.scroll.left > 0);
}

function cursorAway(): boolean {
  const x = m();
  return !!x && !!x.cursor && x.cursor.hidden !== null;
}

function loadingScrolled(): boolean {
  return scrolledDown() && levelLoading();
}

/**
 * While an editor is open in a scrolled viewport: scrolls, resizes, sorts
 * (a header click, `anchor:sort`), refetches (`level:refetch` with
 * `source=rest`, `host:refetch`), `anchor:toggle-above`, and host writes
 * (including to the editor's row).
 */
export const whileEditing: Gen = weighted([
  [4, scrolls],
  [3, viewportResizes],
  [1, viewportHeaderClicks],
  [1, sorts],
  [1, levelRefetch],
  [1, hostRefetch],
  [2, toggles],
  [2, hostWrite],
]).when(editingScrolled);

/**
 * While the cursor's cell is out of view: sorts, refetches, expand and
 * collapse (chevrons in view, `anchor:toggle-above`, the host's expansion
 * calls), resizes, and with `source=rest` a server cell change and the
 * refetch that tells the grid of it.
 */
export const whileScrolledAway: Gen = weighted([
  [1, viewportHeaderClicks],
  [2, sorts],
  [1, levelRefetch],
  [1, hostRefetch],
  [1, viewportChevronClicks],
  [2, toggles],
  [1, hostExpansion],
  [2, viewportResizes],
  [2, serverWrites],
  [2, serverRefetch],
]).when(cursorAway);

/** While a level loads in a scrolled-down viewport: scrolls, resizes, cursor keys and chords. */
export const whileLoading: Gen = weighted([
  [4, scrolls],
  [2, viewportResizes],
  [3, plainKeys],
  [1, chords],
]).when(loadingScrolled);
