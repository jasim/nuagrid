import type { CellEditorProps, ParseResult } from "../../core/types/schema";
import { presetRuntime } from "../preset";

export function parseForCommit(
  props: CellEditorProps,
  raw: string,
): ParseResult {
  const runtime = presetRuntime(props.column);
  return runtime?.valueCodec.parse
    ? runtime.valueCodec.parse(raw, props)
    : { ok: true, value: raw };
}

// Reports what the editor would commit now, so the grid's own closes (listed
// at `CellEditorProps.setValue`) write it. Text the column cannot parse
// reports nothing, and such a close cancels the edit.
export function reportParsed(
  props: CellEditorProps,
  parsed: ParseResult,
): void {
  if (parsed.ok) props.setValue(parsed.value);
  else props.clearValue();
}

// Blur commits text the column can parse; otherwise it cancels and the cell
// keeps its value.
export function commitParsedOrCancel(
  props: CellEditorProps,
  parsed: ParseResult,
  commit?: "down",
): void {
  if (parsed.ok) props.commit(parsed.value, commit);
  else props.cancel();
}
