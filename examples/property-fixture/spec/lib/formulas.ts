// Helpers for writing rules (kind of module: rule helpers; runs in Bombadil's
// Boa engine, plain ES2021, no DOM).
// - Re-exports Bombadil's four default rules (no console errors, no HTTP
//   errors, no uncaught exceptions, no unhandled rejections).
// - `actionOf` / `currentAction`: what action produced this state, in one
//   shape.
// - `stepOrSame(cell, step)`: a before/after rule; a step where the cell
//   did not change passes without being checked, so do not use it for "X
//   must change".
// - `settles(bad, n, unit)`: a bad condition must clear at least once within
//   n of the unit (a single clean state is enough).
// - `whenBridge(check)`: run `check` on the debug bridge digest; passes when
//   the bridge is absent or a call failed (its doc says what a spec using it
//   must export beside it).
// - `noActionErrors`: no custom action or reader recorded an error.
import { always, eventually, next, now, type Cell, type Formula, type JSON } from "@antithesishq/bombadil";
import { actionLog, epoch, lastAction } from "../extract/core.ts";
import { debug } from "../extract/debug.ts";

// The four default properties, imported by name from `defaults/properties`.
// Never import `browser/defaults` or `defaults/actions`: that registers the
// `clickablePoints` extractor, which then runs and is stored on every state.
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

// ---------------------------------------------------------------------------

/** `lastAction` normalised. Custom actions carry `arguments`, not `args`. */
export type NormalAction =
  | { kind: "none" }
  | { kind: "Reload" | "Wait" | "Back" | "Forward" }
  | { kind: "PressKey"; code: number }
  | { kind: "TypeText"; text: string }
  | { kind: "Click" | "DoubleClick"; testId: string | null; x: number; y: number }
  | { kind: "MouseDrag"; from: { x: number; y: number }; to: { x: number; y: number } }
  | { kind: "SetViewport"; width: number; height: number }
  | { kind: "Custom"; name: string; args: JSON[] }
  | { kind: "other"; raw: JSON };

/**
 * The only reader of `lastAction`. At run time a custom action is
 * `{ Custom: { name, arguments } }` and other fields are snake case
 * (`test_id`, `text_content`, `delay_millis`) with null fields left out,
 * whatever the TypeScript type says.
 */
export function actionOf(raw: unknown): NormalAction {
  if (raw === null || raw === undefined) return { kind: "none" };
  if (raw === "Reload" || raw === "Wait" || raw === "Back" || raw === "Forward") return { kind: raw };
  if (typeof raw !== "object") return { kind: "other", raw: raw as JSON };
  const o = raw as Record<string, any>;
  if (o.PressKey) return { kind: "PressKey", code: o.PressKey.code };
  if (o.TypeText) return { kind: "TypeText", text: String(o.TypeText.text) };
  if (o.Click || o.DoubleClick) {
    const c = o.Click || o.DoubleClick;
    const fp = c.fingerprint || {};
    return {
      kind: o.Click ? "Click" : "DoubleClick",
      testId: fp.test_id ?? fp.testId ?? null,
      x: c.point ? c.point.x : 0,
      y: c.point ? c.point.y : 0,
    };
  }
  if (o.MouseDrag) return { kind: "MouseDrag", from: o.MouseDrag.from, to: o.MouseDrag.to };
  if (o.SetViewport) return { kind: "SetViewport", width: o.SetViewport.width, height: o.SetViewport.height };
  if (o.Custom) {
    return { kind: "Custom", name: String(o.Custom.name), args: (o.Custom.arguments ?? o.Custom.args ?? []) as JSON[] };
  }
  return { kind: "other", raw: raw as JSON };
}

/** The action that produced the current state. */
export function currentAction(): NormalAction {
  return actionOf(lastAction.current);
}

/** A short label for an action, for messages: `PressKey 40`, `key:Shift+End`. */
export function actionLabel(a: NormalAction): string {
  switch (a.kind) {
    case "PressKey": return "PressKey " + a.code;
    case "Custom": return a.name;
    case "Click":
    case "DoubleClick": return a.kind + " " + (a.testId ?? "?");
    default: return a.kind;
  }
}

// ---------------------------------------------------------------------------

/**
 * Full row ids, in order, of one level's entry in the `rows` cell. The cell
 * sends them as one newline-joined string without their shared `<path>#`
 * prefix (an id that does not start with it is sent whole, marked with a
 * leading `=`), because each JSON value in a snapshot costs throughput.
 */
export function rowIdsOf(entry: { idPrefix: string; ids: string } | null | undefined): string[] {
  if (!entry || entry.ids === "") return [];
  return entry.ids.split("\n").map((id) => (id.charAt(0) === "=" ? id.slice(1) : entry.idPrefix + id));
}

