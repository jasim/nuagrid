const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      childLevels: ["lines"],
      columns: [
        withRowExpansionColumn(identifier({ id: "number", name: "Order" })),
        text({ id: "customer", name: "Customer", edit: "default" }),
        currency({ id: "total", name: "Order total", edit: "none" }),
      ],
    },
    lines: {
      name: "lines",
      childLevels: [],
      columns: [
        identifier({ id: "sku", name: "SKU" }),
        text({ id: "item", name: "Line item", edit: "default" }),
        number({ id: "qty", name: "Qty", edit: "default" }),
        currency({ id: "price", name: "Unit price", edit: "default" }),
      ],
    },
  },
};
