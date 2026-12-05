const schema: GridSchema = {
  rootLevel: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      childLevels: [],
      tree: { parentKeyField: "parent_id" },
      columns: [
        withTreeColumn(text({ id: "name", name: "Account" })),
        currency({ id: "budget", name: "Q4 budget", edit: "default" }),
        currency({ id: "actual", name: "Q4 actual", edit: "default" }),
      ],
    },
  },
};