/** Structural equality on JSON values. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    if (a.length !== bb.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], bb[i])) return false;
    return true;
  }
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}

export type StepContext = { epochBefore: string; epochAfter: string };
export type Transition<T> = (before: T, after: T, action: NormalAction, ctx: StepContext) => boolean;

/**
 * A transition rule: compares a state with the next one and is given the
 * action in between. "Nothing changed" is always accepted: the action may
 * be a no-op, its effect may land in a later state, or a custom action may
 * have failed (which `noActionErrors` reports).
 */
export function stepOrSame<T extends JSON>(cell: Cell<T>, step: Transition<T>): Formula {
  return always(() => {
    const before = cell.current;
    const epochBefore = epoch.current;
    return next(() => {
      const after = cell.current;
      if (same(before, after)) return true;
      return step(before, after, currentAction(), { epochBefore, epochAfter: epoch.current });
    });
  });
}

/** Wraps a transition so that it passes across a new document (reload, navigation). */
export function sameEpoch<T>(step: Transition<T>): Transition<T> {
  return (before, after, action, ctx) => ctx.epochBefore !== ctx.epochAfter || step(before, after, action, ctx);
}

/**
 * Whenever `condition` holds, it stops holding within `n` `unit`s. The bound
 * is in time, not states; it fails at the first state captured after the
 * deadline. One clean state discharges it, so a condition that flickers
 * (holds, clears for one state, holds again) passes.
 */
export function settles(condition: () => boolean, n: number, unit: "milliseconds" | "seconds"): Formula {
  return always(now(condition).implies(eventually(() => !condition()).within(n, unit)));
}

/**
 * Passes when the debug bridge is absent, so properties work without it, and
 * while it reads no live runtime: a disposed or faulted runtime is no
 * runtime to a reader (`readableRuntime`, extract/debug.ts); the bridge then
 * reports empty levels and interaction, and `bridgeRuntimeLive` or the
 * lifecycle rules judge that state. A
 * failed bridge call is a null field plus an entry in the digest's `errors`
 * (extract/debug.ts), which this does not see: a spec that uses a rule built
 * on this exports `bridgeHealthy` or `bridgeReadsClean`
 * (properties/structure.ts), or says in its header why not.
 */
export function whenBridge(check: (snapshot: Record<string, any>) => boolean): () => boolean {
  return () => {
    const d = debug.current as Record<string, any> | null;
    return d === null || d.runtime !== "live" || check(d);
  };
}

// ---------------------------------------------------------------------------

/**
 * @rule No custom action handler or extractor guard recorded an error.
 * @why Bombadil only logs a handler that throws, so a broken action or
 *   reader would look like a quiet, passing run.
 *
 * Strict. The action log (lib/custom.ts, read by `actionLog` in
 * extract/core.ts) has no error and nothing dropped. Misses (a handler that
 * found no target) are counted there but not judged yet: some generators
 * offer actions that can never find a target on some URLs (host expansion
 * on a flat grid), so a miss limit waits on those generators.
 */
export const noActionErrors = always(() => {
  const log = actionLog.current as { errors?: string[]; dropped?: number } | null;
  return !log || ((log.errors || []).length === 0 && !log.dropped);
});

// ---------------------------------------------------------------------------
// The mounted slice (lib/window.ts), read from the bridge digest.

export type LevelWindow = {
  /** The page declared a row window, or a column window. */
  rowsWindowed: boolean;
  colsWindowed: boolean;
  /** The level's displayed row ids, in order (the full list a row window is a slice of). */
  ids: string[];
  /** The level's schema column ids, in order; null when the bridge does not report them. */
  cols: string[] | null;
  /** What a window keeps mounted: row ids and column ids. */
  pinnedRows: string[];
  pinnedCols: string[];
};

/** The window facts of one level from the bridge digest, or null without the bridge or the level. */
export function levelWindow(path: string): LevelWindow | null {
  const d = debug.current as Record<string, any> | null;
  if (!d || !Array.isArray(d.levels)) return null;
  const level = d.levels.find((l: { path: string }) => l.path === path);
  if (!level) return null;
  const w = d.windowing || {};
  const pinned = level.pinned || {};
  return {
    rowsWindowed: w.rows === true,
    colsWindowed: w.columns === true,
    ids: rowIdsOf(level),
    cols: Array.isArray(level.cols) ? level.cols : null,
    pinnedRows: pinned.rows || [],
    pinnedCols: pinned.cols || [],
  };
}

/** The level path of a row id (`<path>#<kind>#<key>`; ids hold exactly two `#`). */
export function pathOfRowId(id: string): string {
  const i = id.indexOf("#");
  return i < 0 ? "" : id.slice(0, i);
}

/** Whether the page declared a row window (false without the bridge). */
export function rowsWindowed(): boolean {
  const d = debug.current as Record<string, any> | null;
  return !!d && !!d.windowing && d.windowing.rows === true;
}

/** Whether the page declared a column window (false without the bridge). */
export function colsWindowed(): boolean {
  const d = debug.current as Record<string, any> | null;
  return !!d && !!d.windowing && d.windowing.columns === true;
}
