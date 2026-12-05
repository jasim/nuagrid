import type { CellEditorProps } from "../../core/types/schema";
import { presetRuntime } from "../preset";
import { TextInputEditor } from "./TextEditor";

/**
 * A timestamp edits as the text its cell shows, the column's format, so the
 * user edits the moment they see rather than the stored instant.
 */
export function TimestampEditor(props: CellEditorProps) {
  return (
    <TextInputEditor
      editor={props}
      valueText={(value) =>
        presetRuntime(props.column)?.valueCodec.format(value) ?? ""
      }
    />
  );
}
