import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CellEditorProps } from "../../core/types/schema";
import { focusEditorInput } from "./editor-focus";
import {
  commitParsedOrCancel,
  parseForCommit,
  reportParsed,
} from "./parse-for-commit";
import { cn } from "../../core/react/internal/class-names";
import parts from "../parts.module.css";

export function DateEditor(props: CellEditorProps) {
  const [value, setValue] = useState(() => initialDateEditorValue(props.value));
  // The grid commits the reported value if it closes the edit itself.
  // Report the starting text once, then every change as it is typed.
  useLayoutEffect(() => {
    reportParsed(props, parseForCommit(props, value));
  }, []);
  const change = (raw: string) => {
    setValue(raw);
    reportParsed(props, parseForCommit(props, raw));
  };
  const ref = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    focusEditorInput(ref.current, props.editStart);
  }, [props.editStart]);

  return (
    <input
      ref={ref}
      type="date"
      className={cn(parts.mono, parts.dateEditor)}
      data-grid-part="editor-input"
      value={value}
      onChange={(e) => change(e.target.value)}
      onBlur={() => commitParsedOrCancel(props, parseForCommit(props, value))}
      onKeyDown={(e) => {
        if (e.key === "Escape") props.cancel();
        if (e.key === "Enter")
          commitParsedOrCancel(props, parseForCommit(props, value), "down");
      }}
    />
  );
}

// The editor starts from the cell's value however it opens. A typed
// character does not seed it, as it does the text editor: a date input
// cannot show one, so the editor would hold text it does not show. A stored
// value that is not a date also cannot be shown; the column's parser refuses
// it, so committing the editor unchanged cancels and the cell keeps it.
export function initialDateEditorValue(value: unknown): string {
  return value == null ? "" : String(value);
}
