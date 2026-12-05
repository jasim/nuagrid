// The landing page's hero grid: one flat, editable table that shows the
// everyday grid before any hierarchy. Typed columns, a search box, client
// sorting, and three columns whose cells are drawn by `renderCell` (a status
// pill, a margin bar, star ratings) while keeping the preset's editor.
// The pill, bar and star styles are classes in src/styles/landing.css, drawn
// from the grid's --nua-* tokens so they follow whatever theme the grid has
// (the theming demo renders this same grid).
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
  columnPreset,
  currency,
  number,
  percentage,
  select,
  text,
} from "@nuagrid/grid/column-preset";

const status = select({
  id: "status",
  name: "Status",
  edit: "default",
  options: [
    { value: "active", label: "Active" },
    { value: "low", label: "Low stock" },
    { value: "out", label: "Sold out" },
    { value: "paused", label: "Paused" },
  ],
  renderCell: ({ value, defaultContent }) => (
    <span className={`hero-pill hero-pill--${String(value)}`}>{defaultContent}</span>
  ),
});

const margin = percentage({
  id: "margin",
  name: "Margin",
  edit: "default",
  renderCell: ({ value, defaultContent }) => {
    const share = Math.max(0, Math.min(1, Number(value ?? 0)));
    return (
      <span className="hero-bar">
        <span className="hero-bar__track" aria-hidden="true">
          <span className="hero-bar__fill" style={{ width: `${share * 100}%` }} />
        </span>
        {defaultContent}
      </span>
    );
  },
});

const rating = number({
  id: "rating",
  name: "Rating",
  edit: "default",
  width: { min: 104, max: 120 },
  renderCell: ({ value }) => {
    const n = Math.max(0, Math.min(5, Math.round(Number(value ?? 0))));
    return (
      <span className="hero-stars" aria-label={`${n} of 5`}>
        {"★".repeat(n)}
        <span className="hero-stars__off">{"★".repeat(5 - n)}</span>
      </span>
    );
  },
});

const schema: GridSchema = {
  rootLevel: "products",
  levels: {
    products: {
      name: "products",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({
          id: "name",
          name: "Product",
          edit: "default",
          width: { min: 180 },
        }),
        status,
        number({
          id: "stock",
          name: "Stock",
          edit: "default",
          width: { min: 64, max: 76 },
        }),
        currency({
          id: "price",
          name: "Price",
          edit: "default",
          width: { min: 80, max: 92 },
        }),
        margin,
        rating,
      ],
    },
  },
};

const products = [
  ["p1", "Ethiopia Guji, 250 g", "active", 42, 14.5, 0.38, 5],
  ["p2", "Colombia Huila, 1 kg", "low", 8, 48, 0.31, 4],
  ["p3", "Sencha green tea, 100 g", "out", 0, 11.25, 0.44, 4],
  ["p4", "Hand grinder", "active", 15, 89, 0.22, 3],
  ["p5", "Gooseneck kettle", "active", 12, 64.9, 0.27, 5],
  ["p6", "Assam breakfast tea, 250 g", "paused", 30, 9.75, 0.41, 3],
  ["p7", "Pour-over dripper", "low", 4, 24, 0.35, 4],
] as const;

const tree: TreeNode[] = products.map(
  ([rowKey, name, status, stock, price, margin, rating]) => ({
    rowKey,
    levelName: "products",
    columns: { name, status, stock, price, margin, rating },
  }),
);

const searchable = ["name", "status"];
const presetChrome = columnPreset.chrome();

export default function HeroGrid() {
  const runtime = useGridRuntimeEffect(
    () =>
      createGridRuntime({
        schema,
        dataSource: inMemoryGridDataSource<string>({
          schema,
          tree,
          levels: {
            products: {
              sortMode: "client",
              paginationMode: "none",
              filterMode: "client",
              compileFilter: (search) => {
                const needle = search?.trim().toLowerCase();
                if (!needle) return undefined;
                return (columns) =>
                  searchable.some((key) =>
                    String(columns[key] ?? "").toLowerCase().includes(needle),
                  );
              },
            },
          },
        }),
      }),
    [],
  );

  if (!runtime) return null;

  return (
    <GridRuntimeProvider runtime={runtime}>
      <div className="demo__toolbar">
        <input
          type="search"
          placeholder="Search products, e.g. tea"
          aria-label="Search products"
          onChange={(event) =>
            void runtime.root.data.query?.filter?.set(event.target.value)
          }
        />
      </div>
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
