import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, read @nuagrid/grid from its source through the package's
// `nuagrid:source` export condition, so edits in packages/grid reload here
// without a rebuild. The production build reads the package's dist/, as a
// published consumer would.
export default defineConfig(({ command }) => ({
  plugins: [react()],
  resolve:
    command === "serve"
      ? { conditions: ["nuagrid:source", "module", "browser", "development|production"] }
      : undefined,
}));
