import { useEffect, type RefObject } from "react";
import type { GridRuntime } from "../../runtime/runtime";
import type { GridPath } from "../../types/identity";
import type { GridPresentation } from "../../types/presentation";
import { parseClipboardTable, serializeGridCopyTargetToTsv } from "../../copy";
import { resolveGridCopyTargetFromActiveCell } from "../../copy/target";

/**
 * Handles Cmd/Ctrl+C and Cmd/Ctrl+V (and the browser's Edit menu) while the
 * grid itself has focus in a cell grid.
 *
 * Copy writes the selected range, or the active cell, as tab-separated text,
 * so it pastes into a spreadsheet as cells. Paste reads tab-separated text
 * and writes it through `level.pasteCells`.
 *
 * Both handlers act only when the event target is this grid's root element.
 * While an editor is open, the event targets the editor's input, so the
 * browser copies and pastes text inside the input as usual. A nested grid
 * has its own root, so a parent grid ignores events from a child grid.
 */
export function useGridClipboard(
  containerRef: RefObject<HTMLDivElement | null>,
  runtime: GridRuntime,
  path: GridPath,
  presentation: GridPresentation,
): void {
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    if (runtime.interaction.mode !== "cell-grid") return;

    function onCopy(event: ClipboardEvent) {
      if (event.target !== root) return;
      const target = resolveGridCopyTargetFromActiveCell(runtime, presentation);
      if (!target || target.path !== path) return;
      event.preventDefault();
      const text = serializeGridCopyTargetToTsv(runtime, target, {
        includeHeaders: false,
      });
      void writeClipboardText(text).catch(() => {});
    }

    function onPaste(event: ClipboardEvent) {
      if (event.target !== root) return;
      const text = event.clipboardData?.getData("text/plain");
      if (!text) return;
      event.preventDefault();
      runtime.level(path).pasteCells(parseClipboardTable(text), presentation);
    }

    root.addEventListener("copy", onCopy);
    root.addEventListener("paste", onPaste);
    return () => {
      root.removeEventListener("copy", onCopy);
      root.removeEventListener("paste", onPaste);
    };
  }, [containerRef, runtime, path, presentation]);
}

// A column's copy behaviour may load labels before the text is ready, so the
// text arrives as a promise. Safari accepts a clipboard write after an await
// only when the pending text is handed to `ClipboardItem` during the user's
// key press. Other browsers also accept this form, and `writeText` covers
// browsers without `ClipboardItem`.
async function writeClipboardText(text: Promise<string | null>): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard;
  if (!clipboard) return;
  if (typeof ClipboardItem !== "undefined" && clipboard.write) {
    const blob = text.then(
      (value) => new Blob([value ?? ""], { type: "text/plain" }),
    );
    await clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    return;
  }
  const value = await text;
  if (value != null) await clipboard.writeText(value);
}
