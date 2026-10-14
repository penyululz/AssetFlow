import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname) } },
  // Component tests are .tsx; React's automatic JSX runtime, as Next uses.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx", "tests/unit/**/*.test.mjs", "tests/api/**/*.test.ts", "tests/api/**/*.test.mjs"],
    exclude: [".verify/**", "node_modules/**", "desktop/node_modules/**", "dist/**"],
    environment: "node",
    // Legacy multi-user scenarios explicitly exercise the optional account mode.
    env: { AM_REQUIRE_LOGIN: "1" },
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // 8 GB host with little free memory: keep the API suites from starting several databases at once.
    fileParallelism: false,
    // Stops what a killed run left running before starting more.
    globalSetup: ["tests/global-setup.ts"],
    // A test file's worker gives memory back sooner instead of growing towards half the computer's memory.
    execArgv: ["--max-old-space-size=1536"],
  },
});
