// Action module: `roundtrip`, copy the cursor's selection and paste the
// copied text straight back on the same level root, in one action. It acts
// on the focused grid root (offered when a root has focus and a cell cursor),
// and is used by the editing rule "copying a selection and pasting it back
// changes nothing" (`roundTripUnchanged`).
//
// A `copy` event on the focused root, then wait (up to 30 frames)
// for the fixture's copy counter (`window.__nuagridCopies`, bumped each time
// the grid writes to the clipboard) to move, so a stale copy is never
// pasted; then a `paste` event with the bridge's `lastCopy()` on the same
// root. Each run is recorded on `window.__nuagridSpecRoundTrip` (runs so
// far, and whether this one pasted), which the `ix` reader reports, so
// `roundTripUnchanged` fails a round trip that had nothing to paste instead
// of passing it.
import { actions } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
import type { ActionTemplate } from "@antithesishq/bombadil/browser";
import { cursor, focus } from "../extract/core.ts";
import { customAction, nextFrame } from "./custom.ts";
import { SEL } from "./dom.ts";

type Bridge = { lastCopy(): string | null };
type Page = {
  __nuagridDebug?: Bridge;
  __nuagridCopies?: number;
  __nuagridSpecRoundTrip?: { n: number; pasted: boolean };
};

const MAX_COPY_FRAMES = 30;

export const roundTripAction = customAction("roundtrip", async (document, window) => {
  const page = window as unknown as Page;
  const run = { n: (page.__nuagridSpecRoundTrip?.n ?? 0) + 1, pasted: false };
  page.__nuagridSpecRoundTrip = run;
  const root = document.activeElement;
  if (!root || !root.matches(SEL.root)) return false;
  const bridge = page.__nuagridDebug;
  if (!bridge || typeof page.__nuagridCopies !== "number") return false;
  const DT = (window as unknown as { DataTransfer: typeof DataTransfer }).DataTransfer;
  const CE = (window as unknown as { ClipboardEvent: typeof ClipboardEvent }).ClipboardEvent;
  const before = page.__nuagridCopies;
  root.dispatchEvent(new CE("copy", { clipboardData: new DT(), bubbles: true, cancelable: true }));
  for (let i = 0; i < MAX_COPY_FRAMES && page.__nuagridCopies === before; i++) await nextFrame(window);
  if (page.__nuagridCopies === before) return false;
  const text = bridge.lastCopy();
  if (text === null || text === "") return false;
  const data = new DT();
  data.setData("text/plain", text);
  root.dispatchEvent(new CE("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  run.pasted = true;
  await nextFrame(window);
  return true;
});

/** `roundtrip` on the focused root, when it holds a cell cursor. */
export const roundTrip: ActionGenerator<ActionTemplate> = actions(() => {
  const f = focus.current as { kind?: string; path?: string | null } | null;
  const c = cursor.current as { cells?: Array<{ path: string; status: string | null }> } | null;
  if (!f || f.kind !== "grid" || !c || !c.cells) return [];
  return c.cells.some((x) => x.path === f.path && x.status === "focus") ? [roundTripAction()] : [];
});
