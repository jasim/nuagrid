// Scratch spec: breaks the page on purpose to show the rules rewritten by
// the re-implementation audit fixes still fail. The grid's source is
// unchanged; one custom action breaks the page in the way the `break` URL
// parameter names. Run one kind per run:
//
//   node scripts/property.mjs test spec/scratch/12-bridge-tree-broken.ts "?shape=flat&break=dispose" --port 4870 --no-build --time-limit 60s
//   node scripts/property.mjs test spec/scratch/12-bridge-tree-broken.ts "?shape=tree-mixed&virtualize=0&break=toggle-shift" --port 4870 --no-build --time-limit 60s
//   node scripts/property.mjs test spec/scratch/12-bridge-tree-broken.ts "?shape=nested&break=extra-wrapper" --port 4870 --no-build --time-limit 60s
//   node scripts/property.mjs test spec/scratch/12-bridge-tree-broken.ts "?shape=nested&break=wrapper-path" --port 4870 --no-build --time-limit 60s
//
// - `dispose`: disposes the grid's runtime through the host handle while
//   the grid stays on the page. Every bridge read then answers empty, so the
//   rules that read it pass on nothing (bridgeHealthy);
// - `toggle-shift`: clicks a tree chevron and, in the same step, changes the
//   row just above the toggled row the way a grid bug would (it reports the
//   next row's id), so a row outside the toggled subtree changed with no
//   logged cause (treeLocalEffect). A host sort in the same step would be
//   the behavioural version, but it moves the toggled row out of the
//   rendered rows, where the rule no longer applies. Run it with
//   `virtualize=0`: under the page's default row window `treeLocalEffect`
//   compares the bridge's rows, which a DOM edit does not reach, so the break
//   would go unseen;
// - `extra-wrapper`: puts a second, empty child-level wrapper after an
//   expanded row (childExpandedHasWrapper);
// - `wrapper-path`: renames the grid root inside a child-level wrapper, so
//   the wrapper no longer names the level the grid shows there
//   (childLevelsOnScreen).
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction, nextFrame } from "../lib/custom.ts";
import { SEL, levelRoots, rowsOfLevel } from "../lib/dom.ts";
import { wait } from "../lib/actions.ts";

export { bridgeHealthy } from "../properties/structure.ts";
export { cursorRowDisplayed } from "../properties/interaction.ts";
export { treeLocalEffect, childExpandedHasWrapper, childLevelsOnScreen } from "../properties/tree.ts";

type Runtime = { dispose(): void };

function runtimeOf(window: Window): Runtime | null {
  const host = (window as unknown as { __nuagridHost?: { runtime(): Runtime | null } }).__nuagridHost;
  return host ? host.runtime() : null;
}

/** An expanded row's element (expand cell `data-expanded="true"`), expanding one first if none is. */
async function expandedRow(document: Document, window: Window): Promise<Element | null> {
  const find = () => document.querySelector('[data-grid-part="expand-cell"][data-expanded="true"]')?.closest(SEL.row) ?? null;
  if (!find()) {
    const toggle = document.querySelector<HTMLElement>('[data-grid-part="expand-chevron"]');
    if (!toggle) return null;
    toggle.click();
    await nextFrame(window);
    await nextFrame(window);
  }
  return find();
}

const breakPage = customAction("12:break", async (document, window) => {
  const kind = new URLSearchParams(window.location.search).get("break") ?? "";
  const runtime = runtimeOf(window);
  switch (kind) {
    case "dispose":
      if (!runtime) return false;
      runtime.dispose();
      return true;
    case "toggle-shift": {
      const root = levelRoots(document)[0];
      if (!root) return false;
      const rows = rowsOfLevel(root);
      // A chevron after the first two rows, so there is a row above it to change.
      const i = rows.findIndex((r, j) => j >= 2 && !!r.querySelector(SEL.treeChevron));
      const chevron = i < 0 ? null : rows[i].querySelector<HTMLElement>(SEL.treeChevron);
      if (!chevron) return false;
      const id = rows[i].getAttribute("data-row-id");
      chevron.click();
      await nextFrame(window);
      const now = rowsOfLevel(root);
      const at = now.findIndex((r) => r.getAttribute("data-row-id") === id);
      if (at < 1) return false;
      now[at - 1].setAttribute("data-row-id", now[at - 2]?.getAttribute("data-row-id") ?? "x");
      return true;
    }
    case "extra-wrapper": {
      const row = await expandedRow(document, window);
      if (!row) return false;
      const extra = document.createElement("div");
      extra.setAttribute("data-grid-part", "child-level");
      row.after(extra);
      return true;
    }
    case "wrapper-path": {
      const row = await expandedRow(document, window);
      const wrapper = row?.nextElementSibling;
      const inner = wrapper && wrapper.matches(SEL.childLevel) ? wrapper.querySelector(SEL.root) : null;
      if (!inner) return false;
      inner.setAttribute("data-grid-path", (inner.getAttribute("data-grid-path") ?? "") + "-renamed");
      return true;
    }
  }
  return false;
});

export const brokenActions = weighted([
  [3, wait],
  [1, actions(() => [breakPage()])],
]);
