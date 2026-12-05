// Actions (lib/) for the paging spec (spec/paging.ts), aimed at the root
// level of a paged REST page. Each acts on the page as follows:
// - pageButtons: real clicks on the fixture's prev/next page buttons (focus
//   moves to the button);
// - pageTurnKeepFocus: `page:turn`, a button click() that keeps keyboard focus
//   in the grid;
// - retryClicks: Retry in a level's status band;
// - boundaryKeys / edgeJumps: Up/Down (and Shift, Ctrl chords) to reach and
//   pass a page's first or last row;
// - whenRootIdle(gen): offers `gen` only while the root is not refreshing.
//
// Actions for the paging spec (spec/paging.ts): the page buttons, a page
// turn that keeps keyboard focus in the grid, Retry, and the keys that reach
// a loaded boundary. Boa side reads extractor cells; handlers run in the page.
import { actions, type ActionTemplate } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import { focus, targets } from "../extract/core.ts";
import { paging, type PagingDigest } from "../extract/paging.ts";
import { customAction } from "./custom.ts";
import { PAGE_TURN } from "./action-names.ts";
import { testIdFingerprint } from "./dom.ts";
import { CHORDS, chord, press } from "./keys.ts";

type Gen = ActionGenerator<ActionTemplate>;
type Fixture = { testId: string; x: number; y: number };
type Control = { testId: string; x: number; y: number };

function fixture(): Fixture[] {
  const t = targets.current as unknown as { fixture?: Fixture[] } | null;
  return (t && t.fixture) || [];
}

function digest(): PagingDigest | null {
  const d = paging.current as unknown as PagingDigest | null;
  return d && typeof d.page === "number" ? d : null;
}

function gridFocused(): boolean {
  const f = focus.current as { kind?: string } | null;
  return !!f && f.kind === "grid";
}

/** Real clicks on the enabled page buttons (focus moves to the button). */
export const pageButtons: Gen = actions(() =>
  fixture()
    .filter((f) => f.testId === "fixture-page-prev" || f.testId === "fixture-page-next")
    .map((f) => ({ Click: { fingerprint: testIdFingerprint("button", null, f.testId), point: { x: f.x, y: f.y } } })),
);

/**
 * `page:turn(testId)`: `click()` on an enabled page button with no
 * mousedown, so keyboard focus stays in the grid and the next key acts on
 * the new page.
 */
export const turnKeepFocus = customAction(PAGE_TURN, (document, _window, testId: string) => {
  const b = document.querySelector<HTMLButtonElement>('[data-testid="' + testId + '"]');
  if (!b || b.disabled) return false;
  b.click();
  return true;
});

export const pageTurnKeepFocus: Gen = actions(() =>
  fixture()
    .filter((f) => f.testId === "fixture-page-prev" || f.testId === "fixture-page-next")
    .map((f) => turnKeepFocus(f.testId)),
);

/** Clicks on Retry in a status band. */
export const retryClicks: Gen = actions(() => {
  const t = targets.current as unknown as { controls?: Control[] } | null;
  return ((t && t.controls) || [])
    .filter((c) => c.testId === "retry")
    .map((c) => ({ Click: { fingerprint: testIdFingerprint("div", null, c.testId), point: { x: c.x, y: c.y } } }));
});

/**
 * Keys that walk to a loaded boundary and past it: plain Up and Down, and
 * the Shift versions, with focus in the grid. Down is weighted by offering
 * it twice when the cursor sits on the page's last row (Up on the first).
 */
const SHIFT_DOWN = CHORDS.some((c) => c.name === "Shift+ArrowDown");
const SHIFT_UP = CHORDS.some((c) => c.name === "Shift+ArrowUp");

export const boundaryKeys: Gen = actions(() => {
  if (!gridFocused()) return [];
  const out: ActionTemplate[] = [press("ArrowDown"), press("ArrowUp")];
  const d = digest();
  if (d && d.cursorIndex === d.n - 1) out.push(press("ArrowDown"), press("ArrowDown"));
  if (d && d.cursorIndex === 0) out.push(press("ArrowUp"), press("ArrowUp"));
  if (SHIFT_DOWN) out.push(chord("Shift+ArrowDown"));
  if (SHIFT_UP) out.push(chord("Shift+ArrowUp"));
  return out;
});

/** End-of-page jumps: Ctrl+End and Ctrl+Home, to reach the edge rows fast. */
export const edgeJumps: Gen = actions(() => {
  if (!gridFocused()) return [];
  return CHORDS.filter((c) => c.name === "Ctrl+End" || c.name === "Ctrl+Home" || c.name === "Ctrl+ArrowDown" || c.name === "Ctrl+ArrowUp")
    .map((c) => chord(c.name));
});

/**
 * `gen` only while the root is not refreshing, so a page, sort or filter
 * change does not supersede the load in flight and a run sees loads land.
 * A spec that wants changes during a load too adds `gen` itself at a low
 * weight.
 */
export function whenRootIdle(gen: Gen): Gen {
  return gen.when(() => {
    const d = digest();
    return !d || !d.refreshing;
  });
}
