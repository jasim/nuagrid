import {
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
  type TreeNode,
} from "@nuagrid/grid";
import {
  GridCopyContextMenu,
  boolean,
  columnPreset,
  currency,
  date,
  number,
  percentage,
  select,
  deviceTimeZone,
  setDisplayTimeZone,
  text,
} from "@nuagrid/grid/column-preset";

// #region excerpt
// Date and timestamp columns read the page's display zone. Publish it once,
// before the first grid renders.
setDisplayTimeZone(deviceTimeZone());
// #endregion

const schema: GridSchema = {
  rootLevel: "products",
  levels: {
    products: {
      name: "products",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      // #region excerpt
      // One typed column per kind of value. Each preset brings its own
      // formatting, parsing, alignment, width, and in-place editor.
      columns: [
        text({ id: "name", name: "Product", edit: "default" }),
        select({
          id: "category",
          name: "Category",
          edit: "default",
          options: ["Coffee", "Tea", "Equipment"],
        }),
        number({ id: "stock", name: "In stock", edit: "default" }),
        currency({ id: "price", name: "Price", edit: "default" }),
        percentage({ id: "margin", name: "Margin", edit: "default" }),
        date({ id: "restock", name: "Restock on", edit: "default" }),
        boolean({ id: "active", name: "Listed", edit: "default" }),
      ],
      // #endregion
    },
  },
};

const products = [
  ["p1", "Ethiopia Guji, 250 g", "Coffee", 42, 14.5, 0.38, "2026-12-02", true],
  ["p2", "Colombia Huila, 1 kg", "Coffee", 8, 48, 0.31, "2026-11-28", true],
  ["p3", "Sencha, 100 g", "Tea", 0, 11.25, 0.44, "2027-01-10", false],
  ["p4", "Hand grinder", "Equipment", 5, 89, 0.22, "2026-12-15", true],
  ["p5", "Gooseneck kettle", "Equipment", 12, 64.9, 0.27, "2027-02-01", true],
] as const;

const tree: TreeNode[] = products.map(
  ([rowKey, name, category, stock, price, margin, restock, active]) => ({
    rowKey,
    levelName: "products",
    columns: { name, category, stock, price, margin, restock, active },
  }),
);

const presetChrome = columnPreset.chrome();

export default function ProductCatalog() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource({
          schema,
          tree,
          levels: {
            products: {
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
