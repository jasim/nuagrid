// The facts of the debug bridge's contract that its readers must share with
// it: the runtime states `runtime()` reports, which runtime refusals mean
// "disposed" or "faulted", and the render-count key format of
// `renders().cells`. This module has no imports, so the property specs load
// it directly (Bombadil's bundler needs explicit extensions, which
// debug-bridge.ts's own imports lack); debug-bridge.ts re-exports all of it.
//
// Render-count keys: a row id is `<path>#<kind>#<encoded row key>` and its
// path and key segments percent-encode `#`, so a row id holds exactly two
// `#`. A cell key is `${rowId}#${colId}`: its third `#` ends the row id, and
// everything after it is the column id, even when the column id holds `#`.

/** What the bridge's `runtime()` reports. */
export type DebugRuntimeState = "live" | "disposed" | "faulted" | "unmounted";

/** The message of an `Error`, or a string form of any other thrown value. */
export function messageOf(error: unknown): string {
  try {
    if (error instanceof Error) return error.message;
    if (typeof error === "string") return error;
    return String(error);
  } catch {
    return "[unprintable error]";
  }
}

const DISPOSED_PREFIX = "GridRuntime has been disposed";
const FAULTED_PREFIX = "GridRuntime has faulted";

/**
 * Why a runtime read threw: `"disposed"` or `"faulted"` when the error is
 * the runtime's own refusal (by its message, the only signal the runtime
 * gives), `null` for any other error. Once a runtime is disposed its reads
 * say so even if it faulted before.
 */
export function runtimeFailureOf(error: unknown): "disposed" | "faulted" | null {
  const message = messageOf(error);
  if (message.startsWith(DISPOSED_PREFIX)) return "disposed";
  if (message.startsWith(FAULTED_PREFIX)) return "faulted";
  return null;
}

export function cellRenderKey(rowId: string, colId: string): string {
  return `${rowId}#${colId}`;
}

export function parseCellRenderKey(
  key: string,
): { rowId: string; colId: string } | null {
  const first = key.indexOf("#");
  const second = first < 0 ? -1 : key.indexOf("#", first + 1);
  const third = second < 0 ? -1 : key.indexOf("#", second + 1);
  if (third < 0) return null;
  return { rowId: key.slice(0, third), colId: key.slice(third + 1) };
}
