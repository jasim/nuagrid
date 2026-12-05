// Virtualization is on by default: give the grid a box
// with a bounded height and it draws only what is in view.
const schema: GridSchema = {
  rootLevel: "stock",
  levels: {
    stock: {
      name: "stock",
      childLevels: [],
      frozenColumns: 2, // SKU and Product stay put
      columns: [
        identifier({ id: "sku", name: "SKU" }),
        text({ id: "product", name: "Product" }),
        // …16 more columns
      ],
    },
  },
};

<div style={{ height: 440, overflow: "auto" }}>
  <GridLevel
    path={runtime.root.path}
    chrome={columnPreset.chrome()}
    presentation="tabular"
  />
</div>
