import {
  CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  rowKeyOfRowId,
  useGridRuntime,
  useGridRuntimeEffect,
  useSelectedRowIds,
  type CellRenderProps,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  column,
  columnPreset,
  select,
  text,
} from "@nuagrid/grid/column-preset";

// #region excerpt
// A checkbox over the runtime's row-selection commands. Shift+Space toggles
// the focused row from the keyboard.
function SelectRowCheckbox({ row, path }: CellRenderProps) {
  const level = useGridRuntime().level(path);
  const checked = useSelectedRowIds(path).includes(row.id);
  return (
    <input
      type="checkbox"
      aria-label="Select row"
      checked={checked}
      // Keep the press from also moving the grid's cell cursor.
      onMouseDown={(event) => event.stopPropagation()}
      onChange={() => level.toggleRowSelection(row.id)}
    />
  );
}
// #endregion

const schema: GridSchema = {
  rootLevel: "subscribers",
  levels: {
    subscribers: {
      name: "subscribers",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        // #region excerpt
        column({
          kind: "rowSelection",
          id: "selected",
          name: "",
          width: "compact",
          edit: "none",
          sortable: false,
          renderCell: (props) => <SelectRowCheckbox {...props} />,
        }),
        // #endregion
        text({ id: "email", name: "Email", edit: "none" }),
        select({
          id: "list",
          name: "List",
          edit: "default",
          options: ["Newsletter", "Product updates", "Beta"],
        }),
        select({
          id: "state",
          name: "State",
          edit: "none",
          options: ["Active", "Bounced", "Unsubscribed"],
        }),
      ],
    },
  },
};

const tree: TreeNode[] = [
  ["ana@example.com", "Newsletter", "Active"],
  ["bounce@example.net", "Newsletter", "Bounced"],
  ["lee@example.org", "Beta", "Active"],
  ["old@example.com", "Product updates", "Unsubscribed"],
  ["sam@example.com", "Product updates", "Active"],
  ["typo@exmaple.com", "Newsletter", "Bounced"],
].map(([email, list, state]) => ({
  rowKey: email,
  levelName: "subscribers",
  columns: { email, list, state },
}));

// #region excerpt
// Row selection is a runtime read model, so a toolbar outside the grid can
// count and act on the checked rows.
function BulkToolbar() {
  const runtime = useGridRuntime();
  const level = runtime.root;
  const selected = useSelectedRowIds(level.path);
  const keys = selected.map(rowKeyOfRowId);

  return (
    <div className="catalog-demo-toolbar">
      <span>{keys.length} selected</span>
      <button
        type="button"
        disabled={keys.length === 0}
        onClick={() =>
          level.applyChanges(
            keys.map((rowKey) => ({ rowKey, colId: "list", value: "Beta" })),
          )
        }
      >
        Move to Beta
      </button>
      <button
        type="button"
        disabled={keys.length === 0}
        onClick={async () => {
          for (const rowKey of keys) await level.removeRow(rowKey);
        }}
      >
        Delete
      </button>
      {/* #elide */}
      <button
        type="button"
        disabled={keys.length === 0}
        onClick={() => level.clearRowSelection()}
      >
        Clear
      </button>
      {/* #endelide */}
    </div>
  );
}
// #endregion

const presetChrome = columnPreset.chrome();

export default function BulkActions() {
  // #region excerpt
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        interaction: CELL_GRID_WITH_INDEPENDENT_ROW_SELECTION,
        // #elide
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            subscribers: {
              sortMode: "client",
              filterMode: "none",
              paginationMode: "none",
            },
          },
        }),
        // #endelide
      }),
    [],
  );
  // #endregion

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <BulkToolbar />
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
