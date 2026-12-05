// The sidebar is also the agent-docs catalog: nuaj-agent-docs fails the build
// when a page under src/content/docs is missing here, or listed here without a
// source file.
export default [
  {
    label: "Overview",
    link: "/overview/",
  },
  {
    label: "Start",
    items: [
      {
        slug: "start/install-and-render-the-first-grid",
      },
      {
        slug: "start/choose-a-grid-layer",
      },
      {
        slug: "guides/core-model",
      },
    ],
  },
  {
    label: "Guides",
    items: [
      {
        slug: "guides/columns-and-editors",
      },
      {
        slug: "guides/keyboard-and-selection",
      },
      {
        slug: "guides/sorting-and-search",
      },
      {
        slug: "guides/editing-and-saving",
      },
      {
        slug: "guides/hierarchical-grids",
      },
      {
        label: "Advanced rows",
        items: [
          {
            slug: "guides/advanced-rows",
          },
          {
            slug: "guides/advanced-rows/summary-rows-and-footers",
          },
          {
            slug: "guides/advanced-rows/phantom-rows-and-inserts",
          },
        ],
      },
      {
        slug: "guides/copying-grid-data",
      },
      {
        slug: "guides/data-sources",
      },
      {
        slug: "guides/styling",
      },
      {
        slug: "guides/large-grids",
      },
    ],
  },
  {
    label: "Reference",
    items: [
      {
        slug: "reference",
      },
      {
        label: "GridCore",
        items: [
          {
            slug: "reference/grid-core",
          },
          {
            slug: "reference/grid-core/schema-rows-and-identity",
          },
          {
            slug: "reference/grid-core/grid-runtime",
          },
          {
            slug: "reference/grid-core/level-runtime",
          },
          {
            slug: "reference/grid-core/react-api",
          },
          {
            slug: "reference/grid-core/cursor-and-controller-commands",
          },
        ],
      },
      {
        slug: "reference/column-preset",
      },
      {
        label: "Data sources",
        items: [
          {
            slug: "reference/data-sources",
          },
          {
            slug: "reference/data-sources/contracts-and-state",
          },
          {
            slug: "reference/data-sources/runtime-data-access",
          },
          {
            slug: "reference/data-sources/writes-and-reconciliation",
          },
          {
            slug: "reference/data-sources/in-memory-and-rest-sources",
          },
          {
            slug: "reference/rest-helpers",
          },
        ],
      },
      {
        slug: "reference/clipboard",
      },
      {
        label: "Interactions",
        items: [
          {
            slug: "reference/interactions",
          },
          {
            slug: "reference/interactions/configuration-and-presets",
          },
          {
            slug: "reference/interactions/active-row-and-activation",
          },
          {
            slug: "reference/interactions/row-selection",
          },
        ],
      },
      {
        slug: "reference/dom-and-styling-contract",
      },
    ],
  },
  {
    label: "How Nuagrid is tested",
    items: [
      {
        slug: "testing",
      },
      {
        slug: "testing/run-them-yourself",
      },
    ],
  },
];
