import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname) } },
  // Component tests are .tsx; React's automatic JSX runtime, as Next uses.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx", "tests/api/**/*.test.ts", "tests/api/**/*.test.mjs"],
    exclude: [".verify/**", "node_modules/**", "desktop/node_modules/**", "dist/**"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // 8 GB host with little free memory: keep the API suites from starting several databases at once.
    fileParallelism: false,
  },
});
