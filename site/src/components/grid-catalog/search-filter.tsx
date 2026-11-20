import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import { columnPreset, select, text } from "@nuagrid/grid/column-preset";

const schema: GridSchema = {
  rootLevel: "contacts",
  levels: {
    contacts: {
      name: "contacts",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "name", name: "Name", edit: "default" }),
        text({ id: "company", name: "Company", edit: "default" }),
        text({ id: "city", name: "City", edit: "default" }),
        select({
          id: "role",
          name: "Role",
          options: ["Buyer", "Finance", "Owner"],
        }),
      ],
    },
  },
};

const tree: TreeNode[] = [
  ["c1", "Ana Ruiz", "Northwind Cafe", "Portland", "Owner"],
  ["c2", "Lee Park", "Harbor Books", "Seattle", "Buyer"],
  ["c3", "Sam Okafor", "Atlas Gym", "Portland", "Finance"],
  ["c4", "Mira Holt", "Lumen Studio", "Austin", "Owner"],
  ["c5", "Jon Weiss", "Pine & Co", "Portsmouth", "Buyer"],
  ["c6", "Rhea Das", "Harbor Books", "Seattle", "Finance"],
].map(([rowKey, name, company, city, role]) => ({
  rowKey,
  levelName: "contacts",
  columns: { name, company, city, role },
}));

const presetChrome = columnPreset.chrome();

export default function SearchFilter() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource<string>({
          schema,
          tree,
          levels: {
            // #region excerpt
            contacts: {
              sortMode: "client",
              paginationMode: "none",
              // The page sets the query's filter, and compileFilter turns it
              // into a row predicate. Here it searches across columns.
              filterMode: "client",
              compileFilter: (search) => {
                const needle = search?.trim().toLowerCase();
                if (!needle) return undefined;
                return (columns) =>
                  ["name", "company", "city", "role"].some((key) =>
                    String(columns[key]).toLowerCase().includes(needle),
                  );
              },
            },
            // #endregion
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
        <input
          type="search"
          placeholder="Search, e.g. port"
          aria-label="Search contacts"
          onChange={(event) =>
            void runtime.root.data.query?.filter?.set(event.target.value)
          }
        />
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
