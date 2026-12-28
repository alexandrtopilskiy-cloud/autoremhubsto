import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  // Next.js preserves JSX for its own compiler; Vitest must emit JavaScript.
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    environment: "node",
    fileParallelism: false,
    globalSetup: ["tests/global-setup.ts"],
    setupFiles: ["tests/setup.ts"],
  },
});
