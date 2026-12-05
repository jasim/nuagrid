import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Builds the test page. Property runs target a production build: read
// @nuagrid/grid from its source through the `nuagrid:source` condition in
// both build and serve, so the debug bridge and the grid share one copy of
// the grid's modules, and leave the build unminified with source maps so
// traces and coverage point at grid source.
export default defineConfig({
  plugins: [react()],
  resolve: {
    conditions: ["nuagrid:source", "module", "browser", "development|production"],
  },
  build: {
    minify: false,
    sourcemap: true,
    rollupOptions: {
      // `wide-columns.html`: a wide-grid page.
      // `scroll-layouts.html`: scroll element layouts.
      input: ["index.html", "wide-columns.html", "scroll-layouts.html"],
    },
  },
});
