/**
 * Before a test run: clears away what an earlier run left behind when it was killed (out of memory, a closed
 * window), which would otherwise keep running and holding memory. Each run removes its own when it ends.
 *  - PostgreSQL servers the engine tests start in their own temporary folders;
 *  - test databases in the development cluster, if older than a few hours.
 * Nothing else is touched: only folders and names that the tests themselves make.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureCluster, pruneLeftovers, stopCluster } from "../scripts/devdb";

const root = path.resolve(import.meta.dirname, "..");
const pgCtl = path.join(process.env.LR3_PG_BIN ?? path.join(root, ".tools", "pgsql", "bin"), process.platform === "win32" ? "pg_ctl.exe" : "pg_ctl");
// The engine tests' own folders (tests/api/engine.test.ts), and only those.
const ENGINE_FOLDER = /^am-(engine|second|copy|restore|incomplete|stage)-/;

export async function setup() {
  const temp = os.tmpdir();
  if (process.env.AF_TEST_CLUSTER === "isolated") {
    if (!path.basename(temp).startsWith("af-test-")) throw Error("Expected a private test folder");
    await ensureCluster();
    return async () => {
      await stopCluster();
      rmSync(path.join(temp, ".devdb"), { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
    };
  }
  for (const name of readdirSync(temp).filter((entry) => ENGINE_FOLDER.test(entry))) {
    const folder = path.join(temp, name);
    if (!statSync(folder).isDirectory()) continue;
    const pgdata = path.join(folder, "pgdata");
    if (existsSync(path.join(pgdata, "postmaster.pid"))) spawnSync(pgCtl, ["stop", "-D", pgdata, "-m", "immediate", "-w"], { stdio: "ignore", windowsHide: true });
    rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
  }
  // The API tests need the cluster anyway; starting it here lets the old databases be seen and removed.
  await ensureCluster();
  const removed = await pruneLeftovers().catch(() => 0);
  if (removed) console.log(`Removed ${removed} test databases left by an earlier run.`);
}
