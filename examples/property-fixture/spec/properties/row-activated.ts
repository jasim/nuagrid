// Rules (properties/) for row activation: which gestures produce a
// `rowActivated` event, how many, and for which row. Used by spec/row-activated.ts
// and scratch/row-activated-broken.ts.
//
// - activationOnlyWhenConfigured: a grid configured without activation never
//   reports one.
// - activationFromConfiguredGesture: every event follows a configured gesture
//   whose trigger the event names.
// - activationCarriesActiveRow: the event's row is the cursor's row as the DOM
//   shows it, and it renders as a record row, never a group or other
//   structural row.
// - configuredGestureActivates: a configured gesture on a row that can be
//   activated activates it (a click or Enter once, a double click at least once).
// - Reach rules (`reach*` functions, run by spec/reach/row-activated.ts): each
//   gesture and look-alike came up under its preset.
//
// The configuration (`mode`, `startsOn`) is read from the grid's live
// interaction config, so those rules compare the grid's own configuration with
// what the DOM and the event log show; they do not restate the presets.
//
// Where the rules come from. Each restates the grid's documentation and
// nothing more:
//
// - `packages/grid/README.md` and `core/runtime/README.md`: `rowActivated`
//   reports every successful configured row activation; repeated activation
//   of the same active row produces repeated events. The event carries the
//   active row (`emitter.ts`: "A configured keyboard or pointer gesture
//   activated the current row").
// - The preset doc comments (core/types/interaction.ts):
//   `CELL_GRID_WITH_ROW_CLICK_ACTIVATION` activates on a plain click ("the
//   click still places the cell cursor first"; "Enter stays reserved for
//   cell editing, so no keyboard gesture is added");
//   `ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION` activates on Enter and
//   double-click; a preset without `activation` never activates.
// - Ruling 27: a
//   click on the row-selection checkbox only checks the row, under every
//   preset.
// - `focusRow` (runtime.ts): finding a row is not a gesture, so it never
//   activates. Host cursor commands are not gestures either.
// - Only a row-selectable row (data, rollup, draft) activates, in either
//   mode: group, subtotal, opening, closing and footer rows never do
//   (runtime README, the event list; phase 13 owner ruling 3, which made
//   the cell-grid click preset match the row-list rule).
//
// What the grid is configured to do comes from the live configuration's
// `activeRow.activation.startsOn` (`x.startsOn`, extract/row-activated.ts),
// not from a copy of the presets. Which gesture an action was comes from the
// action alone (its name, test id and arguments); which rows can be
// activated is never worked out here: a claim that a gesture must activate
// rests on the cursor having landed on that row (the press placed it there)
// and the row being rendered as a data row.
//
// Runs in Bombadil's engine (plain ES2021, no DOM). Reads the `ra` reader
// (extract/row-activated.ts), `epoch`, `actionLog` and `lastAction`.
import { always, next, type Formula } from "@antithesishq/bombadil";
import { actionLog, epoch } from "../extract/core.ts";
import { ra, type Ra } from "../extract/row-activated.ts";
import { currentAction, type NormalAction } from "../lib/formulas.ts";
import { reached } from "../lib/reach.ts";
import { CLICK_CELL, DBLCLICK_CELL } from "../lib/row-activated-names.ts";
import columnsJson from "../../shared/columns.json";

const SELECT_COL = columnsJson.rowSelectionColumn;
const ENTER = 13;

function cur(): Ra {
  return ra.current as unknown as Ra;
}

/** Cumulative dispatches of custom action `name` in this document that found their target. */
function hits(name: string): number {
  const l = actionLog.current as unknown as { hits?: Record<string, number> } | null;
  return (l && l.hits && l.hits[name]) || 0;
}

function configured(x: Ra, gesture: string): boolean {
  return x.startsOn.indexOf(gesture) >= 0;
}

/** A real click or double click aimed at a data cell (`cell:<path>:<colId>`), or anywhere in the body (`cell-area`). */
function onCell(act: NormalAction, alsoArea: boolean): boolean {
  if (act.kind !== "Click" && act.kind !== "DoubleClick") return false;
  const id = act.testId || "";
  return id.indexOf("cell:") === 0 || (alsoArea && id === "cell-area");
}

