---
title: "ColumnPreset"
description:
  "Look up ColumnPreset constructors, options, formatting, editing, copy, and
  sizing APIs."
---

## Identity

`@nuagrid/grid/column-preset`.

```ts
import {
  boolean,
  column,
  currency,
  date,
  foreignKey,
  GridCopyContextMenu,
  identifier,
  lookupValue,
  number,
  percentage,
  rowSelectionColumn,
  select,
  text,
  timestamp,
} from "@nuagrid/grid/column-preset";
```

## ColumnPreset API

ColumnPreset helpers return ordinary `ColumnSchema` values. They are the
recommended starting point for most GridCore columns.

### Constructors

```ts
function identifier<TMeta = unknown>(
  options: ColumnPresetOptions<TMeta>,
): ColumnSchema;
function text<TMeta = unknown>(options: TextColumnOptions<TMeta>): ColumnSchema;
function number<TMeta = unknown>(
  options: NumberColumnOptions<TMeta>,
): ColumnSchema;
function currency<TMeta = unknown>(
  options: NumberColumnOptions<TMeta>,
): ColumnSchema;
function percentage<TMeta = unknown>(
  options: NumberColumnOptions<TMeta>,
): ColumnSchema;
function date<TMeta = unknown>(
  options: DateColumnOptions<TMeta>,
): ColumnSchema;
function timestamp<TMeta = unknown>(
  options: DateColumnOptions<TMeta>,
): ColumnSchema;
function boolean<TMeta = unknown>(
  options: ColumnPresetOptions<TMeta>,
): ColumnSchema;
function select<TMeta = unknown>(
  options: SelectColumnOptions<TMeta>,
): ColumnSchema;
function lookupValue<TMeta = unknown>(
  options: LookupColumnOptions<TMeta>,
): ColumnSchema;
function foreignKey<TMeta = unknown>(
  options: LookupColumnOptions<TMeta>,
): ColumnSchema;
function column<TMeta = unknown>(
  options: ColumnPresetOptions<TMeta>,
): ColumnSchema;
```

### Common Options

```ts
type ColumnPresetOptions<TMeta = unknown> = {
  kind?: ColumnPresetKind;
  id: ColId;
  name: string;
  align?: "left" | "right" | "center";
  width?: ColumnWidth;
  edit?:
    | "default"
    | "none"
    | {
        editor?: "default" | CellEditor;
        startsOn?: readonly CellEditGesture[];
      };
  // Refuses the plain Delete and Backspace clear for a column that must not be
  // empty. Without it, those keys clear an editable cell.
  disableBackspaceCellClear?: true;
  activation?: CellActivation;
  sortable?: boolean;
  format?: (value: unknown) => string;
  parse?: (value: string, context: CellTextContext) => ParseResult;
  compare?: (a: unknown, b: unknown) => number;
  // PresetCellRenderProps adds defaultContent: the preset's own cell, to
  // wrap (for example in CellTooltip) or replace.
  renderCell?: (props: PresetCellRenderProps) => ReactNode;
  copy?: GridColumnCopyBehavior;
  meta?: TMeta;
  // Row grouping; see "Grouping" below.
  groupable?: boolean;
  group?: {
    key?: (value: unknown) => unknown;
    label?: (key: unknown) => string;
    compare?: (a: unknown, b: unknown) => number;
  };
  aggregate?:
    | "sum"
    | "avg"
    | "min"
    | "max"
    | "count"
    | ((values: readonly unknown[]) => unknown);
};
```

`edit` defaults to `"default"`. A column whose kind has a default editor is
therefore editable unless it sets `edit: "none"`. The examples on this page
write `edit: "default"` to make editability visible, but leaving it out has the
same effect. `identifier` is the exception: its kind has no default editor, so
an `identifier` column is read-only unless `edit` names an editor. Set
`edit: "none"` on every column whose value the user must not change, such as an
amount computed from other columns:

```ts
currency({ id: "amount", name: "Amount" }); // editable
currency({ id: "amount", name: "Amount", edit: "none" }); // read-only
```

