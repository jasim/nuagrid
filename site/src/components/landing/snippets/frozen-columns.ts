const schema: GridSchema = {
  rootLevel: "reps",
  levels: {
    reps: {
      name: "reps",
      childLevels: ["accounts"],
      frozenColumns: 2, // Sales rep and Region
      columns: [
        withRowExpansionColumn(text({ id: "rep", name: "Sales rep" })),
        text({ id: "region", name: "Region" }),
        // …one currency column per month
      ],
    },
    accounts: {
      name: "accounts",
      childLevels: [],
      frozenColumns: 1, // Account
      columns: [
        text({ id: "account", name: "Account" }),
        // …Stage, then one currency column per month
      ],
    },
  },
};
