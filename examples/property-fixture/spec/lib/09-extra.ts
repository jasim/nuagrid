// Action module and rules (kind of module: shared actions and rules; the
// actions run in the page, the rules in Bombadil's engine). What the
// runnable specs add on top of actions.ts, used by most of them:
// - Gate: `grid(gen)` stops grid actions while the page shows its error
//   boundary (the grid threw while rendering); `gates` is the reader.
// - Generators, acting on the grid page: chevron clicks (also with an editor
//   open, and without blur), other control and header clicks, sortable
//   header clicks, filters from the seeded words, tree keys, the mount
//   toggle (clicked even when scrolled away) and the fixture's other
//   buttons.
// - Rules: `noNewUncaughtExceptions` (no uncaught exception except those
//   listed in `KNOWN_EXCEPTIONS`, empty today) and `noObserverErrors` (no
//   grid subscriber threw).
//
// Gates (from the wave 2 reports' requests to phase 09):
// - error boundary: after a render fault the page shows
//   `fixture-error-boundary` in place of the grid; every grid action stops,
//   and only `Wait` and `page` (Reload, SetViewport) stay.
//
// Bug 02 (an open editor not closed when its row is hidden or removed) is
// fixed; its gates on chevron clicks, collapse without blur and filters
// while an editor is open are gone, and so is its known exception. Bug 05
// (a select or lookup editor's blur timer calling into the disposed runtime
// after the mount toggle) is fixed too: the mount toggle is no longer held
// back while a select editor or list is open, and its known exception is
// gone.
//
// Generators run in Bombadil's Boa engine; extractors and custom action
// handlers run in the page. Keep the Boa side plain ES2021.
import { actions, extract, type ActionTemplate, type State } from "@antithesishq/bombadil/browser";
import { always, type ActionGenerator, type JSON } from "@antithesishq/bombadil";
import { focus, guard, targets } from "../extract/core.ts";
import { debug } from "../extract/debug.ts";
import { customAction } from "./custom.ts";
import { MOUNT_TOGGLE_ANY } from "./action-names.ts";
import { isChevronTestId } from "./control-names.ts";
import { SEL, errorBoundaryShown, testIdFingerprint } from "./dom.ts";
import { setFilter, toggleRowWithoutBlur } from "./actions.ts";
import { press } from "./keys.ts";
import words from "../../shared/words.json";

type Gen = ActionGenerator<ActionTemplate>;

/**
 * The uncaught exceptions that known grid bugs throw. An exception is one of
 * them when its full text (message and stack) holds every one of an entry's
 * patterns. A main run leaves these out of `noNewUncaughtExceptions`;
 * `known-crashes.ts` keeps Bombadil's own `noUncaughtExceptions`, which fails
 * on them. Delete an entry when its bug is fixed.
 */
export const KNOWN_EXCEPTIONS: Array<{ bug: string; patterns: string[] }> = [];

/** An entry names at least this many patterns, each at least this long. */
const MIN_PATTERNS = 2;
const MIN_PATTERN_LENGTH = 8;

// A generic pattern ("TypeError", "undefined") would hide every exception
// that contains it, so an entry too loose to name one bug fails the spec at
// load instead of passing quietly.
for (const k of KNOWN_EXCEPTIONS) {
  if (k.patterns.length < MIN_PATTERNS || k.patterns.some((p) => p.length < MIN_PATTERN_LENGTH)) {
    throw new Error(
      "KNOWN_EXCEPTIONS bug " + k.bug + ": needs at least " + MIN_PATTERNS + " patterns of at least " + MIN_PATTERN_LENGTH + " characters each",
    );
  }
}

/** The known bug whose exception this full, untruncated text is, if any. */
function knownBugOf(text: string): string | null {
  const known = KNOWN_EXCEPTIONS.find((k) => k.patterns.every((p) => text.indexOf(p) >= 0));
  return known ? known.bug : null;
}

type Gates = {
  faulted: boolean;
  /** Uncaught exceptions of this step, split into known and new. */
  knownExceptions: string[];
  newExceptions: string[];
};

const NOT_READY: Gates = { faulted: false, knownExceptions: [], newExceptions: [] };

function exceptionText(e: State["errors"]["uncaughtExceptions"][number]): string {
  const d = e.remote_object && e.remote_object.description;
  return (e.text || "") + (d ? " | " + d : "");
}

/**
 * The gates and this step's uncaught exceptions. Never throws: a failure is
 * recorded in the action log by `guard`, so `noActionErrors` fails instead
 * of `noNewUncaughtExceptions` passing on an empty reading.
 */
export const gates = extract(guard("gates", NOT_READY as unknown as JSON, (state: State): JSON => {
  const out: Gates = { faulted: false, knownExceptions: [], newExceptions: [] };
  for (const e of (state.errors && state.errors.uncaughtExceptions) || []) {
    const text = exceptionText(e);
    const bug = knownBugOf(text);
    if (bug) out.knownExceptions.push("bug " + bug + ": " + text.slice(0, 300));
    else out.newExceptions.push(text.slice(0, 300));
  }
  const document = state.document;
  if (!document || !document.body) return out as unknown as JSON;
  out.faulted = errorBoundaryShown(document);
  return out as unknown as JSON;
}));

function g(): Gates {
  return (gates.current as unknown as Gates | null) || NOT_READY;
}

