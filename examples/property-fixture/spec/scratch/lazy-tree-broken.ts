// Scratch spec for the lazy-tree rules (properties/lazy-tree.ts): the
// lazy-tree spec (its rules and mix, the mount toggle included) plus one
// break per run, chosen by `break=<mode>` in the URL (the test page ignores
// the parameter). An idempotent page-side setup (the `breaker` reader)
// installs it once per document; `breakInstalled` fails when it could not
// be installed or `break` names no mode below, so such a run cannot pass as
// if the rule had missed the break. Each break adds a wrong side effect to a real gesture or
// to the page from outside the grid; the faults in the grid itself are the
// mutants in lazy-tree-mutants.mjs. `focus-escapes` shows that
// `focusReturnsToGrid`, whose window a later mount toggle now closes, still
// fails when focus leaves the grid with no such action in the window (the
// toggle has weight 3 of about 900 in this mix).
//
//   node scripts/property.mjs test spec/scratch/lazy-tree-broken.ts "?shape=nested&rows=200&source=rest&latency=600&failRate=0.3&childLoadFail=0.4&break=<mode>" --port 4780 --time-limit 4m --keep-going
//
// | `break`          | What it does                                                      | Rule expected to fail                       |
// | `none` (default) | nothing                                                           | none (as spec/lazy-tree.ts)                 |
// | `retry-noop`     | a click on Retry never reaches the grid                           | lazyRetryStartsLoad (and focusReturnsToGrid: focus stays on the button) |
// | `retry-focus`    | a click on Retry first focuses an unrelated level's root          | lazyRetryFocusLevel                         |
// | `stale-band`     | a status band removed for a path no longer registered is put back | lazyNoBandForReleasedLevel                  |
// | `focus-escapes`  | focus that moves into a level root is sent back to `<body>`       | focusReturnsToGrid                          |
import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
import { SEL } from "../lib/dom.ts";

export * from "../lazy-tree.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const MODES = ["none", "retry-noop", "retry-focus", "stale-band", "focus-escapes"];

function retryPath(e: Event): string | null {
  const target = e.target as Element | null;
  const button = target && typeof target.closest === "function" ? target.closest(SEL.retry) : null;
  const band = button ? button.closest(SEL.levelStatus) : null;
  return band ? band.getAttribute("data-grid-path") : null;
}

function install(window: Window): string {
  const w = window as any;
  let kind = "none";
  for (const [k, v] of new URLSearchParams(window.location.search)) if (k === "break") kind = v;
  if (MODES.indexOf(kind) < 0) return "unknown break " + kind;
  if (w.__nuagridLazyBroken || kind === "none" || !w.__nuagridHost) return kind;
  w.__nuagridLazyBroken = kind;
  const document = window.document;
  if (kind === "retry-noop") {
    // `document` capture runs after the reader's `window` capture listener
    // and before the grid's own listener on its root.
    document.addEventListener("click", (e) => {
      if (retryPath(e) === null) return;
      e.stopPropagation();
      e.preventDefault();
    }, true);
  }
  if (kind === "retry-focus") {
    document.addEventListener("click", (e) => {
      const path = retryPath(e);
      if (path === null) return;
      const host = w.__nuagridHost;
      const related = new Set<string>();
      for (let p: string | null = path; p !== null;) {
        related.add(p);
        const edge: { parentPath: string } | null = host.trailingEdge(p);
        p = edge ? edge.parentPath : null;
      }
      for (const root of Array.from(document.querySelectorAll<HTMLElement>(SEL.root))) {
        if (related.has(root.getAttribute("data-grid-path") ?? "")) continue;
        queueMicrotask(() => root.focus());
        return;
      }
    }, true);
  }
  if (kind === "focus-escapes") {
    // After the grid's own handlers have run: the element that took focus
    // inside a level root drops it, so focus rests on `<body>`.
    document.addEventListener("focusin", (e) => {
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.closest !== "function" || !target.closest(SEL.root)) return;
      queueMicrotask(() => target.blur());
    }, true);
  }
  if (kind === "stale-band") {
    const observer = new MutationObserver((records) => {
      const rt = w.__nuagridHost.runtime();
      if (!rt || rt.isDisposed()) return;
      const registered = new Set<string>((rt.registeredLevels() as any[]).map((l) => l.path));
      for (const r of records) {
        for (const node of Array.from(r.removedNodes)) {
          if (!(node instanceof Element)) continue;
          const bands = node.matches(SEL.levelStatus) ? [node] : Array.from(node.querySelectorAll(SEL.levelStatus));
          for (const band of bands) {
            if (registered.has(band.getAttribute("data-grid-path") ?? "")) continue;
            document.body.appendChild(band.cloneNode(true));
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  return kind;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Installs the break once per document (idempotent); reports which, or why not. */
const breaker = extract((state) => {
  try {
    return install(state.window);
  } catch (e) {
    return "install failed: " + String(e);
  }
});

/** The break named by the URL is a known mode and was installed (and keeps the extractor in the run). */
export const breakInstalled = always(() => MODES.indexOf(String(breaker.current)) >= 0);
