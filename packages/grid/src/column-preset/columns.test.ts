import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { describe, expect, it } from "vitest";
import { parseTimeZone } from "./temporal";
import { setDisplayTimeZone } from "./display-zone";
import type { LevelRow } from "../core/types/level-row";
import type { CellTextContext, ColumnSchema } from "../core/types/schema";
import { childPath, makeRowId, rootPath } from "../core/types/identity";
import { TextCell } from "./cells/TextCell";
import {
  CachedValueLookup,
  StaticSearchLookup,
  StaticValueLookup,
  type LookupValue,
} from "../lookup";
import {
  foreignKey,
  CellTooltip,
  columnPresetWidthForSizing,
  columnPreset,
  presetCellClassNames,
  identifier,
  kind,
  lookupValue,
  meta,
  number,
  parse,
  preset,
  select,
  timestamp,
  width,
} from "./index";
import { presetRuntime } from "./preset";
import { levelNameFromPath } from "../core/react/Grid";

describe("columnPreset columns", () => {
  it("identifier creates a compact readonly preset with a renderer", () => {
    const column = identifier({ id: "id", name: "ID" });
    const p = preset(column);

    expect(column.edit).toBeUndefined();
    expect(typeof column.renderCell).toBe("function");
    expect(p?.kind).toBe("identifier");
    expect(p?.layout.align).toBe("left");
    expect(p?.layout.width).toBe("compact");
    expect(presetRuntime(column)?.edit).toBeUndefined();
  });

  it("number stores numeric preset facts without leaking into meta", () => {
    const appMeta = { schemaName: "amount" };
    const column = number({
      id: "amount",
      name: "Amount",
      colorRule: "signed",
      zeroDisplay: "blank",
      strong: true,
      meta: appMeta,
    });
    const p = preset(column);

    expect(p?.kind).toBe("number");
    expect(p?.layout.align).toBe("right");
    expect(width(column)).toBe("numeric");
    expect(meta(column)).toBe(appMeta);
    expect(column.meta).toBe(appMeta);
    expect(p && "number" in p ? p.number : undefined).toEqual({
      colorRule: "signed",
      zeroDisplay: "blank",
      strong: true,
    });
  });

  it("numeric renderer uses a middle dot for dot zero display", () => {
    const column = columnPreset.currency({
      id: "amount",
      name: "Amount",
      zeroDisplay: "dot",
    });
    const rendered = column.renderCell({
      value: 0,
      column,
      path: rootPath("books"),
      row: {
        kind: "data",
        id: makeRowId(rootPath("books"), "1"),
        rowSelectable: true,
        columns: { amount: 0 },
        source: { rowKey: "1", levelName: "books", columns: { amount: 0 } },
      },
      activation: null,
    });

    expect(isValidElement(rendered)).toBe(true);
    expect(
      isValidElement<{ text?: string }>(rendered) ? rendered.props.text : null,
    ).toBe("·");
  });

  it("select normalizes string and object options", () => {
    const column = select({
      id: "unit",
      name: "Unit",
      options: ["g", "oz", { value: "serving", label: "serving" }],
    });
    const p = preset(column);

    expect(p?.kind).toBe("select");
    expect(p && "select" in p ? p.select.options : []).toEqual([
      { value: "g", label: "g" },
      { value: "oz", label: "oz" },
      { value: "serving", label: "serving" },
    ]);
  });

  it("select copy with headers emits raw values and normalized labels", async () => {
    const column = select({
      id: "status",
      name: "Status",
      options: [
        { value: "open", label: "Open" },
        { value: "closed", label: "Closed" },
      ],
    });
    if (!column.copy) throw new Error("expected select copy behavior");
    const rows = [
      levelRow({ status: "open" }),
      levelRow({ status: "unknown" }),
    ];

    const copy = await column.copy({
      path: rootPath("books"),
      column,
      rows,
    });
    const copyColumns = copy.columns ?? [];

    expect(copyColumns.map((copyColumn) => copyColumn.header)).toEqual([
      "status",
      "status_label",
    ]);
    expect(
      copyColumns.map((copyColumn) => copyColumn.valueAt(rows[0], 0)),
    ).toEqual(["open", "Open"]);
    expect(
      copyColumns.map((copyColumn) => copyColumn.valueAt(rows[1], 1)),
    ).toEqual(["unknown", "unknown"]);
  });

  // Owner question 14f: a copy without headers is pasted back cell for cell.
  it("select copy without headers emits one field, the label shown", async () => {
    const column = select({
      id: "status",
      name: "Status",
      options: [
        { value: "open", label: "Open" },
        { value: "closed", label: "Closed" },
      ],
    });
    if (!column.copy) throw new Error("expected select copy behavior");
    const rows = [
      levelRow({ status: "open" }),
      levelRow({ status: "unknown" }),
    ];

    const copy = await column.copy({
      path: rootPath("books"),
      column,
      rows,
    });

    expect(copy.valueAt(rows[0], 0)).toBe("Open");
    expect(copy.valueAt(rows[1], 1)).toBe("unknown");
  });

  // The value codec's format is the choice's text, so the cell, copy and
  // paste read a choice through one definition.
  it("select format writes the label, with the column's format as the fallback", () => {
    const column = select({
      id: "status",
      name: "Status",
      options: [{ value: "open", label: "Open" }],
      format: (value) => `#${String(value)}`,
    });
    const format = presetRuntime(column)?.valueCodec.format;

    expect(format?.("open")).toBe("Open");
    expect(format?.("unknown")).toBe("#unknown");
  });

  it("lookup format writes the loaded entry's label, else the fallback", () => {
    const column = foreignKey({
      id: "account_id",
      name: "Account",
      valueLookup: new StaticValueLookup([{ value: "acct_123", label: "Cash" }]),
    });
    const format = presetRuntime(column)?.valueCodec.format;

    expect(format?.("acct_123")).toBe("Cash");
    expect(format?.("acct_missing")).toBe("acct_missing");
  });

  it("select paste matches the label, then the value, else writes nothing", () => {
    const column = select({
      id: "status",
      name: "Status",
      options: [
        { value: "open", label: "Open" },
        { value: "closed", label: "open" },
        { value: 3, label: "Three" },
      ],
    });
    const parseText = column.edit?.parseText;
    if (!parseText) throw new Error("expected a select paste parser");
    const context = textContext(column, {});

    expect(parseText("Open", context)).toEqual({ ok: true, value: "open" });
    // A label wins over another option's value.
    expect(parseText("open", context)).toEqual({ ok: true, value: "closed" });
    expect(parseText(" closed ", context)).toEqual({ ok: true, value: "closed" });
    expect(parseText("3", context)).toEqual({ ok: true, value: 3 });
    expect(parseText("Pending", context)).toEqual({ ok: false });
    expect(parseText("", context)).toEqual({ ok: true, value: null });
    expect(presetRuntime(column)?.valueCodec.parse?.("Three", context)).toEqual({
      ok: true,
      value: 3,
    });
  });

  it("lookup paste matches an entry's label, then its value, else writes nothing", () => {
    const meals = [
      { value: "m1", label: "Breakfast" },
      { value: "m2", label: "Lunch" },
      { value: "m3", label: "Supper", disabled: true },
    ];
    const column = lookupValue({
      id: "meal",
      name: "Meal",
      valueLookup: new StaticValueLookup(meals),
      searchLookup: new StaticSearchLookup(meals),
    });
    const parseText = column.edit?.parseText;
    if (!parseText) throw new Error("expected a lookup paste parser");
    const context = textContext(column, {});

    expect(parseText("Lunch", context)).toEqual({ ok: true, value: "m2" });
    expect(parseText("m1", context)).toEqual({ ok: true, value: "m1" });
    expect(parseText("Brunch", context)).toEqual({ ok: false });
    expect(parseText("Supper", context)).toEqual({ ok: false });
    expect(parseText("", context)).toEqual({ ok: true, value: null });
  });

  // Copy writes every label, so each label must paste back as its own option.
  it("select construction throws when a label does not paste back as its option", () => {
    const build = (options: { value: unknown; label: string }[]) => () =>
      select({ id: "status", name: "Status", options });

    expect(
      build([
        { value: "a", label: "Same" },
        { value: "b", label: "Same" },
      ]),
    ).toThrow(/"Same" does not paste back/);
    expect(build([{ value: "a", label: "" }])).toThrow(/does not paste back/);
    expect(build([{ value: "a", label: " A" }])).toThrow(/does not paste back/);
    expect(build([{ value: "a", label: "A" }])).not.toThrow();
    // A column with its own parser owns its round trip.
    expect(() =>
      select({
        id: "status",
        name: "Status",
        options: [
          { value: "a", label: "Same" },
          { value: "b", label: "Same" },
        ],
        parse: () => ({ ok: false }),
      }),
    ).not.toThrow();
  });

  it("select paste matches value text only for string, number and boolean values", () => {
    const point = { x: 1 };
    const column = select({
      id: "status",
      name: "Status",
      options: [
        { value: point, label: "Point" },
        { value: true, label: "Yes" },
      ],
    });
    const parseText = column.edit?.parseText;
    if (!parseText) throw new Error("expected a select paste parser");
    const context = textContext(column, {});

    expect(parseText("[object Object]", context)).toEqual({ ok: false });
    expect(parseText("Point", context)).toEqual({ ok: true, value: point });
    expect(parseText("true", context)).toEqual({ ok: true, value: true });
  });

  it("lookup paste matches a value only when the text is the value as copy writes it", () => {
    const accounts = [{ value: 16, label: "Cash" }];
    const column = foreignKey({
      id: "account",
      name: "Account",
      valueLookup: new StaticValueLookup(accounts),
    });
    const parseText = column.edit?.parseText;
    if (!parseText) throw new Error("expected a lookup paste parser");
    const context = textContext(column, {});

    expect(parseText("16", context)).toEqual({ ok: true, value: 16 });
    for (const text of ["0x10", "1.6e1", "+16", "16.", "16.0"]) {
      expect(parseText(text, context)).toEqual({ ok: false });
    }
  });

  // Two accounts named "Cash" are ordinary data; a paste of "Cash" cannot
  // tell which one was meant, so it writes neither.
  it("lookup paste matches nothing when the label names two entries", () => {
    const accounts = [
      { value: 7, label: "Cash" },
      { value: 8, label: "Cash" },
      { value: 9, label: "Bank" },
    ];
    const column = foreignKey({
      id: "account",
      name: "Account",
      valueLookup: new StaticValueLookup(accounts),
      searchLookup: new StaticSearchLookup(accounts),
    });
    const parseText = column.edit?.parseText;
    if (!parseText) throw new Error("expected a lookup paste parser");
    const context = textContext(column, {});

    expect(parseText("Cash", context)).toEqual({ ok: false });
    expect(parseText("7", context)).toEqual({ ok: true, value: 7 });
    expect(parseText("Bank", context)).toEqual({ ok: true, value: 9 });
  });

  it("lookup paste uses the row's lookup and the loaded values", () => {
    const column = foreignKey({
      id: "account",
      name: "Account",
      valueLookup: new StaticValueLookup([
        { value: 7, label: "Cash" },
        { value: 8, label: "Bank" },
      ]),
      lookupForRow: (row) =>
        row.columns.kind === "expense"
          ? {
              valueLookup: new StaticValueLookup([{ value: 9, label: "Rent" }]),
              searchLookup: new StaticSearchLookup([{ value: 9, label: "Rent" }]),
            }
          : undefined,
    });
    const parseText = column.edit?.parseText;
    if (!parseText) throw new Error("expected a lookup paste parser");

    // No search lookup: labels are unknown, a numeric value still matches.
    expect(parseText("8", textContext(column, {}))).toEqual({ ok: true, value: 8 });
    expect(parseText("Cash", textContext(column, {}))).toEqual({ ok: false });
    expect(
      parseText("Rent", textContext(column, { kind: "expense" })),
    ).toEqual({ ok: true, value: 9 });
  });

  it("timestamp text reads on a wall clock while a copy keeps the stored instant", () => {
    // The two differ by the reader's offset, which is why the copy is left to
    // the grid's default: it carries the stored value under the column's own
    // name, and that value says which zone it is in through its trailing `Z`.
    setDisplayTimeZone(parseTimeZone("Asia/Kolkata"));
    const column = timestamp({ id: "created_at", name: "Created at" });

    expect(
      presetRuntime(column)?.valueCodec.format("2026-08-23T20:30:00Z"),
    ).toBe("2026-08-24 02:00");
    expect(column.copy).toBeUndefined();
  });

  it("refuses a timestamp column whose custom format its editor could not parse", () => {
    // The timestamp editor opens on the formatted text and commits what the
    // column's parser reads from it; the kind's parser reads only its own
    // format.
    const format = (value: unknown) => `at ${String(value)}`;
    expect(() => timestamp({ id: "at", name: "At", format })).toThrow(
      /needs a `parse`/,
    );
    expect(() =>
      timestamp({
        id: "at",
        name: "At",
        format,
        parse: () => ({ ok: false }),
      }),
    ).not.toThrow();
    expect(() =>
      timestamp({ id: "at", name: "At", format, edit: "none" }),
    ).not.toThrow();
  });

  it("preset copy options replace labeled-value defaults", async () => {
    const column = select({
      id: "status",
      name: "Status",
      options: [{ value: "open", label: "Open" }],
      copy: () => ({
        valueAt: (row) => row.columns.status,
        columns: [
          {
            header: "workflow_status",
            valueAt: (row) => row.columns.status,
          },
        ],
      }),
    });
    if (!column.copy) throw new Error("expected custom copy behavior");
    const row = levelRow({ status: "open" });

    const copy = await column.copy({
      path: rootPath("books"),
      column,
      rows: [row],
    });

    expect(copy.valueAt(row, 0)).toBe("open");
    expect(copy.columns?.map((copyColumn) => copyColumn.header)).toEqual([
      "workflow_status",
    ]);
  });

  it("multi-line display opts the preset renderer into four-line clamping", () => {
    const column = columnPreset.text({
      id: "quote",
      name: "Quote",
      display: "multiLine",
    });
    const p = preset(column);

    expect(p?.kind).toBe("text");
    if (!p || !("text" in p)) throw new Error("expected text preset");
    expect(p.text.display).toBe("multiLine");

    const rendered = TextCell({
      value: "line 1\nline 2\nline 3\nline 4\nline 5",
      runtime: presetRuntime(column)!,
      column,
      path: rootPath("books"),
      row: levelRow({ quote: "line 1" }),
      activation: null,
    });

    const className = findElementByClassName(rendered, "textCell")?.props
      .className;
    expect(className).toEqual(expect.stringContaining("textCell"));
    expect(className).toEqual(expect.stringContaining("multiLineTextCell"));
  });

  it("plain text cells keep single-line truncation", () => {
    const column = columnPreset.text({ id: "title", name: "Title" });

    const rendered = TextCell({
      value: "A short title",
      runtime: presetRuntime(column)!,
      column,
      path: rootPath("books"),
      row: levelRow({ title: "A short title" }),
      activation: null,
    });

    const className = findElementByClassName(rendered, "textCell")?.props
      .className;
    expect(className).toEqual(expect.stringContaining("textCell"));
    expect(className).not.toEqual(expect.stringContaining("multiLineTextCell"));
  });

  it("identifier cells render the identifier body", () => {
    const column = identifier({ id: "id", name: "ID" });

    const rendered = TextCell({
      value: "books#1",
      runtime: presetRuntime(column)!,
      column,
      path: rootPath("books"),
      row: levelRow({ id: "books#1" }),
      activation: null,
    });

    expect(
      findElementByClassName(rendered, "identifierTextCell"),
    ).not.toBeNull();
  });

  it("preset text cells carry no tooltip of their own", () => {
    for (const column of [
      columnPreset.text({ id: "title", name: "Title" }),
      identifier({ id: "id", name: "ID" }),
    ]) {
      const rendered = TextCell({
        value: "books#1",
        runtime: presetRuntime(column)!,
        column,
        path: rootPath("books"),
        row: levelRow({ [column.id]: "books#1" }),
        activation: null,
      });

      expect(
        findElementByGridPart(rendered, "cell-tooltip-trigger"),
      ).toBeNull();
      expect(
        findElementByGridPart(rendered, "cell-tooltip-content"),
      ).toBeNull();
    }
  });

  it("CellTooltip wraps a cell body and stands aside when there is nothing to show", () => {
    const withContent = CellTooltip({
      content: "The full value, spelled out",
      className: presetCellClassNames.text,
      children: "The full va\u2026",
    });

    expect(
      findElementByGridPart(withContent, "cell-tooltip-trigger"),
    ).not.toBeNull();
    expect(
      findElementByGridPart(withContent, "cell-tooltip-content"),
    ).not.toBeNull();

    const withoutContent = CellTooltip({ content: "", children: "Body" });

    expect(
      findElementByGridPart(withoutContent, "cell-tooltip-trigger"),
    ).toBeNull();
  });

  it("renderCell overrides receive the preset's own cell as defaultContent", () => {
    let seenDefault: ReactNode;
    const column = columnPreset.text({
      id: "title",
      name: "Title",
      renderCell: ({ defaultContent }) => {
        seenDefault = defaultContent;
        return CellTooltip({
          content: "The full title",
          children: defaultContent,
        });
      },
    });

    const rendered = column.renderCell({
      value: "A short title",
      column,
      path: rootPath("books"),
      row: levelRow({ title: "A short title" }),
      activation: null,
    });

    expect(
      findElementByGridPart(rendered, "cell-tooltip-trigger"),
    ).not.toBeNull();
    expect(isValidElement(seenDefault) ? seenDefault.type : null).toBe(
      TextCell,
    );
    expect(
      isValidElement<{ value?: unknown }>(seenDefault)
        ? seenDefault.props.value
        : null,
    ).toBe("A short title");
  });

  it("converts character sizing hints to preset width tracks", () => {
    expect(columnPresetWidthForSizing({ width: 12 })).toEqual({
      track: "calc(12ch + 1rem)",
    });
    expect(columnPresetWidthForSizing({ minWidth: 8, maxWidth: 20 })).toEqual({
      track: "minmax(calc(8ch + 1rem), calc(20ch + 1rem))",
    });
    expect(columnPresetWidthForSizing({})).toBeUndefined();
  });

  it("lookupValue and foreignKey store lookup capabilities", () => {
    const valueLookup = new StaticValueLookup([
      { value: "1", label: "Breakfast" },
    ]);
    const searchLookup = new StaticSearchLookup([
      { value: "2", label: "Lunch" },
    ]);
    const generic = lookupValue({
      id: "mealId",
      name: "Meal",
      valueLookup,
      searchLookup,
    });
    const fk = foreignKey({
      id: "mealId",
      name: "Meal",
      valueLookup,
      searchLookup,
    });

    const genericPreset = preset(generic);
    const fkPreset = preset(fk);

    expect(genericPreset?.kind).toBe("lookupValue");
    if (!genericPreset || !("lookup" in genericPreset)) {
      throw new Error("expected lookup value preset");
    }
    expect(genericPreset.lookup.valueLookup).toBe(valueLookup);
    expect(genericPreset.lookup.searchLookup).toBe(searchLookup);

    expect(fkPreset?.kind).toBe("foreignKey");
    if (!fkPreset || !("lookup" in fkPreset)) {
      throw new Error("expected FK preset");
    }
    expect(fkPreset.lookup.valueLookup).toBe(valueLookup);
    expect(fkPreset.lookup.searchLookup).toBe(searchLookup);
  });

  it("lookup-backed copy loads labels and falls back to formatted values", async () => {
    let loadedValues: readonly LookupValue[] = [];
    const valueLookup = new CachedValueLookup({
      loadEntriesForValues: async (values) => {
        loadedValues = values;
        return [{ value: "acct_123", label: "Cash" }];
      },
    });
    const column = foreignKey({
      id: "account_id",
      name: "Account",
      valueLookup,
    });
    if (!column.copy) throw new Error("expected lookup copy behavior");
    const rows = [
      levelRow({ account_id: "acct_123" }),
      levelRow({ account_id: "acct_missing" }),
    ];

    const copy = await column.copy({
      path: rootPath("books"),
      column,
      rows,
    });
    const copyColumns = copy.columns ?? [];

    expect(new Set(loadedValues)).toEqual(
      new Set(["acct_123", "acct_missing"]),
    );
    expect(copy.valueAt(rows[0], 0)).toBe("Cash");
    expect(copy.valueAt(rows[1], 1)).toBe("acct_missing");
    expect(copyColumns.map((copyColumn) => copyColumn.header)).toEqual([
      "account_id",
      "account_id_label",
    ]);
    expect(
      copyColumns.map((copyColumn) => copyColumn.valueAt(rows[0], 0)),
    ).toEqual(["acct_123", "Cash"]);
    expect(
      copyColumns.map((copyColumn) => copyColumn.valueAt(rows[1], 1)),
    ).toEqual(["acct_missing", "acct_missing"]);
    expect(
      lookupValue({
        id: "meal_id",
        name: "Meal",
        valueLookup: new StaticValueLookup([
          { value: "1", label: "Breakfast" },
        ]),
      }).copy,
    ).toBeDefined();
  });

  it("public preset exposes only inspectable preset facts", () => {
    const parser = (value: string, _context: CellTextContext) => ({
      ok: true as const,
      value: Number(value),
    });
    const column = columnPreset.column({
      kind: "customThing",
      id: "custom",
      name: "Custom",
      width: { track: "12rem" },
      parse: parser,
    });

    expect(kind(column)).toBe("customThing");
    expect(width(column)).toEqual({ track: "12rem" });
    expect(parse(column)).toBe(parser);
    const p = preset(column);
    expect(p && "meta" in p).toBe(false);
    expect(p && "valueCodec" in p).toBe(false);
    expect(p && "cellView" in p).toBe(false);
    expect(p && "edit" in p).toBe(false);
    expect(p && "headerBehavior" in p).toBe(false);
    expect(presetRuntime(column)?.valueCodec.parse).toBe(parser);
  });
});

