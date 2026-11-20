import { useEffect, useState } from "react";
import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  restGridDataSource,
  sourceOwnedRowQuery,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  columnPreset,
  number,
  select,
  text,
} from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "entries",
  levels: {
    entries: {
      name: "entries",
      rowHeaderColumn: "none",
      childLevels: [],
      // #region excerpt
      // This level accepts new rows typed straight into the grid.
      options: { allowPhantoms: true },
      // #endregion
      columns: [
        select({
          id: "project",
          name: "Project",
          edit: "default",
          options: ["Website", "Mobile app", "Internal"],
        }),
        text({ id: "task", name: "Task", edit: "default" }),
        number({ id: "hours", name: "Hours", edit: "default" }),
      ],
    },
  },
};

// --- A stand-in for your API. It validates new entries before saving. ------
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const saved: TreeNode[] = [
  {
    rowKey: "e1",
    levelName: "entries",
    columns: { project: "Website", task: "Checkout review", hours: 2.5 },
  },
  {
    rowKey: "e2",
    levelName: "entries",
    columns: { project: "Internal", task: "Hiring loop", hours: 1 },
  },
];
let nextId = 3;

async function createEntry(node: TreeNode): Promise<TreeNode> {
  await wait(700);
  const { project, task, hours } = node.columns;
  if (!project) throw new Error("Choose a project.");
  if (typeof hours !== "number" || hours <= 0 || hours > 12) {
    throw new Error("Hours must be between 0 and 12.");
  }
  const entry = {
    rowKey: `e${nextId++}`,
    levelName: "entries",
    columns: { project, task, hours },
  };
  saved.push(entry);
  return entry;
}
// ---------------------------------------------------------------------------

// #region excerpt
const dataSource = () =>
  restGridDataSource({
    schema,
    endpoints: {
      entries: () => ({
        rowQuery: sourceOwnedRowQuery({ page: 0, pageSize: 100 }),
        fetchPage: async () => ({ nodes: [...saved] }),
        // Leaving a filled draft row sends it here. A thrown error keeps the
        // draft and its values on screen, marked failed, for correction.
        insertNode: async ({ node }) => createEntry(node),
        patchCells: (requests) =>
          Promise.allSettled(
            requests.map(async ({ value }) => ({ kind: "value" as const, value })),
          ),
        removeNode: async () => {},
        canAppendRow: () => true,
      }),
    },
  });
  // #endregion

const presetChrome = columnPreset.chrome();

export default function TimeLogDrafts() {
  const [message, setMessage] = useState(
    "Arrow below the last entry to start a new one. Leave the row to save it.",
  );
  // #region excerpt
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: dataSource(),
        // A blank draft row waits at the end of the level.
        phantomRows: {
          isBlank: (columns) =>
            !columns.project && !columns.task && columns.hours == null,
        },
      }),
    [],
  );
    // #endregion

  // #region excerpt
  useEffect(() => {
    if (!runtime) return;
    const offFailed = runtime.on("phantomRowCreateFailed", ({ reason }) =>
      setMessage(`Not saved: ${reason} Fix the row and leave it again.`),
    );
    const offSaved = runtime.on("phantomRowCommitted", ({ node }) =>
      setMessage(`Saved ${node.columns.hours} h on ${node.columns.project}.`),
    );
    return () => {
      offFailed();
      offSaved();
    };
  }, [runtime]);
  // #endregion

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="catalog-demo-toolbar" role="status">
        {message}
      </div>
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