/**
 * Whether `act` is a configured gesture that the event's `trigger` names.
 * - `pointer:click`: a plain click on a row (a real `Click` on a data cell
 *   or the body; a real `DoubleClick`, whose click is a click too;
 *   `activate:click-cell`, and `activate:dblclick-cell`, which clicks twice
 *   before its double click).
 * - `pointer:doubleClick`: a real `DoubleClick` on a data cell, or
 *   `activate:dblclick-cell`.
 * - `keyboard:enter`: a plain Enter (`PressKey` 13).
 * Everything else (a checkbox click, a chevron or header click, a modified
 * click, any other key or chord, a host call, Wait) is no gesture.
 */
function gestureNamed(x: Ra, trigger: string, act: NormalAction): boolean {
  const custom = act.kind === "Custom" ? act.name : "";
  if (trigger === "pointer:click") {
    return configured(x, "click") && (onCell(act, true) || custom === CLICK_CELL || custom === DBLCLICK_CELL);
  }
  if (trigger === "pointer:doubleClick") {
    return configured(x, "doubleClick") && ((act.kind === "DoubleClick" && onCell(act, false)) || custom === DBLCLICK_CELL);
  }
  if (trigger === "keyboard:enter") {
    return configured(x, "enter") && act.kind === "PressKey" && act.code === ENTER;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Configuration (strict)

/**
 * @rule A grid configured without row activation never reports one.
 * @why An application wires `rowActivated` to open a record or navigate;
 *   under a preset that does not activate rows, no gesture may do that.
 *
 * When the live configuration has no `activeRow.activation` (every preset
 * except `CELL_GRID_WITH_ROW_CLICK_ACTIVATION` and
 * `ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION`): no `rowActivated` event is
 * recorded, in any state.
 */
export const activationOnlyWhenConfigured = always(() => {
  const x = cur();
  if (!x.ready || x.startsOn.length > 0) return true;
  return x.count === 0;
});

// ---------------------------------------------------------------------------
// Each event (on the state the action produced)

/**
 * @rule Every row activation follows a configured gesture, and its trigger
 *   names that gesture.
 * @why A row opens only when the user did what the preset says opens it: a
 *   checkbox tick, a chevron, a header, a host cursor command or a key the
 *   preset does not name must not open a record.
 *
 * Every `rowActivated` event recorded in a state follows the action that
 * produced it, and that action is one of the gestures the configuration
 * names, the one the event's `trigger` names: a plain click on a cell under
 * `startsOn: ["click"]`; Enter, or a double click on a cell, under
 * `["enter", "doubleClick"]`. Never after Enter under the click preset (it
 * stays for editing), another key or chord, a checkbox click (ruling 27), a
 * chevron or header click, a modified click, `focusRow` or another host
 * command, a reload, or Wait. A real `Click` aimed at a data cell counts as
 * a click on its row whatever it lands on, so a real click that lands on
 * the checkbox is not judged here; the named checkbox clicks are.
 */
export const activationFromConfiguredGesture = always(() => {
  const x = cur();
  if (!x.ready || x.count === 0) return true;
  const act = currentAction();
  return x.events.every((e) => gestureNamed(x, e.trigger, act));
});

/** Row kinds the runtime README's event list says never activate (`rowActivated`: only a data, rollup or draft row does). */
const STRUCTURAL_KINDS = ["group", "subtotal", "opening", "closing", "footer"];

/**
 * @rule A row activation reports the active row: the row the cursor is on
 *   after the gesture, a displayed record row, never a group, subtotal or
 *   other structural row, in either mode.
 * @why The event carries "the current row"; a handler that opens the record
 *   it names must open the row the user sees as active.
 *
 * For every `rowActivated` event recorded in a state: its row is the
 * cursor's row in that state (the cell cursor in a cell grid, the row
 * cursor in a row list, both read from the DOM's cursor marks), in the same
 * level; the level renders it; and the kind it renders with (`data-row-kind`)
 * is not a structural one (`group`, `subtotal`, `opening`, `closing`,
 * `footer`), whatever the mode. A group row under the
 * cell-grid click preset used to activate, and the rule accepted it there
 * (phase 13 owner ruling 3). The test page installs no `rowActivated`
 * handler that moves the cursor.
 */
export const activationCarriesActiveRow = always(() => {
  const x = cur();
  if (!x.ready || x.count === 0) return true;
  const c = x.cursor;
  return x.events.every((e) => c !== null && e.path === c.path && e.rowId === c.rowId &&
    e.kind !== "" && STRUCTURAL_KINDS.indexOf(e.kind) < 0);
});

// ---------------------------------------------------------------------------
// Each configured gesture (transition)

type Fired = { gesture: "click" | "doubleClick" | "enter"; path: string; rowId: string };

/**
 * The configured gesture `act` was, with the row it was made on, when the
 * evidence says the row can be activated: else null.
 * - `activate:click-cell` under `click`, dispatched, not on the
 *   row-selection column, and the cursor is on that row afterwards (the
 *   press placed it there), rendered as a data row.
 * - `activate:dblclick-cell` under `doubleClick` in a row list, the same
 *   way.
 * - Enter (`PressKey` 13) under `enter` in a row list, with DOM focus on the
 *   level root that holds the row cursor, on a data row.
 */
function firedOn(b: Ra, a: Ra, act: NormalAction, dispatched: (name: string) => boolean): Fired | null {
  if (act.kind === "Custom" && (act.name === CLICK_CELL || act.name === DBLCLICK_CELL)) {
    const gesture = act.name === CLICK_CELL ? "click" : "doubleClick";
    if (!configured(b, gesture) || (gesture === "doubleClick" && b.mode !== "row-list")) return null;
    if (!dispatched(act.name)) return null;
    const path = String(act.args[0] ?? ""), rowId = String(act.args[1] ?? ""), colId = String(act.args[2] ?? "");
    const c = a.cursor;
    if (colId === SELECT_COL || !c || c.path !== path || c.rowId !== rowId || c.kind !== "data") return null;
    return { gesture, path, rowId };
  }
  if (act.kind === "PressKey" && act.code === ENTER && configured(b, "enter") && b.mode === "row-list") {
    const c = b.cursor;
    if (!c || b.focusPath !== c.path || c.kind !== "data") return null;
    return { gesture: "enter", path: c.path, rowId: c.rowId };
  }
  return null;
}

type Check = (b: Ra, a: Ra, act: NormalAction, dispatched: (name: string) => boolean) => boolean;

/** The custom actions whose dispatch a check asks about. */
const COUNTED = [CLICK_CELL, DBLCLICK_CELL, "select:checkbox"];

/**
 * `check` over the next transition of one document, both states ready, with
 * the action between them and whether a counted custom action found its
 * target in it; `otherwise` across a new document or a state not ready.
 */
function overNextStep(otherwise: boolean, check: Check): Formula {
  const b = cur();
  const e0 = epoch.current;
  const before: Record<string, number> = {};
  for (const n of COUNTED) before[n] = hits(n);
  return next(() => {
    const a = cur();
    if (epoch.current !== e0 || !b.ready || !a.ready) return otherwise;
    return check(b, a, currentAction(), (name) => hits(name) > (before[name] || 0));
  });
}

/**
 * @rule A configured gesture on a row that can be activated activates it:
 *   a click or an Enter exactly once, a double click at least once.
 * @why "Every successful configured row activation" is reported; a click
 *   or Enter that opens nothing, or opens twice, breaks the application's
 *   detail view.
 *
 * - Click (`startsOn` has "click"): a plain press and click on a cell
 *   (`activate:click-cell`, not on the row-selection column) after which the
 *   cursor is on that row, rendered as a data row, produces exactly one
 *   `rowActivated` event, for that row.
 * - Enter (row list, "enter"): a plain Enter while DOM focus is on the
 *   level root holding the row cursor, on a data row, produces exactly one
 *   event, for that row.
 * - Double click (row list, "doubleClick"): `activate:dblclick-cell` after
 *   which the row cursor is on that row, a data row, produces at least one
 *   event for that row.
 *
 * No claim when the log dropped events before they were read, or on a row
 * the cursor did not land on (a footer, a press that was refused). A state
 * with no event fails.
 */
export const configuredGestureActivates = always(() => overNextStep(true, (b, a, act, dispatched) => {
  if (a.lost) return true;
  const f = firedOn(b, a, act, dispatched);
  if (!f) return true;
  const mine = a.events.filter((e) => e.path === f.path && e.rowId === f.rowId);
  if (f.gesture === "doubleClick") return mine.length >= 1;
  return a.count === 1 && mine.length === 1;
}));

// ---------------------------------------------------------------------------
// Evidence (spec/reach/row-activated.ts; see lib/reach.ts). Which run this
// is comes from the URL's `interaction` parameter.

const CLICK_PRESET = "CELL_GRID_WITH_ROW_CLICK_ACTIVATION";
const LIST_PRESET = "ROW_PRIMARY_MASTER_DETAIL_WITH_ACTIVATION";

/** Within the reach bound, on a run whose `interaction` parameter `preset` accepts, `fired` holds of some transition. */
function reachStep(preset: (p: string) => boolean, fired: Check): Formula {
  return reached((x) => preset(x.interaction || ""), () => overNextStep(false, fired));
}

function gestureActivated(g: Fired["gesture"]): Check {
  return (b, a, act, dispatched) => {
    const f = firedOn(b, a, act, dispatched);
    return f !== null && f.gesture === g && a.events.some((e) => e.path === f.path && e.rowId === f.rowId);
  };
}

/** Click preset: `configuredGestureActivates` met a click on an activatable row, and it activated. */
export function reachClickActivated(): Formula {
  return reachStep((p) => p === CLICK_PRESET, gestureActivated("click"));
}

/**
 * Click preset: `activate:click-cell` on a group or other structural row
 * found its cell and left the cursor on that row, the case
 * `activationCarriesActiveRow` must see fire nothing.
 */
export function reachStructuralRowClick(): Formula {
  return reachStep((p) => p === CLICK_PRESET, (_b, a, act, dispatched) => {
    if (act.kind !== "Custom" || act.name !== CLICK_CELL || !dispatched(CLICK_CELL)) return false;
    const c = a.cursor;
    return c !== null && c.rowId === String(act.args[1] ?? "") && STRUCTURAL_KINDS.indexOf(c.kind) >= 0;
  });
}

/** Row-list activation preset: the same for Enter. */
export function reachEnterActivated(): Formula {
  return reachStep((p) => p === LIST_PRESET, gestureActivated("enter"));
}

/** Row-list activation preset: the same for a double click. */
export function reachDoubleClickActivated(): Formula {
  return reachStep((p) => p === LIST_PRESET, gestureActivated("doubleClick"));
}

/** Click preset: a plain checkbox click (`select:checkbox`) reached its checkbox (the ruling 27 look-alike). */
export function reachCheckboxClick(): Formula {
  return reachStep((p) => p === CLICK_PRESET, (_b, _a, act, dispatched) =>
    act.kind === "Custom" && act.name === "select:checkbox" && dispatched("select:checkbox"));
}

/** Click preset: Enter pressed with DOM focus on the level root holding the cursor (Enter stays for editing). */
export function reachEnterUnderClick(): Formula {
  return reachStep((p) => p === CLICK_PRESET, (b, _a, act) =>
    act.kind === "PressKey" && act.code === ENTER && b.cursor !== null && b.focusPath === b.cursor.path);
}

/** Either activation preset: the host's `focusRow` moved the cursor to another row. */
export function reachFocusRow(): Formula {
  return reachStep((p) => p === CLICK_PRESET || p === LIST_PRESET, (b, a, act) =>
    act.kind === "Custom" && act.name === "host:focus-row" && a.cursor !== null &&
    (b.cursor === null || b.cursor.path !== a.cursor.path || b.cursor.rowId !== a.cursor.rowId));
}

/**
 * Neither activation preset (no `interaction` parameter means the fixture's
 * default preset): `activationOnlyWhenConfigured` met a click on a cell or an
 * Enter on a focused level, the gestures that activate under the activation
 * presets, while the live configuration names no activation.
 */
export function reachGestureWithoutActivation(): Formula {
  return reachStep((p) => p !== CLICK_PRESET && p !== LIST_PRESET, (b, _a, act, dispatched) =>
    b.startsOn.length === 0 &&
    ((act.kind === "Custom" && (act.name === CLICK_CELL || act.name === DBLCLICK_CELL) && dispatched(act.name)) ||
      (act.kind === "PressKey" && act.code === ENTER && b.focusPath !== null)));
}
