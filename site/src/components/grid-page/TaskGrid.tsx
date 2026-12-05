import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { GridCopyContextMenu, boolean, chrome, number, select, text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "tasks",
  levels: {
    tasks: {
      name: "tasks",
      rowHeaderColumn: "none",
      childLevels: [],
      columns: [
        text({ id: "title", name: "Task", edit: "default", width: "fill" }),
        select({
          id: "status",
          name: "Status",
          edit: "default",
          options: [
            { value: "todo", label: "To do" },
            { value: "doing", label: "Doing" },
            { value: "done", label: "Done" },
          ],
        }),
        number({ id: "hours", name: "Hours", edit: "default" }),
        boolean({ id: "billable", name: "Billable", edit: "default" }),
      ],
      options: {},
    },
  },
};

const presetChrome = chrome();

const task = (rowKey: string, columns: Record<string, unknown>): TreeNode => ({
  rowKey,
  levelName: "tasks",
  columns,
});

const tree: TreeNode[] = [
  task("1", { title: "Review the import workflow", status: "doing", hours: 3, billable: true }),
  task("2", { title: "Ship keyboard polish", status: "todo", hours: 5, billable: false }),
  task("3", { title: "Reconcile October invoices", status: "done", hours: 2, billable: true }),
  task("4", { title: "Draft the onboarding email", status: "todo", hours: 1.5, billable: false }),
  task("5", { title: "Migrate supplier records", status: "doing", hours: 8, billable: true }),
];

export default function TaskGrid() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            tasks: { sortMode: "client", filterMode: "none", paginationMode: "none" },
          },
        }),
      }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridCopyContextMenu presentation="tabular">
        <GridLevel path={runtime.root.path} chrome={presetChrome} presentation="tabular" />
      </GridCopyContextMenu>
    </GridRuntimeProvider>
  );
}
