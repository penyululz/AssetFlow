import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const [scope, ...args] = process.argv.slice(2);
if (!["unit", "api", "changed", "all"].includes(scope)) throw Error("Choose unit, api, changed or all.");
const vitest = path.join(path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs");
// Separate runs must never stop another run's temporary PostgreSQL process.
const temp = mkdtempSync(path.join(tmpdir(), "af-test-"));
try {
  const flags = scope === "changed" ? ["--changed"] : [];
  const result = spawnSync(process.execPath, [vitest, "run", ...flags, ...args], {
    stdio: "inherit",
    env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, AF_TEST_SCOPE: scope, AF_TEST_CLUSTER: "isolated" },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  // Keep unexpected leftovers for inspection instead of deleting unknown files.
  try { rmdirSync(temp); } catch { console.warn("Test files kept in", temp); }
}
