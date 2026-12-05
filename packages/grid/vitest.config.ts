import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

// Tests run against the package's source: vite.config.ts resolves the
// package's own `@nuagrid/grid/*` specifiers through the `nuagrid:source`
// condition when Vite serves (which is how Vitest runs). DOM tests opt in with
// a `// @vitest-environment happy-dom` comment; the rest run in Node.
export default defineConfig((env) =>
  mergeConfig(viteConfig(env), {
    test: {
      include: ["src/**/*.test.ts?(x)", "testing/**/*.test.ts?(x)"],
      setupFiles: ["./testing/draft-keys.setup.ts"],
    },
  }),
);