A `CellEditor` is a React component that receives `CellEditorProps`. One that
handles Tab itself sets `handlesTab`; see
[Tab in an open editor](/guides/editing-and-saving/#tab-in-an-open-editor).

`align` sets the column's alignment on the grid `ColumnSchema`, so the header
and any cell a custom `renderCell` wraps keep it. A preset sets it from its
kind: numbers right, booleans center.

### Grouping

On a level whose source can group (see
[Row grouping](/guides/sorting-and-search/#row-grouping)), these options say
how a column groups and how a group row summarizes it. They set the
`ColumnSchema` fields of the same names.

| Kind | `groupable` default | Group key |
| --- | --- | --- |
| `text`, `select`, `boolean`, `lookupValue`, `foreignKey` | `true` | the value |
| `date`, `timestamp` | `true` | the day, or the unit `groupBy` names |
| `number`, `currency`, `percentage`, `identifier` | `false` | the value, once `groupable: true` |

- `groupable: false` keeps the column out of grouping: the header menu does
  not offer "Group by", and `query.group.set` rejects it.
- `group.key` maps a cell value to its group key; rows whose keys are equal
  share a group, and `null`, `undefined` and `""` all fall in the `(Blank)`
  group. A key must be a string, number, boolean or bigint; any other key
  throws.
- `group.label` is the text a group row shows for a key after the column's
  name, as in `Status: Open`. The preset's default is the key as the column's
  cells write a value: a select or lookup's label, a formatted number, a date.
- `group.compare` orders the groups by their keys. Without it the column's
  `compare` orders them, unless the column has a `group.key` of your own:
  its keys need not be values of the column, so they keep the order their
  first rows came in.
- With a `group.key` of your own, the preset adds neither a label nor an
  order: pass `group.label` and `group.compare` beside it.
- `aggregate` is never on by default, because a sum is wrong for a column such
  as a unit price. `"sum"` and `"avg"` read the finite numbers among the
  values, `"min"` and `"max"` order by the column's `compare`, `"count"`
  counts the non-empty values, and a function receives the group's values in
  display order. The values are those of the group's data rows, and blank
  values are left out of every built-in aggregate. The group row shows the
  result with the column's own cell.

`date` and `timestamp` take `groupBy`, the calendar unit their rows group by:

```ts
type TemporalGroupBy = "day" | "month" | "quarter" | "year";
type DateColumnOptions<TMeta = unknown> = ColumnPresetOptions<TMeta> & {
  groupBy?: TemporalGroupBy; // default "day"
};

date({ id: "due", name: "Due", groupBy: "month" }); // keys like "2024-03"
```

A timestamp's day is read on the display time zone's wall clock. Keys read
`2024-03-05`, `2024-03`, `2024-Q1` and `2024`, which sort in calendar order.
A `group.key` of your own replaces `groupBy`.

### Lookup Columns

```ts
type LookupColumnOptions<TMeta = unknown> = ColumnPresetOptions<TMeta> & {
  valueLookup: ValueLookup;
  searchLookup?: SearchLookup;
  renderEntry?: LookupEntryRenderer;
  lookupForRow?: (row: LevelRow) => LookupCapabilities | undefined;
};

type LookupEntryRenderer = (props: LookupEntryRenderProps) => ReactNode;

type LookupEntryRenderProps = {
  entry: LookupEntry;
  surface: "cell" | "option";
  density: "compact" | "regular";
  selected?: boolean;
  defaultContent: ReactNode;
};
```

`foreignKey` and `lookupValue` take `renderEntry`, which draws each entry in the
column's cells (`surface: "cell"`) and in its editor's options
(`surface: "option"`, where `selected` marks the current value). Cells and the
cell editor are compact. `defaultContent` is what the column draws without it,
the entry's label; return it to keep that drawing, or wrap it. The cell editor's
placeholder names the current value. The editor chooses entries as the
[select editor](#select-columns) does, except that typing does not highlight the
first match, and a disabled entry is never chosen.
`lookupEntryRenderer(preset)` returns the `renderEntry` a lookup column was
built with, or `undefined`.

`lookupForRow` gives the choices the cell editor offers for one row, when they
differ by row. For example, the parent column of a tree table leaves out the row
itself and the rows below it, which would make a loop. The editor uses the
capabilities it returns, and falls back to the column's lookup when it returns
`undefined`; cells keep reading labels from `valueLookup`.
`rowLookupCapabilities(preset, row)` returns the capabilities the editor uses
for `row`.

The caches behind `valueLookup` and `searchLookup` can be read again after the
underlying rows change. `CachedValueLookup.reloadEntries()` loads every cached
entry again, and every entry whose first load is in flight.
`CachedSearchLookup.markSearchesStale()` makes the next load of each cached
search read it again. Both keep the old results readable until the new ones
arrive, and an answer to a request sent before the reload never replaces a newer
one.

For a short list of choices held in the browser, `StaticSearchLookup` from
`@nuagrid/grid/lookup` serves searches from a fixed array of entries. Its
second argument, `{ matches }`, is the rule that decides which entries a search
returns:

```ts
import {
  StaticSearchLookup,
  type LookupEntryMatcher,
} from "@nuagrid/grid/lookup";

const startsWith: LookupEntryMatcher = (entry, searchText) =>
  entry.label.toLowerCase().startsWith(searchText.toLowerCase());

const countries = new StaticSearchLookup(countryEntries, {
  matches: startsWith,
});
```

A matcher receives the entry, the typed text with surrounding whitespace
removed (never empty), and the `meta` fields the picker displays beside the
label. The default, `lookupEntryContainsText`, matches when the text, ignoring
case, appears inside the label or inside one of those `meta` fields. Pass the
rule the server's search follows, so that a list searched in the browser finds
the same entries.

### Loading Lookup Labels

A `foreignKey` or `lookupValue` cell shows its stored value, such as `cus_101`,
until the column's `valueLookup` holds the entry for that value. The grid does
not request entries by itself. Start the loading with
`startLoadingValueLookupEntriesForGridRows()` from `@nuagrid/grid/lookup`:

```ts
function startLoadingValueLookupEntriesForGridRows(args: {
  runtime: GridRuntime;
  lookupColumnsForGridPath: (
    path: GridPath,
  ) => readonly GridValueLookupColumn[];
}): () => void;

type GridValueLookupColumn = {
  colId: ColId;
  valueLookup: ValueLookup;
};
```

For every level registered with the runtime, including child levels that open
later, the helper waits for the level's rows to load. It then calls
`valueLookup.loadMissingEntries()` with the values of each column that
`lookupColumnsForGridPath` returns for that level's path. It runs again whenever
the level's rows change. A failed load leaves the cells showing the stored
values. The returned function stops the loading; call it when the runtime is
disposed:

```tsx
useEffect(() => {
  if (!runtime) return;
  return startLoadingValueLookupEntriesForGridRows({
    runtime,
    lookupColumnsForGridPath: () => [
      { colId: "customer_id", valueLookup: customerLabels },
    ],
  });
}, [runtime]);
```

A grid with lookup columns on several levels returns different columns for each
path. `runtime.level(path).schema.name` gives the level name to choose by.

### Widths

```ts
type ColumnWidth =
  | "compact"
  | "content"
  | "fill"
  | "numeric"
  | "date"
  | "timestamp"
  | "enum"
  | "foreignKey"
  | { min?: number; ideal?: number; max?: number }
  | { track: string };

type NamedColumnWidth = Extract<ColumnWidth, string>;
type ColumnWidthMinimums = Partial<Record<NamedColumnWidth, number>>;
```

Each constructor gives its column a named width unless `width` is set. A column
with no width fills the remaining space, `minmax(0, 1fr)`. Each named width
resolves to a CSS grid track:

| Width        | Track                       | Default for                        |
| ------------ | --------------------------- | ---------------------------------- |
| `compact`    | `minmax(48px, max-content)` | `identifier`, `boolean`            |
| `content`    | `max-content`               | `column` with a custom `kind`      |
| `fill`       | `minmax(0, 1fr)`            | `text`, `column` without a `kind`  |
| `numeric`    | `minmax(80px, 112px)`       | `number`, `currency`, `percentage` |
| `date`       | `minmax(112px, 128px)`      | `date`                             |
| `timestamp`  | `minmax(144px, 160px)`      | `timestamp`                        |
| `enum`       | `minmax(96px, max-content)` | `select`                           |
| `foreignKey` | `minmax(144px, 220px)`      | `foreignKey`, `lookupValue`        |

The pixel tracks fit a 12px monospace digit. An application that sets its data
in a larger face raises the floors it needs through `columnSizing.minWidths` on
the preset chrome. A floor above a named width's ceiling lifts the ceiling with
it: `{ numeric: 128 }` turns the numeric track into `minmax(128px, 128px)`, and
`{ content: 120 }` gives `content` a floor, `minmax(120px, max-content)`. An
object width or a `track` width is used as given.

### Text Columns

```ts
type TextColumnDisplay = "singleLine" | "multiLine";

type TextColumnOptions<TMeta = unknown> = ColumnPresetOptions<TMeta> & {
  display?: TextColumnDisplay; // default "singleLine"
};
```

`display` sets how a `text` column shows its value:

- `"singleLine"`, the default, shows one line, cut off with an ellipsis, and
  edits in a one-line input.
- `"multiLine"` keeps the line breaks, clamps the text to a few lines, and
  edits in a multi-line text area.

```ts
const notes = text({ id: "notes", name: "Notes", display: "multiLine" });
```

Text that needs formatting, such as markdown, shows as plain text. To render
it, supply `renderCell`.

### Select Columns

```ts
const status = select({
  id: "status",
  name: "Status",
  edit: "default",
  width: "enum",
  options: [
    { value: "todo", label: "To do" },
    { value: "doing", label: "Doing" },
    { value: "done", label: "Done" },
  ],
});
```

```ts
type SelectOption = {
  value: unknown;
  label: string;
};

type SelectColumnOptions<TMeta = unknown> = ColumnPresetOptions<TMeta> & {
  options: readonly (SelectOption | string)[];
};
```

The default select editor is a searchable inline combobox. String options use
the same string for their value and label. Object options preserve the exact
`value`; selection uses `Object.is`, so numeric `1` and string `"1"` remain
different options. Search text filters labels and is never committed as the cell
value. Changing or clearing the query does not change the current cell; moving
focus without choosing an option cancels the edit. The highlighted option is
the choice: typing a search highlights the first match, and the arrow keys move
the highlight. The pointer resting on an option does not highlight it. Enter or
a click commits an option. Tab commits the highlighted option, or keeps the
current value when none is highlighted (see
[Tab in an open editor](/guides/editing-and-saving/#tab-in-an-open-editor)).

### Number Columns

```ts
const estimate = number({
  id: "estimate",
  name: "Estimate",
  edit: "default",
  width: "numeric",
  zeroDisplay: "blank",
});

const variance = currency({
  id: "variance",
  name: "Variance",
  edit: "none",
  colorRule: "signed",
});

const completion = percentage({
  id: "completion",
  name: "Completion",
  edit: "none",
});
```

`colorRule` colours a numeric cell. `"positive"` paints the value with
`--nua-positive` and `"negative"` with `--nua-numeric-negative`. `"signed"`
paints values above zero with `--nua-positive`, values below zero with
`--nua-numeric-negative`, and zero in the default ink. `--nua-numeric-negative`
follows `--nua-negative` unless the application sets it, so negative figures can
stay in ink while errors stay red. The tokens are described in the
[Styling guide](/guides/styling/#theme-tokens).

Number, currency, and percentage editors retain raw text until commit. Their
default parser accepts commas and surrounding whitespace, returns `null` for
empty text, converts finite numeric text to a number, and preserves invalid text
for the host save boundary.

Percentage values are fractions. A cell value of `0.4` renders as `40%`. The
default numeric parser does not divide input by 100, so a value of `40` renders
as `4,000%`.

```ts
type NumericInputParseResult =
  { ok: true; value: number | null } | { ok: false };

function parseNumericInput(value: string): NumericInputParseResult;
```

Use `parseNumericInput()` when a schema-aware host must assign its own meaning
to empty or invalid text. It is also the built-in parser of the number,
currency and percentage presets. When it returns `{ ok: false }`, paste skips
the cell, and the editor stays open on Enter and cancels on blur or Tab.

### Date and Timestamp Columns

```ts
const dueDate = date({ id: "dueDate", name: "Due" });
const updatedAt = timestamp({ id: "updatedAt", name: "Updated", edit: "none" });
```

`date` and `timestamp` columns write their values on the page's display time
zone. Publish that zone once with `setDisplayTimeZone(zone)`, before the first
grid renders. A `date` or `timestamp` column that renders before a zone is
published throws an error.

```ts
import {
  deviceTimeZone,
  parseTimeZone,
  setDisplayTimeZone,
} from "@nuagrid/grid/column-preset";

setDisplayTimeZone(deviceTimeZone()); // the browser's own zone
// or a fixed zone:
setDisplayTimeZone(parseTimeZone("Europe/Berlin"));
```

```ts
function setDisplayTimeZone(zone: TimeZone): void;
function displayTimeZone(): TimeZone;
function deviceTimeZone(): TimeZone;
function parseTimeZone(zone: string): TimeZone;
```

`TimeZone` is a checked IANA zone id. `parseTimeZone()` throws for an id the
browser does not know. `deviceTimeZone()`, `parseTimeZone()`, and the `TimeZone`
type are exported from `@nuagrid/grid/column-preset`, so the grid needs no other
package to publish a zone. A zone id that another library has already checked
is a different type; pass the id through `parseTimeZone()` to get the grid's
`TimeZone`.

A `date` column edits with a date picker. A `timestamp` column has no date
picker, because a date input cannot hold the time of day; it edits as text.
Its editor opens on the text the cell shows, `2026-08-23 16:38` on the display
time zone, not the stored UTC instant; committed untouched, it writes nothing,
as every text editor does, so the seconds the text leaves out are kept. Since
the editor opens on the column's `format`, a `timestamp` column given a custom
`format` must also be given a `parse` that reads that text; building one
without it throws, unless the column is not editable (`edit: "none"`) or has
its own editor.
Typing a character on a date cell opens the picker on the cell's date, as
Enter does; the character is not entered, since a date input cannot show it.

A `date` column's parser reads a calendar date, `2026-08-23`. A `timestamp`
column's reads an ISO date-time with `Z` or an offset, and a date-time with no
offset, `2026-08-23 16:38`, on the wall clock of the display time zone; either
is stored as the canonical UTC instant it names, `2026-08-23T11:08:00Z`. It
refuses a plain date, a bracketed annotation such as `[Asia/Tokyo]`, and a
wall-clock time the display zone skips. Both refuse a date that does not
exist, such as `2026-02-30`, and empty text clears the cell. A `boolean` column's parser reads `true`, `1`, `yes`,
`y` and `on` as true and `false`, `0`, `no`, `n` and `off` as false, ignoring
case; empty text clears the cell to `null`, and other text is refused. A
`boolean` cell draws `true` as a check, `false` as a cross and a cleared cell
(`null`, `undefined` or `""`) blank. Any other value, such as `1` or `"t"`
from a database, is drawn as its text, muted. Toggling the cell turns only
`true` off; every other value turns on.

### Custom Formatting

```ts
const duration = number({
  id: "durationMinutes",
  name: "Duration",
  format: (value) => `${Number(value ?? 0)} min`,
  parse: (value) => parseNumericInput(value.replace("min", "")),
});
```

On a `select`, `lookupValue` or `foreignKey` column, `format` writes only a
value that has no choice: the column's text for a value is its choice's label,
and `format` is the fallback. A lookup label comes from the entries the
`valueLookup` has loaded, so a value's text changes from the fallback to the
label once its entry loads.

`parse` converts text into the value the column stores. It runs when an editor
commits and when the user pastes text into the cell, so a pasted `45 min`
becomes `45`. It returns a `ParseResult`: `{ ok: true, value }`, or
`{ ok: false }` for text that is not a value of the column, which has no value
to write. The column's
`edit.parseText` is set from it. Its second argument
is a `CellTextContext`, which names the cell the text is for:

```ts
type CellTextContext = {
  row: LevelRow;
  column: ColumnSchema;
  path: GridPath;
};
```

A paste has no open editor, so `parse` receives this context rather than
`CellEditorProps`. A custom parser that read editor props, such as
`props.value`, reads only `row`, `column`, and `path`; the cell's current value
is `context.row.columns[context.column.id]`. Editor props contain these three
fields, so the same parser also runs on commit.

Without `parse`, a `select`, `lookupValue` or `foreignKey` column matches text
to a choice: the option or entry whose label is the text, else the one whose
value, written as text, is the text; empty text gives `null`, and any other
text, or text that names two lookup entries, gives `{ ok: false }`. A `select`
column throws when it is built if one of its labels would not parse back as
its own option. The same parser runs when an editor commits text and through
`columnPreset.parse(column)`. These columns copy the label without headers. See
[Pasting into labeled values](/guides/copying-grid-data/#pasting-into-labeled-values).

### Row Selection Column

```ts
function rowSelectionColumn(options?: RowSelectionColumnOptions): ColumnSchema;

type RowSelectionColumnOptions = {
  id?: ColId;
  name?: string;
  width?: ColumnWidth;
  header?: "checkbox" | "blank";
};
```

`rowSelectionColumn()` renders checkbox chrome on top of the runtime's row
selection APIs. A press on a checkbox toggles that row only and does not move
the active cell; Shift-press selects a range. See
[Row selection](/reference/interactions/row-selection/#pointer-gestures).

```ts
const columns = [
  rowSelectionColumn(),
  text({ id: "title", name: "Title", edit: "default" }),
];
```

### ColumnPreset Helpers

```ts
function preset(column: ColumnSchema): ColumnPreset | undefined;
function meta<TMeta = unknown>(column: ColumnSchema): TMeta | undefined;
function kind(column: ColumnSchema): ColumnPresetKind | undefined;
function width(column: ColumnSchema): ColumnWidth | undefined;
function parse(
  column: ColumnSchema,
): ((value: string, context: CellTextContext) => ParseResult) | undefined;
function lookupCapabilities(
  column: ColumnSchema,
): LookupCapabilities | undefined;
function trackForColumn(
  column: ColumnSchema,
  overrides?: Readonly<Record<ColId, number>>,
  minWidths?: ColumnWidthMinimums,
): string;
function templateColumns(
  columns: readonly ColumnSchema[],
  overrides?: ColumnSizingOverrides,
  minWidths?: ColumnWidthMinimums,
): string;
```

`kind(column)` returns the preset kind a column was built with, such as
`"currency"`, or `undefined` for a column that no ColumnPreset constructor
built. Use it to branch on column type in host code, for example to right-align
a custom footer cell only under numeric columns:

```ts
const numeric = ["number", "currency", "percentage"].includes(
  kind(column) ?? "",
);
```

Use `templateColumns` when you build custom chrome that must align with the
grid's column widths. Pass the same `minWidths` the grid uses, so both resolve
the named widths to the same tracks. `overrides` maps column ids to widths in
pixels, such as widths a person dragged.

```tsx
const style = {
  display: "grid",
  gridTemplateColumns: templateColumns(schema.levels.tasks.columns),
};
```

### Format Helpers

The presets display values through these functions. Call them when text outside
the grid, such as a toolbar total, must read the same as the cells:

```ts
function formatText(value: unknown): string;
function formatNumber(value: unknown): string;
function formatCurrency(value: unknown): string;
function formatPercentage(value: unknown): string;
function formatDate(value: unknown, zone: TimeZone): string;
function formatTimestamp(value: unknown, zone: TimeZone): string;
```

All of them return `""` for `null` and `undefined`; the numeric ones also return
`""` for an empty string. `formatNumber` uses the browser locale's grouping, so
`1234.5` reads `1,234.5` in English. `formatCurrency` always shows two decimal
places (`1,234.50`) and adds no currency symbol. `formatPercentage` reads the
value as a fraction, so `0.125` reads `12.5%`. A numeric helper given text that
is not a number returns the text unchanged.

### Preset Chrome and Column Sizing

```ts
function chrome<TMeta = unknown, TFilter = unknown>(
  options?: PresetChromeOptions<TMeta, TFilter>,
): GridLevelChrome;

type PresetChromeOptions<TMeta = unknown, TFilter = unknown> = {
  columnSizing?: ColumnSizingOptions;
  levelClassName?:
    string | ((context: GridChromeContext) => string | undefined);
  renderColumnHeaderMenu?: (
    props: ColumnHeaderMenuProps<TMeta, TFilter>,
  ) => ReactNode;
  commandOverrides?: (
    level: HeaderLevelState<TFilter>,
  ) => Partial<GridLevelCommands<TFilter>>;
  levelLabel?: (context: { path: GridPath; levelName: string }) => string;
  renderLevelLabelAction?: (context: {
    path: GridPath;
    levelName: string;
  }) => ReactNode;
};

type ColumnSizingOptions = {
  storageKey?:
    string | ((context: ColumnSizingStorageKeyContext) => string | undefined);
  enabled?: boolean;
  minPx?: number;
  minWidths?: ColumnWidthMinimums;
};
```

`columnPreset.chrome()` returns the level chrome that renders the preset's
header row, lays out its column tracks, applies the preset styling, draws the
loading, error, and empty states, and shows the selection summary. Pass it to
`GridLevel` as `chrome`:

```tsx
const presetChrome = columnPreset.chrome({
  columnSizing: {
    storageKey: ({ levelName }) => `ledger:columns:${levelName}`,
    minWidths: { numeric: 128, timestamp: 176 },
  },
});

<GridLevel
  path={rootPath("entries")}
  chrome={presetChrome}
  presentation="tabular"
/>;
```

- `storageKey` names the `localStorage` entry that remembers widths a person
  drags. A function receives the level's `path`, `levelName`, and `schema`, so
  each level keeps its own widths.
- `enabled` turns drag-to-resize on or off. It defaults to on when a storage key
  resolves, and off otherwise.
- `minPx` is the narrowest a column can be dragged to, `48` by default.
- `minWidths` raises the floors of the named widths for columns nobody has
  dragged.
- `levelClassName` adds a class to each level's container element, beside the
  preset's own: a string for every level, or a function of the level's chrome
  context that returns one. Style a grid or one nested level through it, for
  example by setting its `--nua-grid-*` variables; see
  [Styling](/guides/styling/#put-a-class-on-the-grid).
- `levelLabel` returns the text of a nested level's label, the row above its
  column headers. The default, `defaultLevelLabel(levelName)`, takes the part
  of the level name after its last dot, reads underscores and hyphens as
  spaces, and capitalizes the first letter, so `orders.order_lines` reads
  `Order lines`.
- `renderLevelLabelAction` renders a control after a nested level's label,
  such as a link that opens that level's rows on their own page. Return `null`
  to render nothing.
- `renderColumnHeaderMenu` renders each column header's menu, opened from a
  button in the header. Without it, and without a column's own
  `renderColumnHeaderMenu`, a level whose source can group shows the grouping
  verbs: "Group by {column}" for a groupable column, which adds it as the
  innermost group; "Stop grouping by {column}" for a column the level is
  grouped by; and "Ungroup all" while anything is grouped. A menu of your own
  builds the same from `props.level.groupBy` and `props.commands.setGroupBy`,
  which is present only when the level can group.

Give `GridLevel` a stable chrome: build it at module level or in `useMemo`.
`GridLevel` also requires `presentation`; the header row renders only for
`"tabular"`.

#### Selection summary

The preset chrome sets `renderSelectionSummary` on `GridLevelChrome`. While the
user selects a range of cells in a tabular level, a row beneath the level shows
`Sum` and the total under each selected `number`, `currency`, or `percentage`
column. The total is formatted the same way as the column's cells. Cells that
are empty or not numeric are skipped, and so are summary cells
(`capabilitiesFor(kind).cellValues === "summary"`; see the
[row kinds table](/guides/advanced-rows/summary-rows-and-footers/#row-kinds)). A column with no numeric value in the range shows nothing. Other column kinds and card presentation show no summary.

A sum is often wider than the values above it. A five-digit currency total can
be cut off at the default `numeric` track; raise the floor with
`columnSizing: { minWidths: { numeric: 128 } }`.

A host with its own chrome can render a different summary. The callback receives
the level's chrome context plus `selection`, the selected rows and columns in
display order:

```tsx
const presetChrome = columnPreset.chrome();

const countingChrome: GridLevelChrome = {
  ...presetChrome,
  renderSelectionSummary: ({ selection }) => (
    <div>{selection.rows.length} rows selected</div>
  ),
};
```

### Copy Context Menu

`GridCopyContextMenu` wraps rendered levels and adds the right-click copy menu,
with `Copy` and `Copy with headers`:

```tsx
<GridRuntimeProvider runtime={runtime}>
  <GridCopyContextMenu presentation="tabular">
    <GridLevel
      path={runtime.root.path}
      chrome={presetChrome}
      presentation="tabular"
    />
  </GridCopyContextMenu>
</GridRuntimeProvider>
```

```ts
type GridCopyContextMenuProps = {
  children: ReactNode;
  presentation: GridPresentation;
  renderExtraItems?: (target: GridCopyTarget | null) => ReactNode;
};
```

`presentation` is the one the wrapped levels are drawn in, as passed to
`GridLevel`; a copied range covers the fields drawn between its ends.

`renderExtraItems` adds application items to the menu. The menu is built on
`@base-ui/react`. An application that wants a menu of its own builds it on
`prepareGridCopyTarget` and `serializeGridCopyTargetToCsv` from
`@nuagrid/grid`; see the [Clipboard API](/reference/clipboard/).

## Related documentation

- [Columns and editors](/guides/columns-and-editors/)
- [Editing and saving](/guides/editing-and-saving/)
- [Copying grid data](/guides/copying-grid-data/)
- [Row selection](/reference/interactions/row-selection/)
