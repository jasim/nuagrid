import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Combobox, editorComboboxClassNames } from "../primitives/combobox";
import parts from "../parts.module.css";
import type { CellEditorProps } from "../../core/types/schema";
import { presetRuntime } from "../preset";

export function SelectEditor(props: CellEditorProps) {
  const columnPreset = presetRuntime(props.column)?.preset;
  const options =
    columnPreset && "select" in columnPreset ? columnPreset.select.options : [];
  const selectedOption =
    options.find((option) => Object.is(option.value, props.value)) ?? null;
  const [inputValue, setInputValue] = useState(() =>
    props.editStart.trigger === "type" ? props.editStart.typedSeed : "",
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div
      ref={rootRef}
      className={parts.comboboxEditor}
      onBlurCapture={() => {
        window.setTimeout(() => {
          if (!rootRef.current?.contains(document.activeElement)) {
            props.cancel();
          }
        }, 0);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          props.cancel();
        }
      }}
    >
      <Combobox.Root
        items={options}
        value={selectedOption}
        onValueChange={(option) => {
          if (option !== null) props.commit(option.value);
        }}
        inputValue={inputValue}
        onInputValueChange={setInputValue}
        itemToStringLabel={(option) => option.label}
        isItemEqualToValue={(option, selected) =>
          Object.is(option.value, selected.value)
        }
        autoHighlight
        open
        onOpenChange={(open, details) => {
          // The positioned popup handles Escape itself to close the list,
          // so the wrapper's keydown handler never sees it. Closing the list
          // ends the edit.
          if (!open && details.reason === "escape-key") props.cancel();
        }}
      >
        <Combobox.InputGroup className={editorComboboxClassNames.inputGroup}>
          <Combobox.Input
            ref={inputRef}
            placeholder="Search…"
            className={editorComboboxClassNames.input}
            data-grid-part="editor-input"
          />
        </Combobox.InputGroup>
        <Combobox.Portal>
          <Combobox.Positioner
            align="start"
            sideOffset={4}
            className={editorComboboxClassNames.positioner}
          >
            <Combobox.Popup className={editorComboboxClassNames.popup}>
              <Combobox.Empty className={editorComboboxClassNames.empty}>
                No results.
              </Combobox.Empty>
              <Combobox.List className={editorComboboxClassNames.list}>
                {(option, index) => (
                  <Combobox.Item
                    key={index}
                    value={option}
                    className={editorComboboxClassNames.item}
                  >
                    {option.label}
                    <Combobox.ItemIndicator
                      className={editorComboboxClassNames.itemIndicator}
                    >
                      <Check aria-hidden />
                    </Combobox.ItemIndicator>
                  </Combobox.Item>
                )}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
    </div>
  );
}
