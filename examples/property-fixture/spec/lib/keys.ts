// Key codes for `PressKey` and the `key` custom actions for chords.
//
// `PressKey` sends trusted key events without modifiers. Chords the grid
// acts on are synthetic `KeyboardEvent`s dispatched on
// `document.activeElement` with `bubbles` and `cancelable` set and `key`
// and `code` as a browser would set them. The grid does not check
// `isTrusted`, so it acts on them; the browser gives them no default action.
//
// One registered custom action per chord, named
// `key:<Mods>+<Key>` (for example `key:Ctrl+Shift+End`), with no arguments.
// `--swarm` switches custom actions by name, so it can drop Shift+arrows
// and keep Ctrl+arrows, and the trace's action list reads as the chord.
//
// WORKAROUND: the synthetic chords stand in for a `PressKey` that cannot
// carry modifiers in Bombadil 0.8.0 (`PressKey: { code: number }`).
// https://github.com/antithesishq/bombadil/pull/456 (open as of 2026-11-23,
// for issue #251) adds `PressKey: { code, shift?, ctrl?, alt?, meta? }`,
// dispatched as trusted CDP key events with the modifier mask held. It
// also sets `event.code` to the physical code (`KeyM`, not `m`). Once a
// Bombadil release includes it, replace the `key:<chord>` custom actions
// with `PressKey` plus modifier flags, and change the action matchers that
// read chord names (`formulas.ts`, `properties/interaction.ts`,
// `properties/structure.ts`, `properties/performance.ts`) to read the flags.
import type { ActionTemplate } from "@antithesishq/bombadil/browser";
import { customAction } from "./custom.ts";
import table from "./keys.json";

export type PlainKey = keyof typeof table.plain;
export const KEY: Record<PlainKey, number> = table.plain;
export const DIGIT_CODES: number[] = table.digits;
export const LETTER_CODES: number[] = table.letters;

/** `PressKey` template for a key name or code. */
export function press(key: PlainKey | number): ActionTemplate {
  return { PressKey: { code: typeof key === "number" ? key : KEY[key] } };
}

export type ChordWhere = "grid" | "editor" | "any";

export type Chord = {
  /** `Shift+ArrowDown`, `Ctrl+Shift+End`: also the action name after `key:`. */
  name: string;
  key: string;
  code: string;
  shift: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  /** Where focus must be for the chord to be offered. */
  where: ChordWhere;
};

// `key` and `code` as a browser sets them for these keys.
const KEY_VALUE: Record<string, string> = { Space: " " };

function chordsFromTable(): Chord[] {
  const out: Chord[] = [];
  for (const group of table.chords) {
    for (const k of group.keys) {
      out.push({
        name: group.mods.join("+") + "+" + k,
        key: KEY_VALUE[k] ?? k,
        code: k,
        shift: group.mods.indexOf("Shift") >= 0,
        ctrl: group.mods.indexOf("Ctrl") >= 0,
        meta: group.mods.indexOf("Meta") >= 0,
        alt: group.mods.indexOf("Alt") >= 0,
        where: group.where as ChordWhere,
      });
    }
  }
  return out;
}

export const CHORDS: Chord[] = chordsFromTable();

function dispatchChord(document: Document, window: Window, c: Chord, type: "keydown" | "keyup"): boolean {
  const target = document.activeElement ?? document.body;
  if (!target) return false;
  const KE = (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
  target.dispatchEvent(new KE(type, {
    key: c.key, code: c.code, bubbles: true, cancelable: true,
    shiftKey: c.shift, ctrlKey: c.ctrl, metaKey: c.meta, altKey: c.alt,
  }));
  return true;
}

// Registered at module top level, in both worlds (no DOM access here).
const CHORD_ACTIONS: Record<string, () => ActionTemplate> = {};
for (const c of CHORDS) {
  CHORD_ACTIONS[c.name] = customAction("key:" + c.name, (document, window) => {
    const ok = dispatchChord(document, window, c, "keydown");
    if (ok) dispatchChord(document, window, c, "keyup");
    return ok;
  });
}

/** The `key:<chord>` custom action template for a chord name. */
export function chord(name: string): ActionTemplate {
  const make = CHORD_ACTIONS[name];
  if (!make) throw new Error("unknown chord " + name);
  return make();
}
