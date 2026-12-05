import {
  CELL_EDITING_GRID,
  GridLevel,
  GridRuntimeProvider,
  createGridRuntime,
  inMemoryGridDataSource,
  useGridRuntimeEffect,
  type GridSchema,
} from "@nuagrid/grid";
import { columnPreset, currency, text } from "@nuagrid/grid/column-preset";
import "@nuagrid/grid/index.css";

const schema: GridSchema = {
  rootLevel: "products",
  levels: {
    products: {
      name: "products",
      childLevels: [],
      columns: [
        text({ id: "name", name: "Product", edit: "default" }),
        currency({ id: "price", name: "Price", edit: "default" }),
      ],
    },
  },
};

const rows = [
  { rowKey: "1", levelName: "products", columns: { name: "Oak shelf", price: 129 } },
  { rowKey: "2", levelName: "products", columns: { name: "Pine bench", price: 89 } },
];

export default function FirstGrid() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        interaction: CELL_EDITING_GRID,
        dataSource: inMemoryGridDataSource({ schema, tree: rows }),
      }),
    [],
  );
  if (!runtime) return null;
  return (
    <GridRuntimeProvider runtime={runtime}>
      <GridLevel path={runtime.root.path} chrome={columnPreset.chrome()} presentation="tabular" />
    </GridRuntimeProvider>
  );
}
