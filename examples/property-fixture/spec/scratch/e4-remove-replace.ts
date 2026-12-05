// Scratch spec for `hostSettlesAsDocumented`: the reach run of host
// `removeRow` and the in-memory replacements (spec/reach/e4-remove-replace.ts,
// its rules, reach rules and mix) plus a break. With `break=remove-resolves`
// an idempotent page-side setup (the `breaker` reader) wraps
// `window.__nuagridHost` so every level the runtime hands out (`root`,
// `level(path)`, `registeredLevels()`) carries a `removeRow` that resolves
// even where it rejects (no data row with that key displayed), which
// `hostSettlesAsDocumented` must catch; the test page ignores the parameter.
// `breakInstalled` fails when the break could not be installed or `break`
// names no mode below, so such a run cannot pass as if the rule had missed
// the break.
//
//   node scripts/property.mjs test spec/scratch/e4-remove-replace.ts "?shape=nested&drafts=1&replace=1&break=remove-resolves" --port 4760 --time-limit 4m
//
// | `break`           | Rules expected to fail                                  |
// | `none` (default)  | none (as the reach run)                                 |
// | `remove-resolves` | hostSettlesAsDocumented; reachRemoveRowSettles after    |
// |                   | 200 s with `drafts=1` (no removal can reject)           |
import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";

export * from "../reach/e4-remove-replace.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
function install(window: Window): string {
  const w = window as any;
  const kind = new URLSearchParams(window.location.search).get("break") ?? "none";
  if (kind !== "none" && kind !== "remove-resolves") return "install failed: unknown break " + JSON.stringify(kind);
  const real = w.__nuagridHost;
  if (!real || real.__broken || kind === "none") return kind;
  // A `Proxy` over a frozen object must return each member's own value, so
  // it can replace none of them. The runtime and its levels are frozen
  // records of data properties, so a spread copy forwards every member; the
  // copies replace `root`, `level`, `registeredLevels` and `removeRow`.
  const wrapLevel = (level: any): any => ({
    ...level,
    removeRow: (rowKey: unknown) => level.removeRow(rowKey).catch(() => undefined),
  });
  const wrapRuntime = (rt: any): any =>
    rt && {
      ...rt,
      root: wrapLevel(rt.root),
      level: (path: unknown) => wrapLevel(rt.level(path)),
      registeredLevels: () => rt.registeredLevels().map(wrapLevel),
    };
  const unwrapped = new WeakMap<object, any>();
  w.__nuagridHost = Object.freeze({
    ...real,
    __broken: kind,
    runtime: () => {
      const rt = real.runtime();
      const wrapped = wrapRuntime(rt);
      if (wrapped) unwrapped.set(wrapped, rt);
      return wrapped;
    },
    cursorManagerFor: (rt: any) => real.cursorManagerFor(unwrapped.get(rt) ?? rt),
    controllerFor: (rt: any, path: any) => real.controllerFor(unwrapped.get(rt) ?? rt, path),
  });
  return kind;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Installs the broken host API once per document (idempotent); reports which, or why not. */
const breaker = extract((state) => {
  try {
    return install(state.window);
  } catch (e) {
    return "install failed: " + String(e);
  }
});

/** The break named by the URL was installed (and keeps the extractor in the run). */
export const breakInstalled = always(() => !breaker.current.startsWith("install failed"));
