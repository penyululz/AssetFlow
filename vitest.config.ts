import { availableParallelism, freemem } from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Unit tests need no PostgreSQL cluster. Keep database tests serial and isolated.
const unit = process.env.AF_TEST_SCOPE === "unit";
const api = process.env.AF_TEST_SCOPE === "api";
const workers = freemem() >= 4 * 1024 ** 3 ? Math.min(3, availableParallelism()) : 1;

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname), electron: path.resolve(import.meta.dirname, "desktop/node_modules/electron/index.js") } },
  // Component tests are .tsx; React's automatic JSX runtime, as Next uses.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: [
      ...api ? [] : ["tests/unit/**/*.test.{ts,tsx,mjs}"],
      ...unit ? [] : ["tests/api/**/*.test.{ts,mjs}"],
    ],
    exclude: [".verify/**", "node_modules/**", "desktop/node_modules/**", "dist/**"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // 8 GB host with little free memory: keep the API suites from starting several databases at once.
    fileParallelism: unit && workers > 1,
    maxWorkers: unit ? workers : 1,
    // Stops what a killed run left running before starting more.
    globalSetup: unit ? [] : ["tests/global-setup.ts"],
    // A test file's worker gives memory back sooner instead of growing towards half the computer's memory.
    execArgv: ["--max-old-space-size=1536"],
  },
});
