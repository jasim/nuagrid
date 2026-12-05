// Captures what the grid copies, for `lastCopy()`. This module defines the
// recorder; the test page installs it on `navigator.clipboard` at load.
//
// The grid copies through `navigator.clipboard.write([new ClipboardItem({
// "text/plain": blobPromise })])` when `ClipboardItem` exists, else
// `writeText`; the copy context menu uses `writeText`. This replaces both,
// reads the text, records it, and never calls the real clipboard (a synthetic
// `copy` event has no user activation and a headless Chrome may refuse it).
// The text arrives at least one microtask after the `copy` event.

type ClipboardItemLike = {
  readonly types: readonly string[];
  getType(type: string): Promise<{ text(): Promise<string> }>;
};

// Method syntax on purpose: it lets the DOM's `Clipboard` (whose `write`
// takes real `ClipboardItem`s) be passed where this narrower shape is asked.
export type ClipboardLike = {
  write?(items: ClipboardItemLike[]): Promise<void>;
  writeText?(text: string): Promise<void>;
};

/**
 * Replaces `write` and `writeText` on `clipboard` (usually
 * `navigator.clipboard`) with recorders that call `setLastCopy` with the
 * plain text. Returns a function that restores the originals.
 */
export function installClipboardRecorder(
  clipboard: ClipboardLike,
  setLastCopy: (text: string | null) => void,
): () => void {
  const target = clipboard as Record<string, unknown>;
  const had = {
    write: Object.prototype.hasOwnProperty.call(clipboard, "write"),
    writeText: Object.prototype.hasOwnProperty.call(clipboard, "writeText"),
  };
  const original = { write: target.write, writeText: target.writeText };

  const recordWrite = async (items: ClipboardItemLike[]): Promise<void> => {
    for (const item of items) {
      if (!item.types.includes("text/plain")) continue;
      const blob = await item.getType("text/plain");
      setLastCopy(await blob.text());
      return;
    }
  };
  const recordWriteText = async (text: string): Promise<void> => {
    setLastCopy(String(text));
  };

  Object.defineProperty(clipboard, "write", {
    configurable: true,
    writable: true,
    value: recordWrite,
  });
  Object.defineProperty(clipboard, "writeText", {
    configurable: true,
    writable: true,
    value: recordWriteText,
  });

  return () => {
    for (const key of ["write", "writeText"] as const) {
      if (had[key]) {
        Object.defineProperty(clipboard, key, {
          configurable: true,
          writable: true,
          value: original[key],
        });
      } else {
        delete target[key];
      }
    }
  };
}
