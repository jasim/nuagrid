import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, number, select, text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "issues",
  levels: {
    issues: {
      name: "issues",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "title", name: "Title", edit: "default" }),
        // #region excerpt
        select({
          id: "status",
          name: "Status",
          options: ["Backlog", "In progress", "In review", "Done"],
        }),
        text({ id: "owner", name: "Owner", edit: "default" }),
        // A group row sums this column; the cells format it as usual.
        number({ id: "hours", name: "Hours", aggregate: "sum" }),
        // #endregion
      ],
    },
  },
};

const tree: TreeNode[] = (
  [
    ["i1", "Sign-in with SSO", "In progress", "Ana", 6],
    ["i2", "Export to CSV", "Backlog", "Lee", 3],
    ["i3", "Dark mode", "Done", "Sam", 8],
    ["i4", "Rate limit the API", "In review", "Ana", 5],
    ["i5", "Invite teammates", "In progress", "Mira", 4],
    ["i6", "Audit log", "Backlog", "Sam", 10],
    ["i7", "Fix date picker", "Done", "Lee", 2],
    ["i8", "Bulk archive", "Backlog", "Mira", 3],
  ] as const
).map(([rowKey, title, status, owner, hours]) => ({
  rowKey,
  levelName: "issues",
  columns: { title, status, owner, hours },
}));

const presetChrome = columnPreset.chrome();

export default function IssueGroups() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            issues: {
              sortMode: "client",
              filterMode: "none",
              paginationMode: "none",
              // #region excerpt
              // The source groups its rows. The header menus add and remove
              // groups through the same capability.
              groupMode: "client",
              initialGroupBy: ["status"],
              // #endregion
            },
          },
        }),
      }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="catalog-demo-toolbar">
        {/* #region excerpt */}
        <button type="button" onClick={() => runtime.root.groups?.collapseAll()}>
          Collapse all
        </button>
        <button type="button" onClick={() => runtime.root.groups?.expandAll()}>
          Expand all
        </button>
        {/* #endregion */}
      </div>
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
