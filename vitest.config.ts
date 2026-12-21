import { availableParallelism, freemem } from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Unit tests need no PostgreSQL cluster. Each database test file has a database of its own, so files can run together.
const unit = process.env.AF_TEST_SCOPE === "unit";
const api = process.env.AF_TEST_SCOPE === "api";
// About 1.2 GB for each file running and half the processor, so a small computer runs one or two and stays usable.
// AF_TEST_WORKERS sets it by hand.
const workers = Number(process.env.AF_TEST_WORKERS) || Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2), Math.floor(freemem() / (1.2 * 1024 ** 3))));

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
    fileParallelism: workers > 1,
    maxWorkers: workers,
    // Stops what a killed run left running before starting more.
    globalSetup: unit ? [] : ["tests/global-setup.ts"],
    // A test file's worker gives memory back sooner instead of growing towards half the computer's memory.
    execArgv: ["--max-old-space-size=1536"],
  },
});
