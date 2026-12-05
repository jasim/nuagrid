// The test page's side of the peek-inside window (`window.__nuagridDebug`,
// built by `packages/grid/testing/`).
//
// Page-level recorders and the stable `window.__nuagridDebug`, created once
// at page load and kept for the page's lifetime, so removing the grid and
// putting it back does not reset them and readers always find the same
// object. Counters, render counts, the event log, observer errors and
// the last copied text live in the recorders, so they are cumulative across
// mounts; between mounts `runtime()` is "unmounted" and the runtime reads are
// empty. The grid component mounts a bridge on each runtime with `mount`.

import {
  capabilitiesFor,
  controllerFor,
  cursorManagerFor,
  makeRowId,
  trailingEdge,
  type GridRuntime,
} from "@nuagrid/grid";
import {
  createDebugBridgeHost,
  createDebugRecorders,
  installClipboardRecorder,
  type DebugBridge,
  type DebugColumnGeometry,
  type DebugRecorders,
} from "../../../packages/grid/testing";
import { installHost } from "./host";
import { restLevelKey } from "./sources/rest";

declare global {
  interface Window {
    __nuagridDebug?: Required<DebugBridge>;
    /** How many times the grid has written to the clipboard on this page (copy rules tell a new copy from the last one by it). */
    __nuagridCopies?: number;
    /**
     * The bridge's interaction and levels when the grid last copied, so a
     * copy rule judges the copy against the selection and the row order it
     * was made from. With a REST source, a sort can land between the copy
     * and the next captured state and spread the same range over other rows.
     */
    __nuagridCopyContext?: { interaction: unknown; levels: unknown };
  }
}

export type FixtureDebug = {
  readonly recorders: DebugRecorders;
  /**
   * Mounts the bridge and the host handle on a runtime, with the page's
   * function that stops drawing its grid (`FixtureHostApi.disposeRuntime`);
   * returns the unmount function.
   */
  mount(runtime: GridRuntime, stopDrawing: () => void): () => void;
};

/**
 * What the page tells the bridge about virtualization (`windowing()`), which
 * turns on the windowed forms of the rules (README, "Windowed rules"):
 * - The grid virtualizes unless `virtualize=0`, so rows and columns may be
 *   windowed. Frozen columns (`frozen=N`, `__nuagridFixtureFrozen`) are
 *   declared pinned: they are always mounted. A design that windows only
 *   rows may narrow this to `columns: false`.
 * - `declareWindow=1` declares a row and a column window although the whole
 *   grid is mounted. A full DOM is a window of itself, so the windowed rules
 *   must pass there too; runs with it exercise the windowed forms on today's
 *   grid.
 * With `virtualize=0` and no `declareWindow=1`, no window: every windowed
 * rule demands the whole list.
 */
function declaredWindowing(): { rows: boolean; columns: boolean; pinnedColumns?: Record<string, string[]> } {
  const params = new URLSearchParams(window.location.search);
  const declared = params.get("declareWindow") === "1" || params.get("virtualize") !== "0";
  if (!declared) return { rows: false, columns: false };
  const frozen = window.__nuagridFixtureFrozen ? window.__nuagridFixtureFrozen() : {};
  return { rows: true, columns: true, pinnedColumns: frozen };
}

/**
 * Column widths of a level from its root's resolved track list. The runtime
 * holds no column widths yet (lane F adds them), so until then the page
 * reads the tracks: `getComputedStyle(root).gridTemplateColumns` resolves
 * every track to px, including tracks with no mounted cell, so a column
 * that is off screen still has a width here. Null when the level has no
 * root on screen or is not a CSS grid (cards).
 */
function domTrackGeometry(path: string, columnIds: readonly string[]): DebugColumnGeometry | null {
  const roots = document.querySelectorAll<HTMLElement>('[data-grid-part="root"]');
  let root: HTMLElement | null = null;
  for (const r of Array.from(roots)) if (r.getAttribute("data-grid-path") === path) root = r;
  if (!root) return null;
  const template = getComputedStyle(root).gridTemplateColumns;
  if (!template || template === "none") return null;
  let tracks = template.split(" ").map((t) => Number.parseFloat(t));
  // An `empty-selectable-cell` row header adds a track before the columns.
  if (root.getAttribute("data-row-header-kind") === "empty-selectable-cell") tracks = tracks.slice(1);
  // A virtualized level ends its track list with one filler track after the
  // columns (lane P6, level-column-layout.ts).
  if (tracks.length === columnIds.length + 1) tracks = tracks.slice(0, -1);
  if (tracks.length !== columnIds.length || tracks.some((t) => !Number.isFinite(t))) return null;
  const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 0;
  const offsets: number[] = [];
  let x = 0;
  for (const w of tracks) {
    offsets.push(Math.round(x * 100) / 100);
    x += w + gap;
  }
  return { source: "dom-tracks", widths: tracks.map((w) => Math.round(w * 100) / 100), offsets };
}

export function installDebug(): FixtureDebug {
  const recorders = createDebugRecorders();
  const host = createDebugBridgeHost(recorders);
  window.__nuagridDebug = Object.freeze(host.bridge);

  // The grid copies through `navigator.clipboard`; the recorder replaces
  // `write` and `writeText` so the text goes to `lastCopy()` and the real
  // clipboard is never touched. localhost is a secure context, so the
  // object exists; if it ever does not, give the recorder an empty one.
  if (!navigator.clipboard) {
    Object.defineProperty(navigator, "clipboard", { value: {}, configurable: true });
  }
  window.__nuagridCopies = 0;
  installClipboardRecorder(navigator.clipboard, (text) => {
    window.__nuagridCopies = (window.__nuagridCopies ?? 0) + 1;
    try {
      window.__nuagridCopyContext = { interaction: host.bridge.interaction(), levels: host.bridge.levels() };
    } catch {
      window.__nuagridCopyContext = undefined;
    }
    recorders.setLastCopy(text);
  });

  // The host API handle (`window.__nuagridHost`, src/host.ts), mounted on
  // the same runtime as the bridge.
  const hostApi = installHost();

  return {
    recorders,
    mount: (runtime, stopDrawing) => {
      const unmountBridge = host.mount(
        runtime,
        { controllerFor, cursorManagerFor, trailingEdge, makeRowId, capabilitiesFor },
        // The recorders' listeners are passed as `RuntimeArgs.on`.
        // `appliedQuery`: with `source=rest`, the sort and filter the fake
        // backend shaped the level's rows with (null with `source=memory`).
        {
          events: "installed",
          appliedQuery: (path) => window.__nuagridFixtureServer?.applied?.(restLevelKey(path)) ?? null,
          windowing: declaredWindowing,
          columnGeometry: domTrackGeometry,
        },
      );
      const unmountHost = hostApi.mount(runtime, stopDrawing);
      return () => {
        unmountHost();
        unmountBridge();
      };
    },
  };
}