export function notFaulted(): boolean {
  return !g().faulted;
}

/** Offers the generator only while the error-boundary marker is absent. */
export function grid(gen: Gen): Gen {
  return gen.when(notFaulted);
}

// ---------------------------------------------------------------------------
// Properties

/**
 * No uncaught exception other than the known grid bugs above. Replaces
 * Bombadil's `noUncaughtExceptions` in the main profiles (owner question
 * 10: the known scenarios are excluded, not hidden; `known-crashes.ts`
 * still fails on them).
 */
export const noNewUncaughtExceptions = always(() => g().newExceptions.length === 0);

/**
 * When a subscriber to the grid's state changes throws, the grid catches it
 * and reports it through `onObserverError`. The test page records each one in the debug bridge, and
 * no run should see one. Passes without the bridge.
 */
export const noObserverErrors = always(() => {
  const d = debug.current as { observerErrors?: unknown[] | null; counters?: Record<string, number> | null } | null;
  if (!d) return true;
  const listed = d.observerErrors ? d.observerErrors.length : 0;
  const counted = d.counters && typeof d.counters.observerErrors === "number" ? d.counters.observerErrors : 0;
  return listed === 0 && counted === 0;
});

// ---------------------------------------------------------------------------
// Gated generators

export type Control = { testId: string; x: number; y: number; path: string; rowId: string | null };
type Targets = { controls?: Control[]; headers?: Array<Control & { sortable: boolean }>; fixture?: Array<{ testId: string; x: number; y: number }> };

/** The `targets` cell (extract/core.ts), empty before its first read. */
export function t(): Targets {
  return (targets.current as unknown as Targets | null) || {};
}

export function clickOf(tag: string, role: string | null, testId: string, x: number, y: number): ActionTemplate {
  return { Click: { fingerprint: testIdFingerprint(tag, role, testId), point: { x, y } } };
}

/** A tree or expand chevron among the `targets` controls. */
export function isChevron(c: Control): boolean {
  return isChevronTestId(c.testId);
}

/** Tree and expand chevron clicks, also while an editor is open. */
export const chevronClicks: Gen = actions(() =>
  notFaulted() ? (t().controls || []).filter(isChevron).map((c) => clickOf("div", null, c.testId, c.x, c.y)) : [],
);

/** `tree:toggle-no-blur` on the same chevrons: a collapse that leaves an open editor focused. */
export const chevronNoBlur: Gen = actions(() =>
  notFaulted()
    ? (t().controls || []).filter((c) => isChevron(c) && c.rowId).map((c) => toggleRowWithoutBlur(c.path, c.rowId ?? ""))
    : [],
);

/** `controlClicks` without the chevrons: row header, checkbox, Retry, header labels. */
export const otherControlClicks: Gen = grid(actions(() => {
  const x = t();
  return (x.controls || []).filter((c) => !isChevron(c)).map((c) => clickOf("div", null, c.testId, c.x, c.y))
    .concat((x.headers || []).map((h) => clickOf("div", "columnheader", h.testId, h.x, h.y)));
}));

/** Plain clicks on sortable headers only. */
export const headerClicks: Gen = grid(actions(() =>
  (t().headers || []).filter((h) => h.sortable).map((h) => clickOf("div", "columnheader", h.testId, h.x, h.y)),
));

/** Filter terms from the seeded words, a term that matches nothing, and clear. */
export const wordFilter: Gen = grid(actions(() => {
  if (!(t().fixture || []).some((f) => f.testId === "fixture-filter")) return [];
  return words.words.slice(0, 12).concat(["zzqx-no-match", "", "", ""]).map((w) => setFilter(w));
}));

/** Space, Enter and the arrows on a focused grid root: the tree keys. */
export const treeKeys: Gen = grid(actions(() => {
  const f = focus.current as { kind?: string } | null;
  return f && f.kind === "grid"
    ? [press("Space"), press("Enter"), press("ArrowLeft"), press("ArrowRight"), press("ArrowDown"), press("ArrowUp")]
    : [];
}));

const MOUNT = "fixture-mount-toggle";

/**
 * Clicks the mount toggle by `data-testid` in the page, whatever the scroll:
 * on tall pages the toggle scrolls out of view and the `Click` targets never
 * offer it.
 */
export const mountToggleAnywhere = customAction(MOUNT_TOGGLE_ANY, (document) => {
  const b = document.querySelector<HTMLElement>('[data-testid="' + MOUNT + '"]');
  if (!b) return false;
  b.click();
  return true;
});

/**
 * The mount toggle, by a real click when visible, otherwise in the page.
 * Allowed with any editor or popup list open: "unmount while an editor is
 * open" is a scenario (bug 05, fixed, was the select editor's case).
 */
export const mountToggle: Gen = actions(() => {
  const x = g();
  if (x.faulted) return [];
  const visible = (t().fixture || []).filter((f) => f.testId === MOUNT);
  return visible.length > 0 ? visible.map((f) => clickOf("button", null, f.testId, f.x, f.y)) : [mountToggleAnywhere()];
});

/** The other fixture controls (filter box, page buttons). */
export const otherFixtureClicks: Gen = grid(actions(() =>
  (t().fixture || [])
    .filter((f) => f.testId !== MOUNT && f.testId !== "fixture-reset-counters")
    .map((f) => clickOf("button", null, f.testId, f.x, f.y)),
));
