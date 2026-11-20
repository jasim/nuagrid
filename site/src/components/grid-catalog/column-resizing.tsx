import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, number, text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "pages",
  levels: {
    pages: {
      name: "pages",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "path", name: "Page", edit: "none" }),
        text({ id: "title", name: "Title", edit: "none" }),
        number({ id: "views", name: "Views", edit: "none" }),
        number({ id: "seconds", name: "Avg. seconds", edit: "none" }),
      ],
    },
  },
};

const tree: TreeNode[] = [
  ["/pricing", "Pricing and plans for teams of every size", 18240, 74],
  ["/docs/install", "Install the command-line tool on macOS, Linux, or Windows", 9310, 212],
  ["/blog/q3-roadmap", "What we are building between now and the end of the year", 4420, 165],
  ["/changelog", "Changelog", 3108, 41],
].map(([path, title, views, seconds]) => ({
  rowKey: String(path),
  levelName: "pages",
  columns: { path, title, views, seconds },
}));

// #region excerpt
// Drag a header's right edge to resize. The storage key keeps each level's
// widths in localStorage, so they survive a reload.
const presetChrome = columnPreset.chrome({
  columnSizing: {
    storageKey: ({ levelName }) => `grid-demo-resizing:${levelName}`,
  },
});
// #endregion

export default function ColumnResizing() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            pages: {
              sortMode: "none",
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
      <GridLevel
        path={runtime.root.path}
        chrome={presetChrome}
        presentation="tabular"
      />
    </GridRuntimeProvider>
  );
}
