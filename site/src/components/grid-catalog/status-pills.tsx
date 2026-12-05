import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { GridCopyContextMenu, columnPreset, select, text } from "@nuagrid/grid/column-preset";

const tones: Record<string, { background: string; color: string }> = {
  todo: { background: "#eef0f3", color: "#454b55" },
  doing: { background: "#e6efff", color: "#1d4fb8" },
  blocked: { background: "#fdecea", color: "#a1281c" },
  done: { background: "#e7f6ec", color: "#1c6b3a" },
};

// #region excerpt
// The select preset keeps its searchable editor, keyboard behavior, and
// value-plus-label copy. renderCell only changes how the value looks:
// defaultContent is the preset's own label, wrapped in a pill.
const status = select({
  id: "status",
  name: "Status",
  edit: "default",
  options: [
    { value: "todo", label: "To do" },
    { value: "doing", label: "In progress" },
    { value: "blocked", label: "Blocked" },
    { value: "done", label: "Done" },
  ],
  renderCell: ({ value, defaultContent }) => (
    <span
      style={{
        ...tones[String(value)],
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 600,
        padding: "2px 8px",
      }}
    >
      {defaultContent}
    </span>
  ),
});
// #endregion

const schema: GridSchema = {
  rootLevel: "tasks",
  levels: {
    tasks: {
      name: "tasks",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "title", name: "Task", edit: "default" }),
        status,
        text({ id: "owner", name: "Owner", edit: "default" }),
      ],
    },
  },
};

const tree: TreeNode[] = [
  ["1", "Migrate billing webhooks", "doing", "Priya"],
  ["2", "Rotate API keys", "blocked", "Sam"],
  ["3", "Write release notes", "todo", "Ana"],
  ["4", "Fix CSV export encoding", "done", "Lee"],
].map(([rowKey, title, status, owner]) => ({
  rowKey,
  levelName: "tasks",
  columns: { title, status, owner },
}));

const presetChrome = columnPreset.chrome();

export default function StatusPills() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            tasks: {
              sortMode: "client",
              filterMode: "none",
              paginationMode: "none",
            },
          },
        }),
      }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridCopyContextMenu presentation="tabular">
        <GridLevel
          path={runtime.root.path}
          chrome={presetChrome}
          presentation="tabular"
        />
      </GridCopyContextMenu>
    </GridRuntimeProvider>
  );
}