type TestElementProps = {
  children?: ReactNode;
  className?: unknown;
  "data-grid-part"?: unknown;
};

function findElementByClassName(
  rendered: ReactNode,
  expectedClassName: string,
): ReactElement<TestElementProps> | null {
  return findElement(rendered, (props) => {
    return (
      typeof props.className === "string" &&
      props.className.includes(expectedClassName)
    );
  });
}

function findElementByGridPart(
  rendered: ReactNode,
  gridPart: string,
): ReactElement<TestElementProps> | null {
  return findElement(rendered, (props) => props["data-grid-part"] === gridPart);
}

function findElement(
  rendered: ReactNode,
  predicate: (props: TestElementProps) => boolean,
): ReactElement<TestElementProps> | null {
  if (!isValidElement<TestElementProps>(rendered)) return null;
  if (predicate(rendered.props)) return rendered;

  for (const child of Children.toArray(rendered.props.children)) {
    const match = findElement(child, predicate);
    if (match) return match;
  }
  return null;
}

function textContext(
  column: ColumnSchema,
  columns: Record<string, unknown>,
): CellTextContext {
  return { row: levelRow(columns), column, path: rootPath("books") };
}

function levelRow(columns: Record<string, unknown>): LevelRow {
  return {
    kind: "data",
    id: makeRowId(rootPath("books"), "1"),
    rowSelectable: true,
    columns,
    source: { rowKey: "1", levelName: "books", columns },
  };
}

describe("base grid chrome context helpers", () => {
  it("derives the schema level key from the path", () => {
    const root = rootPath("foodLogs");
    const child = childPath(root, "log.1", "entries");

    expect(levelNameFromPath(root)).toBe("foodLogs");
    expect(levelNameFromPath(child)).toBe("entries");
  });
});
