// The grid feature demos: what each one is called, what to try in it, and
// where it lives. Each demo runs in a grid guide page, under the heading named
// by `page` and `anchor`, where the page's Markdown has a line
// `<!-- grid-demo: <id> -->`. The site index page lists them by feature area,
// in the order a reader meets them: show columns, move and select, find rows,
// edit and save, nest, total, copy out.
// The live components are imported by GridDemo.astro, because Astro can only
// hydrate components it can see imported statically. The code beside each
// demo is the `#region excerpt` part of its source; see excerpt.ts.

export type CatalogEntry = {
  id: string;
  /** The feature, in the words people search for. */
  title: string;
  /** What Nuagrid provides, in one short line for the feature index. */
  summary: string;
  /** What to do in the demo. */
  tryIt: string;
  file: string;
  /** The guide page that runs the demo, as a docs slug. */
  page: string;
  /** The heading on that page the demo sits under. */
  anchor: string;
};

export type CatalogGroup = {
  id: string;
  title: string;
  entries: CatalogEntry[];
};

export const catalogGroups: CatalogGroup[] = [
  {
    id: "columns",
    title: "Columns",
    entries: [
      {
        id: "column-types",
        title: "Column types",
        summary: "Typed columns that parse, format, and sort",
        page: "guides/columns-and-editors",
        anchor: "column-types",
        tryIt: "Select a cell and start typing, or press Enter. Press Enter on a Listed cell to toggle it. Click a header to sort.",
        file: "product-catalog.tsx",
      },
      {
        id: "custom-cells",
        title: "Custom cell rendering",
        summary: "Any React in a cell; editing and copy still work",
        page: "guides/columns-and-editors",
        anchor: "custom-cell-rendering",
        tryIt: "Select a status, press Enter, type “blo” and press Enter.",
        file: "status-pills.tsx",
      },
      {
        id: "column-resizing",
        title: "Column resizing",
        summary: "Drag a header edge; widths are remembered",
        page: "guides/columns-and-editors",
        anchor: "column-resizing",
        tryIt: "Drag the right edge of the Title header, then reload the page.",
        file: "column-resizing.tsx",
      },
      {
        id: "frozen-columns",
        title: "Frozen columns",
        summary: "The first columns stay put while the rest scroll",
        page: "guides/large-grids",
        anchor: "frozen-columns",
        tryIt: "Scroll the grid sideways: the reps keep Sales rep and Region in place, and the accounts nested under Amara Okafor keep Account. Click a rep and press Right Arrow to walk the cursor across the frozen edge.",
        file: "frozen-columns.tsx",
      },
    ],
  },
  {
    id: "selection",
    title: "Keyboard and selection",
    entries: [
      {
        id: "selection-modes",
        title: "Selection modes",
        summary: "Cell ranges, single rows, or multi-select lists",
        page: "guides/keyboard-and-selection",
        anchor: "selection-modes",
        tryIt: "In Spreadsheet mode, select the Amount and Approved columns with Shift+Arrow to see their sums. Then switch to Multi-select list and press Shift+Down.",
        file: "selection-modes.tsx",
      },
      {
        id: "row-activation",
        title: "Row cursor and activation",
        summary: "A row cursor, with Enter acting on the row",
        page: "guides/keyboard-and-selection",
        anchor: "row-cursor-and-activation",
        tryIt: "Click a ticket and move with the arrow keys. Press Enter to mark the ticket as read.",
        file: "support-inbox.tsx",
      },
      {
        id: "row-selection",
        title: "Checkbox selection and bulk actions",
        summary: "Checkbox rows that feed your bulk actions",
        page: "guides/keyboard-and-selection",
        anchor: "checkbox-selection-and-bulk-actions",
        tryIt: "Tick the two Bounced rows, then click Move to Beta or Delete. Shift+Space ticks the focused row.",
        file: "bulk-actions.tsx",
      },
    ],
  },
  {
    id: "finding",
    title: "Sorting and search",
    entries: [
      {
        id: "search",
        title: "Quick filter across columns",
        summary: "Filter rows as you type, across columns",
        page: "guides/sorting-and-search",
        anchor: "search-and-filter",
        tryIt: "Type “port”. The search matches both Portland and Portsmouth.",
        file: "search-filter.tsx",
      },
      {
        id: "server-sort",
        title: "Server-side sorting",
        summary: "Sort requests handed to your server",
        page: "guides/sorting-and-search",
        anchor: "server-side-sorting",
        tryIt: "Click the Value header twice. Each click waits for the simulated server to respond.",
        file: "server-sort.tsx",
      },
      {
        id: "row-grouping",
        title: "Row grouping",
        summary: "Group rows by a column, with counts and sums",
        page: "guides/sorting-and-search",
        anchor: "row-grouping",
        tryIt: "Press Space on a group row to collapse it. Open the Owner header's menu and choose Group by Owner, then change a row's Status and watch it move.",
        file: "issue-groups.tsx",
      },
    ],
  },
  {
    id: "editing",
    title: "Editing and saving",
    entries: [
      {
        id: "custom-editor",
        title: "Custom editor",
        summary: "Any React component as a cell's editor",
        page: "guides/columns-and-editors",
        anchor: "custom-editor",
        tryIt: "Select a rating and type 5. Or press Enter, change the rating with Left and Right, and press Enter again.",
        file: "candidate-ratings.tsx",
      },
      {
        id: "lookup-columns",
        title: "Lookup columns",
        summary: "Pick a related record by typing its name",
        page: "guides/columns-and-editors",
        anchor: "lookup-columns",
        tryIt: "Edit the Customer of SO-1003 and type “port”.",
        file: "customer-lookup.tsx",
      },
      {
        id: "adding-rows",
        title: "Adding rows",
        summary: "A blank row at the end for new entries",
        page: "guides/advanced-rows/phantom-rows-and-inserts",
        anchor: "turn-on-the-blank-add-row",
        tryIt: "Move below the last entry with the arrow keys, pick a project, enter 30 hours and press Enter. The server rejects anything over 12 hours. Change the hours to 3 and press Enter again.",
        file: "time-log-drafts.tsx",
      },
      {
        id: "server-writes",
        title: "Saving edits to a server",
        summary: "Async saves with pending and rejected states",
        page: "guides/editing-and-saving",
        anchor: "what-the-user-sees-while-a-write-is-saved",
        tryIt: "Change a count to 50 and check the Last counted column. Then change the count to -3, which the server rejects.",
        file: "inventory-counts.tsx",
      },
    ],
  },
  {
    id: "hierarchy",
    title: "Hierarchy",
    entries: [
      {
        id: "tree-data",
        title: "Tree data",
        summary: "Rows nested to any depth by a parent key",
        page: "guides/hierarchical-grids",
        anchor: "tree-data",
        tryIt: "Type “tax” in the search box. Press Space on an account name to collapse or expand it.",
        file: "chart-of-accounts.tsx",
      },
      {
        id: "master-detail",
        title: "Master-detail",
        summary: "Rows expand into their own child grids",
        page: "guides/hierarchical-grids",
        anchor: "let-the-user-expand-a-row",
        tryIt: "Click the caret next to an order number, or select the order and press Space. Then press Down to move from the order into its lines.",
        file: "orders-and-lines.tsx",
      },
      {
        id: "lazy-children",
        title: "Loading children on demand",
        summary: "Children fetched on expand, with inline retry",
        page: "guides/hierarchical-grids",
        anchor: "loading-children-on-demand",
        tryIt: "Expand Harbor Books. Its first request fails on purpose, so click Retry in that row.",
        file: "customer-invoices.tsx",
      },
    ],
  },
  {
    id: "totals",
    title: "Totals and summary rows",
    entries: [
      {
        id: "calculated-columns",
        title: "Calculated columns and footer totals",
        summary: "Derived values and live footer totals",
        page: "guides/advanced-rows/summary-rows-and-footers",
        anchor: "footers",
        tryIt: "Change Qty on a line and check Amount and Total.",
        file: "invoice-lines.tsx",
      },
      {
        id: "summary-rows",
        title: "Opening and closing rows",
        summary: "Read-only opening and closing rows",
        page: "guides/advanced-rows/summary-rows-and-footers",
        anchor: "row-kinds",
        tryIt: "Move through the rows with the arrow keys and try to edit the opening balance.",
        file: "bank-statement.tsx",
      },
    ],
  },
  {
    id: "clipboard",
    title: "Clipboard",
    entries: [
      {
        id: "copy-paste",
        title: "Copy and paste",
        summary: "Range copy and paste with Excel and Sheets",
        page: "guides/copying-grid-data",
        anchor: "keyboard-copy-and-paste",
        tryIt: "Use Shift+Arrow to select January to March for three lines. Then copy cells from a spreadsheet, select a month, and press Cmd+V or Ctrl+V.",
        file: "budget-paste.tsx",
      },
    ],
  },
];

const entriesById = new Map(
  catalogGroups.flatMap((group) => group.entries.map((entry) => [entry.id, entry] as const)),
);

export function catalogEntry(id: string): CatalogEntry {
  const entry = entriesById.get(id);
  if (!entry) throw new Error(`Unknown grid catalog entry: ${id}`);
  return entry;
}

/** Where the demo runs: its guide page and the heading it sits under. */
export function catalogEntryHref(entry: CatalogEntry): string {
  return `/${entry.page}/#${entry.anchor}`;
}
