import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { columnPreset } from "../columns";
import type {
  CellEditorProps,
  CellEditorStart,
  ColumnSchema,
} from "../../core/types/schema";
import { rootPath, makeRowId } from "../../core/types/identity";
import type { LevelRow } from "../../core/types/level-row";
import { initialDateEditorValue } from "./DateEditor";
import { initialNumericEditorValue } from "./NumericEditor";
import { initialTextEditorValue } from "./TextEditor";

const path = rootPath("rows");

function column(id: string): ColumnSchema {
  return {
    id,
    name: id,
    renderCell: ({ value }) => String(value ?? ""),
  };
}

function props(editStart: CellEditorStart, value: unknown): CellEditorProps {
  const c = column("a");
  const row: LevelRow = {
    kind: "data",
    id: makeRowId(path, "r0"),
    rowSelectable: true,
    columns: { a: value },
    source: { rowKey: "r0", levelName: "rows", columns: { a: value } },
  };
  return {
    editStart,
    value,
    row,
    column: c,
    path,
    anchor: {} as HTMLElement,
    commit: () => {},
    cancel: () => {},
    setValue: () => {},
    clearValue: () => {},
  };
}

function textInitialValue(editStart: CellEditorStart, value: unknown): string {
  const p = props(editStart, value);
  return initialTextEditorValue(p.value, p.editStart);
}

function numericInitialValue(
  editStart: CellEditorStart,
  value: unknown,
): string {
  const p = props(editStart, value);
  return initialNumericEditorValue(p.value, p.editStart);
}

function dateInitialValue(value: unknown): string {
  return initialDateEditorValue(props({ trigger: "enter" }, value).value);
}

describe("preset editor start values", () => {
  it("initializes text edits from the raw value on double-click", () => {
    expect(textInitialValue({ trigger: "doubleClick" }, "existing")).toBe(
      "existing",
    );
  });

  it("initializes text edits from the typed seed for type starts", () => {
    expect(
      textInitialValue({ trigger: "type", typedSeed: "z" }, "existing"),
    ).toBe("z");
  });

  it("initializes nullish text values as blank for non-type starts", () => {
    expect(textInitialValue({ trigger: "doubleClick" }, null)).toBe("");
    expect(textInitialValue({ trigger: "doubleClick" }, undefined)).toBe("");
  });

  it("initializes numeric edits from raw model values", () => {
    expect(numericInitialValue({ trigger: "doubleClick" }, 1234.5)).toBe(
      "1234.5",
    );
    expect(
      numericInitialValue({ trigger: "type", typedSeed: "7" }, 1234.5),
    ).toBe("7");
  });

  it("does not decorate currency or percentage raw values for editing", () => {
    // The markup of each column's own editor, as it opens.
    const opened = (
      column: ColumnSchema,
      trigger: "enter" | "doubleClick",
      value: number,
    ) =>
      renderToStaticMarkup(
        createElement(column.edit!.editor, {
          ...props({ trigger }, value),
          column,
        }),
      );
    expect(
      opened(columnPreset.currency({ id: "a", name: "a" }), "enter", 12.5),
    ).toContain('value="12.5"');
    expect(
      opened(columnPreset.percentage({ id: "a", name: "a" }), "doubleClick", 0.15),
    ).toContain('value="0.15"');
  });

  // A typed character never seeds a date edit: the date input cannot show
  // it (bug row 22). Typing opens the editor with the cell's value.
  it("initializes date edits from the raw value however they start", () => {
    expect(dateInitialValue("2026-05-15")).toBe("2026-05-15");
    expect(dateInitialValue(null)).toBe("");
  });
});
