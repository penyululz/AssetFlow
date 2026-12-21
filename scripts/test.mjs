/**
 * Runs tests against a private, throwaway PostgreSQL that is removed afterwards.
 *
 *   node scripts/test.mjs unit | api | changed | all  [vitest arguments]
 *   node scripts/test.mjs browser                     [playwright arguments]   after `npm run build`
 *
 * Browser tests run each screen size side by side, each with its own server and database. Pass --config or --project
 * to run one set by itself.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const [scope, ...args] = process.argv.slice(2);
if (!["unit", "api", "changed", "all", "browser"].includes(scope)) throw Error("Choose unit, api, changed, all or browser.");
const from = createRequire(import.meta.url);
const tool = (name, file) => path.join(path.dirname(from.resolve(name + "/package.json")), file);
// Separate runs must never stop another run's temporary PostgreSQL process.
const temp = mkdtempSync(path.join(tmpdir(), "af-test-"));
const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, AF_TEST_SCOPE: scope, AF_TEST_CLUSTER: "isolated", AF_TEST_DIR: temp };

function vitest() {
  const flags = scope === "changed" ? ["--changed"] : [];
  const result = spawnSync(process.execPath, [tool("vitest", "vitest.mjs"), "run", ...flags, ...args], { stdio: "inherit", env });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

async function browser() {
  if (!existsSync(".next/BUILD_ID")) throw Error("Build the application first: npm run build");
  const database = (command) => {
    const done = spawnSync(process.execPath, ["--import", "tsx", "scripts/devdb.ts", command], { stdio: ["ignore", "ignore", "inherit"], env });
    if (done.status) throw Error(`The test database could not ${command}.`);
  };
  database("start");
  try {
    const one = args.some((arg) => /^(--config|-c|--project)/.test(arg));
    const sets = one ? [[]] : ["desktop-1280", "tablet-768", "phone-360"].map((name) => ["--project=" + name, "--output=test-results/" + name]);
    const codes = await Promise.all(sets.map((set, index) => new Promise((resolve) => {
      const child = spawn(process.execPath, [tool("@playwright/test", "cli.js"), "test", ...set, ...args], {
        stdio: "inherit",
        // Browsers are looked up in the real profile, not under the temporary folder.
        env: { ...env, E2E_PORT: String(Number(process.env.E2E_PORT ?? 4410) + index),
          // Side by side they would write the same compiled files, and Windows refuses one of them.
          PWTEST_CACHE_DIR: path.join(temp, "playwright-transform-cache-" + index) },
      });
      child.on("exit", (code) => resolve(code ?? 1));
    })));
    return Math.max(...codes);
  } finally {
    database("stop");
    // Only the cluster made above: this folder's name was chosen by this run.
    rmSync(path.join(temp, ".devdb"), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

try {
  process.exitCode = scope === "browser" ? await browser() : vitest();
} finally {
  // Keep unexpected leftovers for inspection instead of deleting unknown files.
  for (const name of readdirSync(temp)) if (/^(tsx-|playwright-transform-cache|node-compile-cache$)/.test(name)) rmSync(path.join(temp, name), { recursive: true, force: true });
  try { rmdirSync(temp); } catch { console.warn("Test files kept in", temp); }
}
