import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The bench page is measured as a production build, as users get it: React's
// development build would add its own checks to every render. The grid is
// read from source through the `nuagrid:source` condition (as the property
// fixture does), and the build is left unminified so component names survive
// for the fiber census and traces point at grid source.
export default defineConfig({
  plugins: [react()],
  resolve: {
    conditions: ["nuagrid:source", "module", "browser", "development|production"],
  },
  build: {
    minify: false,
    sourcemap: true,
  },
});
