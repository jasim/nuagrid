import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  CellEditorProps,
  CellEditorStart,
  ParseResult,
} from "../../core/types/schema";
import { presetRuntime } from "../preset";
import styles from "../column-preset.module.css";
import { focusEditorInput } from "./editor-focus";
import {
  commitParsedOrCancel,
  parseForCommit,
  reportParsed,
} from "./parse-for-commit";

export function TextEditor(props: CellEditorProps) {
  return <TextInputEditor editor={props} valueText={rawText} />;
}

const rawText = (value: unknown) => (value == null ? "" : String(value));

export function initialTextEditorValue(
  value: unknown,
  editStart: CellEditorStart,
  valueText: (value: unknown) => string = rawText,
): string {
  if (editStart.trigger === "type") return editStart.typedSeed;
  return valueText(value);
}

/**
 * A text input that opens on the cell's value written by `valueText`, or on
 * the typed seed, and commits what the column's parser reads from its text.
 *
 * The text that writes the cell's value, as it was when the editor opened,
 * names that value: an untouched edit commits the value it started from, even
 * where `valueText` is lossy or the parser would read the text as another
 * value.
 */
export function TextInputEditor({
  editor: props,
  valueText,
}: {
  editor: CellEditorProps;
  valueText: (value: unknown) => string;
}) {
  const [opened] = useState(() => ({
    text: initialTextEditorValue(props.value, props.editStart, valueText),
    value: props.value,
    valueText: valueText(props.value),
  }));
  const read = (raw: string): ParseResult =>
    raw === opened.valueText
      ? { ok: true, value: opened.value }
      : parseForCommit(props, raw);
  const [value, setValue] = useState(opened.text);
  // The grid commits the reported value if it closes the edit itself.
  // Report the starting text once, then every change as it is typed.
  useLayoutEffect(() => {
    reportParsed(props, read(value));
  }, []);
  // Set when Enter was refused because the column cannot parse the text
  // (a number column holding "abc"); cleared by the next change.
  const [refused, setRefused] = useState(false);
  const change = (raw: string) => {
    setValue(raw);
    setRefused(false);
    reportParsed(props, read(raw));
  };
  // Enter commits a value the column can parse. Otherwise the editor stays
  // open, marked invalid, so the text can be fixed or Escape pressed; nothing
  // is written. Blur, Tab and the grid's own closes cancel such an edit.
  const commitFromKey = (commit?: "down") => {
    const parsed = read(value);
    if (!parsed.ok) {
      setRefused(true);
      return;
    }
    props.commit(parsed.value, commit);
  };
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const columnPreset = presetRuntime(props.column)?.preset;
  const multiLine =
    columnPreset != null &&
    "text" in columnPreset &&
    columnPreset.text.display === "multiLine";

  useEffect(() => {
    const node = multiLine ? textareaRef.current : inputRef.current;
    if (!node) return;
    focusEditorInput(node, props.editStart);
  }, [multiLine, props.editStart]);

  if (multiLine) {
    return (
      <textarea
        ref={textareaRef}
        className={styles.textEditorMultiline}
        data-grid-part="editor-input"
        value={value}
        aria-invalid={refused || undefined}
        onChange={(e) => change(e.target.value)}
        onBlur={() => commitParsedOrCancel(props, read(value))}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            props.cancel();
            return;
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            commitFromKey();
          }
        }}
      />
    );
  }

  return (
    <input
      ref={inputRef}
      data-grid-part="editor-input"
      value={value}
      aria-invalid={refused || undefined}
      onChange={(e) => change(e.target.value)}
      onBlur={() => commitParsedOrCancel(props, read(value))}
      onKeyDown={(e) => {
        if (e.key === "Escape") props.cancel();
        if (e.key === "Enter") commitFromKey("down");
      }}
    />
  );
}
