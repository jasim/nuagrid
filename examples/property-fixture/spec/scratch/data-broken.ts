// Breaks the page on purpose, to show each data-correctness rule
// (properties/data.ts) can fail. Test code only: one custom action installs
// page-side breaks once per document; the grid is untouched. Every break but
// one changes what the page does (its events, its DOM or its server); the
// rejection rule's break instead makes the bridge report a wrong value,
// because only the grid could keep a rejected value, and it is not changed
// for tests.
//
//   node scripts/property.mjs test spec/scratch/data-broken.ts "?source=rest&latency=300&failRate=0.3" --port 4710 --time-limit 2m --keep-going
//
// Breaks, and the rule each should trip:
// - Enter or Tab in a text or number editor first appends "0" to the
//   editor's text, so the cell shows other text than the editor showed
//   (`commitShowsTyped`).
// - Enter or Tab in a date editor first sets its date to 1999-12-31, so the
//   cell shows another date than the editor showed
//   (`dateCommitStoresShownValue`).
// - Escape in a text or number editor sets its text to "1" and presses
//   Enter instead, so Escape writes (`escapeKeepsStored`).
// - Every second paste writes its text with "9" appended to every field
//   (`pasteShowsPastedText`; and `pasteAgainChangesNothing` when the second
//   of two same pastes differs from the first).
// - The `tamper` action rewrites the text of a rendered name cell
//   (`displayMatchesStored`).
// - `window.__nuagridDebug` is wrapped so a cell whose save was rejected
//   reports the rejected value (`rejectedRestoresStored`).
// - The fake server answers writes as saved without storing them
//   (`setFault("drop-writes")`; `serverMatchesGrid`).
import { actions, weighted } from "@antithesishq/bombadil/browser";
import { customAction } from "../lib/custom.ts";
import { editActions } from "../edit.ts";

export { noActionErrors } from "../lib/formulas.ts";
export {
  commitShowsTyped, dateCommitStoresShownValue, escapeKeepsStored, rejectedRestoresStored, pasteShowsPastedText, pasteAgainChangesNothing,
  displayMatchesStored, serverMatchesGrid, dataReaderSeesGrid,
} from "../properties/data.ts";

const FLAG = "__nuagridDataBroken";

const install = customAction("break:data", (document, window) => {
  const w = window as unknown as Record<string, any>;
  if (w[FLAG]) return true;
  w[FLAG] = true;
  const proto = (window as unknown as { HTMLInputElement: typeof HTMLInputElement }).HTMLInputElement.prototype;
  const setValue = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  const KE = (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
  const IE = (window as unknown as { Event: typeof Event }).Event;
  const editorInput = (t: EventTarget | null): HTMLInputElement | null => {
    const el = t as HTMLInputElement | null;
    if (!el || !el.closest || !el.closest('[data-grid-part="editor-overlay"]')) return null;
    return el.tagName === "INPUT" && el.type === "text" ? el : null;
  };
  const dateInput = (t: EventTarget | null): HTMLInputElement | null => {
    const el = t as HTMLInputElement | null;
    if (!el || !el.closest || !el.closest('[data-grid-part="editor-overlay"]')) return null;
    return el.tagName === "INPUT" && el.type === "date" ? el : null;
  };
  const write = (el: HTMLInputElement, v: string) => {
    setValue.call(el, v);
    el.dispatchEvent(new IE("input", { bubbles: true }));
  };
  let replaying = false;
  document.addEventListener("keydown", (e: KeyboardEvent) => {
    const date = dateInput(e.target);
    if (date && !replaying && (e.key === "Enter" || e.key === "Tab") && date.value !== "1999-12-31") write(date, "1999-12-31");
    const el = editorInput(e.target);
    if (!el || replaying) return;
    if (e.key === "Enter" || e.key === "Tab") write(el, el.value + "0");
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      write(el, "1");
      replaying = true;
      try {
        el.dispatchEvent(new KE("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
      } finally {
        replaying = false;
      }
    }
  }, true);

  let pasting = false;
  let pastes = 0;
  document.addEventListener("paste", (e: ClipboardEvent) => {
    if (pasting || !e.clipboardData) return;
    if (++pastes % 2 === 1) return;
    const text = e.clipboardData.getData("text/plain");
    e.stopImmediatePropagation();
    e.preventDefault();
    const DT = (window as unknown as { DataTransfer: typeof DataTransfer }).DataTransfer;
    const CE = (window as unknown as { ClipboardEvent: typeof ClipboardEvent }).ClipboardEvent;
    const data = new DT();
    data.setData("text/plain", text.split("\n").map((l) => (l === "" ? l : l.split("\t").map((f) => f + "9").join("\t"))).join("\n"));
    pasting = true;
    try {
      e.target!.dispatchEvent(new CE("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    } finally {
      pasting = false;
    }
  }, true);

  // The bridge, wrapped: a rejected cell reports the rejected value.
  const real = w.__nuagridDebug;
  if (real) {
    const kept: Record<string, unknown> = {};
    const wrapped = Object.create(null);
    for (const k of Object.keys(real)) wrapped[k] = (...args: unknown[]) => real[k](...args);
    wrapped.levels = () => {
      for (const e of real.events()) {
        if (e.type === "failed" && e.payload && e.payload.mark === "rejected" && e.payload.op && e.payload.op.kind === "set") {
          const op = e.payload.op;
          kept[e.payload.path + "#data#" + op.rowKey + "\t" + op.colId] = op.value;
        }
      }
      return real.levels().map((l: any) => ({
        ...l,
        rows: l.rows.map((r: any) => {
          const raw = { ...r.raw };
          for (const c of Object.keys(raw)) if (r.id + "\t" + c in kept) raw[c] = kept[r.id + "\t" + c];
          return { ...r, raw };
        }),
      }));
    };
    w.__nuagridDebug = wrapped;
  }

  // The server stores nothing it is sent.
  if (w.__nuagridFixtureServer) w.__nuagridFixtureServer.setFault("drop-writes");
  return true;
});

/** Rewrites the text of the first rendered name cell that is not being edited. */
const tamper = customAction("break:tamper", (document) => {
  const host = document.querySelector('[data-grid-part="cell"][data-col-id="name"]:not([data-cell-status="editing"])');
  const cell = host ? host.querySelector("span") ?? host : null;
  if (!cell) return false;
  cell.textContent = (cell.textContent ?? "") + "~";
  return true;
});

export const brokenActions = weighted([
  [30, actions(() => [install()])],
  [3, actions(() => [tamper()])],
  [300, editActions],
]);
