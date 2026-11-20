// @ts-check
import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import starlight from "@astrojs/starlight";
import tailwindcss from "@tailwindcss/vite";
import agentDocs from "nuaj-agent-docs";
import { themeExpressiveCode, themeHead } from "nuaj-agent-docs/theme";
import docsSidebar from "./sidebar.mjs";

/*
 * The public origin of the documentation site. The domain is not decided yet,
 * so this is the one place it is set: canonical URLs, the sitemap and the
 * agent-docs indexes all read Astro's `site`.
 */
const siteOrigin = process.env.NUAGRID_SITE_ORIGIN || "https://nuagrid.dev";

/*
 * The grid docs sit at the root of the site, under three path prefixes. Each
 * prefix is one agent-docs section, with its own /<prefix>/llms.txt index and
 * /<prefix>/llms-full.txt bundle; /llms.txt indexes all three.
 */
const agentDocsSections = [
  {
    prefix: "start",
    title: "Nuagrid: getting started",
    summary: "Install @nuagrid/grid, render a first grid, and choose a grid layer.",
    setLabel: "Getting started",
    setDescription: "Install the grid, render a first grid, and choose between GridCore and ColumnPreset.",
    bundleName: "getting-started",
  },
  {
    prefix: "guides",
    title: "Nuagrid guides",
    summary: "Task-oriented guides for the @nuagrid/grid React data grid.",
    setLabel: "Guides",
    setDescription: "Columns, keyboard and selection, editing, hierarchy, clipboard, data sources and styling.",
    bundleName: "guides",
  },
  {
    prefix: "reference",
    title: "Nuagrid reference",
    summary: "Reference for the public surface of @nuagrid/grid.",
    setLabel: "Reference",
    setDescription: "GridCore, ColumnPreset, data sources, interactions, clipboard and the DOM styling contract.",
    bundleName: "reference",
  },
];

// https://astro.build/config
export default defineConfig({
  site: siteOrigin,
  base: "/",
  output: "static",
  trailingSlash: "ignore",
  vite: {
    plugins: [tailwindcss()],
    /*
     * @nuagrid/grid is linked from a checkout outside this repository, which
     * has its own node_modules. Without dedupe the grid would import that
     * checkout's React and zustand, and React hooks fail across two copies.
     * Remove once the grid lives in packages/grid as a workspace dependency.
     */
    resolve: { dedupe: ["react", "react-dom", "zustand"] },
  },
  integrations: [
    react(),
    starlight({
      title: "Nuagrid",
      favicon: "/favicon.svg",
      customCss: ["./src/styles/site.css"],
      head: [...themeHead],
      plugins: [
        agentDocs({
          title: "Nuagrid documentation",
          summary: "Documentation for Nuagrid (@nuagrid/grid), a keyboard-first React data grid.",
          sections: agentDocsSections,
        }),
      ],
      expressiveCode: themeExpressiveCode,
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/jasim/nuagrid",
        },
      ],
      sidebar: docsSidebar,
      components: {
        MarkdownContent: "./src/components/overrides/MarkdownContent.astro",
      },
    }),
  ],
});
