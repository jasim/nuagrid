import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import type { CellEditorProps } from "../../core/types/schema";
import {
  Combobox,
  editorComboboxClassNames,
  editorComboboxRootProps,
} from "../primitives/combobox";
import parts from "../parts.module.css";
import { cancelOnBlur } from "./cancel-on-blur";
import {
  isLookupValue,
  lookupValueEquals,
  lookupValueKey,
  type LookupEntry,
  type LookupValue,
} from "../../lookup";
import {
  lookupEntryRenderer,
  presetRuntime,
  rowLookupCapabilities,
} from "../preset";
import { useLookupOptions } from "../../lookup/react";

const SEARCH_LIMIT = 50;

export function LookupValueEditor(props: CellEditorProps) {
  const columnPreset = presetRuntime(props.column)?.preset;
  const capabilities = columnPreset
    ? rowLookupCapabilities(columnPreset, props.row)
    : undefined;
  const searchLookup = capabilities?.searchLookup;
  const renderEntry = columnPreset
    ? lookupEntryRenderer(columnPreset)
    : undefined;
  const [searchText, setSearchText] = useState(() =>
    props.editStart.trigger === "type" ? props.editStart.typedSeed : "",
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const selectedValue: LookupValue | null = isLookupValue(props.value)
    ? props.value
    : null;
  const options = useLookupOptions({
    valueLookup: capabilities?.valueLookup,
    searchLookup,
    selectedValues: selectedValue == null ? [] : [selectedValue],
    searchText,
    limit: SEARCH_LIMIT,
  });
  const selectedEntry =
    selectedValue == null
      ? null
      : (options.find((entry) =>
          lookupValueEquals(entry.value, selectedValue),
        ) ?? null);

  if (!searchLookup) {
    return (
      <input
        ref={inputRef}
        value=""
        readOnly
        onBlur={props.cancel}
        onKeyDown={(e) => {
          if (e.key === "Escape") props.cancel();
        }}
        className={parts.readonlyEditorInput}
        data-grid-part="editor-input"
      />
    );
  }

  return (
    <div
      ref={rootRef}
      className={parts.comboboxEditor}
      onBlurCapture={() => cancelOnBlur(rootRef, props.cancel)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          props.cancel();
        }
      }}
    >
      <Combobox.Root
        {...editorComboboxRootProps}
        items={options}
        value={selectedEntry}
        onValueChange={(entry) => {
          if (entry !== null) props.commit(entry.value);
        }}
        inputValue={searchText}
        onInputValueChange={setSearchText}
        // The highlighted entry is the pending choice; Tab commits it. The
        // arrow keys can land on a disabled entry, which is never a choice.
        onItemHighlighted={(entry) => {
          if (entry && !entry.disabled) props.setValue(entry.value);
          else props.clearValue();
        }}
        isItemEqualToValue={(entry, selected) =>
          lookupValueEquals(entry.value, selected.value)
        }
        filter={null}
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
            // The current value is the first option; the placeholder names it
            // too, so the cell keeps showing it while the search is empty.
            placeholder={selectedEntry?.label ?? "Search…"}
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
                {(entry: LookupEntry) => (
                  <Combobox.Item
                    key={lookupValueKey(entry.value)}
                    value={entry}
                    disabled={entry.disabled}
                    className={editorComboboxClassNames.item}
                  >
                    {renderEntry
                      ? renderEntry({
                          entry,
                          surface: "option",
                          density: "compact",
                          selected:
                            selectedValue != null &&
                            lookupValueEquals(entry.value, selectedValue),
                          defaultContent: entry.label,
                        })
                      : entry.label}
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
