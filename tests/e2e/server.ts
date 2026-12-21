/**
 * Starts the production build against a brand-new, empty, migrated database,
 * connected as the restricted application role. Used only by browser tests.
 */
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createDatabase, dropDatabase, pruneLeftovers, uniqueDatabaseName } from "../../scripts/devdb";

const root = path.resolve(import.meta.dirname, "../..");
const stateDir = path.join(root, "test-results");
export const STATE_FILE = path.join(stateDir, `e2e-state-${process.env.E2E_PORT ?? "4410"}.json`);
export const SERVER_LOG = path.join(stateDir, `e2e-server-${process.env.E2E_PORT ?? "4410"}.log`);
const port = process.env.E2E_PORT ?? "4410";

mkdirSync(stateDir, { recursive: true });
const name = uniqueDatabaseName("lr3_e2e");
const urls = await createDatabase(name);
// A browser-test server that was killed never removed its database.
await pruneLeftovers().catch(() => 0);
writeFileSync(STATE_FILE, JSON.stringify({ name, ownerUrl: urls.ownerUrl }));

const log = createWriteStream(SERVER_LOG);
const child = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "-p", port, "-H", "127.0.0.1"], {
  cwd: root,
  env: { ...process.env, DATABASE_URL: urls.appUrl, NODE_ENV: "production" },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(log);
child.stderr.pipe(log);

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  child.kill();
  await dropDatabase(name).catch(() => undefined);
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
child.on("exit", (code) => {
  if (!closing) process.exit(code ?? 1);
});
