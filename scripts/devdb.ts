import { migrateEdition } from "../lib/db/edition";
import { extensionPending } from "../lib/db/compatibility";
/**
 * Throwaway PostgreSQL 17 cluster for development and tests.
 *
 * Lives entirely in .devdb/ inside the project, listens on 127.0.0.1 on its own
 * port, and has its own generated passwords. It never connects to, reads from
 * or reuses any other PostgreSQL installation on the machine.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { seedReferenceData } from "../lib/db/seed/reference";

const root = path.resolve(import.meta.dirname, "..");
// The test runner creates a unique temporary directory, separate from the developer's cluster.
const throwaway = process.env.AF_TEST_CLUSTER === "isolated";
const devDir = throwaway ? path.join(process.env.AF_TEST_DIR ?? os.tmpdir(), ".devdb") : path.join(root, ".devdb");
const dataDir = path.join(devDir, "data");
const stateFile = path.join(devDir, "state.json");
const pgBin = process.env.LR3_PG_BIN ?? path.join(root, ".tools", "pgsql", "bin");

export const OWNER_ROLE = "labreport_owner";
export const APP_ROLE = "labreport_app";

type State = { port: number; superPassword: string; ownerPassword: string; appPassword: string };

export type DatabaseUrls = { name: string; ownerUrl: string; appUrl: string; superUrl: string };

const bin = (name: string) => path.join(pgBin, process.platform === "win32" ? `${name}.exe` : name);
const secret = () => randomBytes(24).toString("base64url");

function freePort(start: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const tryPort = (port: number) => {
      if (port > start + 200) return reject(new Error("No free loopback port found"));
      const server = net.createServer();
      server.once("error", () => tryPort(port + 1));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(port)));
    };
    tryPort(start);
  });
}

function readState(): State | null {
  return existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, "utf8")) as State) : null;
}

function isRunning(): boolean {
  return spawnSync(bin("pg_ctl"), ["status", "-D", dataDir], { stdio: "ignore" }).status === 0;
}

function url(role: string, password: string, port: number, database: string) {
  return `postgres://${role}:${encodeURIComponent(password)}@127.0.0.1:${port}/${database}`;
}

async function superClient(state: State, database = "postgres") {
  const client = new pg.Client({ connectionString: url("postgres", state.superPassword, state.port, database) });
  await client.connect();
  return client;
}

export async function ensureCluster(): Promise<State> {
  let state = readState();
  if (!state || !existsSync(dataDir)) {
    mkdirSync(devDir, { recursive: true });
    state = {
      port: await freePort(throwaway ? randomInt(20000, 45000) : 5543),
      superPassword: secret(),
      ownerPassword: secret(),
      appPassword: secret(),
    };
    const pwFile = path.join(devDir, "pwfile.tmp");
    writeFileSync(pwFile, state.superPassword);
    try {
      execFileSync(
        bin("initdb"),
        ["-D", dataDir, "-U", "postgres", "-A", "scram-sha-256", "--pwfile", pwFile, "-E", "UTF8", "--locale=C", ...(throwaway ? ["--no-sync"] : [])],
        { stdio: "ignore" },
      );
    } finally {
      rmSync(pwFile, { force: true });
    }
    writeFileSync(stateFile, JSON.stringify(state, null, 2));
  }
  if (!isRunning()) {
    execFileSync(
      bin("pg_ctl"),
      [
        "start",
        "-D",
        dataDir,
        "-w",
        "-l",
        path.join(devDir, "postgres.log"),
        "-o",
        // Small shared memory: these databases hold test data only, and the computer is shared with a browser and a build.
        `-p ${state.port} -c listen_addresses=127.0.0.1 ` +
          // A test run deletes its whole cluster when it ends, so it need not survive a power cut. This is most of the time saved.
          (throwaway
            ? "-c max_connections=200 -c shared_buffers=128MB -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c autovacuum=off"
            : "-c max_connections=60 -c shared_buffers=32MB"),
      ],
      { stdio: "ignore" },
    );
  }
  const client = await superClient(state);
  try {
    for (const [role, password] of [
      [OWNER_ROLE, state.ownerPassword],
      [APP_ROLE, state.appPassword],
    ] as const) {
      const exists = await client.query("select 1 from pg_roles where rolname = $1", [role]);
      if (exists.rowCount === 0) {
        // Role names are constants above; the password is generated here, never user input.
        await client.query(`create role ${role} login password '${password}' nosuperuser nocreatedb nocreaterole`);
      }
    }
  } finally {
    await client.end();
  }
  return state;
}

export async function stopCluster() {
  if (existsSync(dataDir) && isRunning()) {
    execFileSync(bin("pg_ctl"), ["stop", "-D", dataDir, "-m", "fast", "-w"], { stdio: "ignore" });
  }
}

/**
 * Brings a database up to date. With `upTo` (a journal tag such as "0033_time_zone_setting") it stops after that
 * migration, as a copy of an earlier version would be, and adds no reference data: for upgrade tests only.
 */
export async function runMigrations(ownerUrl: string, options: { upTo?: string } = {}) {
  // The copy first: an unknown tag or a failed copy then leaves no pool open (the copy cleans up after itself).
  const earlier = options.upTo ? migrationsUpTo(options.upTo) : null;
  const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
  try {
    await extensionPending(pool);
    await migrate(drizzle(pool), { migrationsFolder: earlier ?? path.join(root, "drizzle") });
    // Required reference data: adds what is missing, never changes what is there.
    if (!earlier) {
      await migrateEdition(pool, path.join(root, "drizzle"));
      await seedReferenceData(pool);
    }
  } finally {
    await pool.end();
    if (earlier) rmSync(earlier, { recursive: true, force: true });
  }
}

/** A copy of drizzle/ in %TEMP% whose journal ends at `tag`. */
function migrationsUpTo(tag: string): string {
  type Journal = { entries: { tag: string }[] };
  const journal = JSON.parse(readFileSync(path.join(root, "drizzle", "meta", "_journal.json"), "utf8")) as Journal;
  const last = journal.entries.findIndex((entry) => entry.tag === tag);
  if (last < 0) throw new Error(`No migration is tagged ${tag}`);
  const folder = path.join(os.tmpdir(), `lr3-migrations-${randomBytes(4).toString("hex")}`);
  try {
    cpSync(path.join(root, "drizzle"), folder, { recursive: true });
    writeFileSync(path.join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, last + 1) }, null, 2));
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return folder;
}

/** Names the migrated schema as it is now, so a template made from older migrations is never used. */
function schemaFingerprint() {
  const folder = path.join(root, "drizzle");
  const hash = createHash("sha256");
  for (const file of readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)).sort()) {
    hash.update(path.relative(folder, file)).update(readFileSync(file));
  }
  return hash.digest("hex").slice(0, 12);
}

/**
 * A migrated, empty database kept only to be copied. Copying it is much quicker and lighter than running
 * every migration again for each test file. Made once per set of migrations; older ones are removed.
 */
async function ensureTemplate(state: State): Promise<string> {
  const template = `lr3_tpl_${schemaFingerprint()}`;
  const client = await superClient(state);
  try {
    // One maker at a time: a browser-test server and a unit-test run may both start now.
    await client.query("select pg_advisory_lock(735301)");
    const found = await client.query("select 1 from pg_database where datname = $1", [template]);
    if (found.rowCount === 0) {
      const making = `${template}_making`;
      await client.query(`drop database if exists ${making} with (force)`);
      await client.query(`create database ${making} owner ${OWNER_ROLE}`);
      await runMigrations(databaseUrls(state, making).ownerUrl);
      // Nobody connects to a template, so copying it is never refused because someone (autovacuum included) is in it.
      await client.query(`alter database ${making} rename to ${template}`);
      await client.query(`alter database ${template} with is_template true allow_connections false`);
      const old = await client.query("select datname from pg_database where datname ~ '^lr3_tpl_' and datname <> $1", [template]);
      for (const row of old.rows as { datname: string }[]) {
        await client.query(`alter database ${row.datname} with is_template false`);
        await client.query(`drop database ${row.datname} with (force)`);
      }
    }
    await client.query("select pg_advisory_unlock(735301)");
  } finally {
    await client.end();
  }
  return template;
}

/** Creates a new, empty, migrated database. Fails if the name already exists. */
export async function createDatabase(name: string): Promise<DatabaseUrls> {
  const state = await ensureCluster();
  const urls = await makeDatabase(state, name, await ensureTemplate(state));
  // A throwaway cluster made its template moments ago. A kept one may be older, so confirm it and add new reference data.
  if (!throwaway) await runMigrations(urls.ownerUrl);
  return urls;
}

/**
 * An empty database with the same owner, rights and application role as createDatabase, but no tables:
 * no template and no migrations. Upgrade tests migrate it to an earlier version themselves.
 */
export async function createBareDatabase(name: string): Promise<DatabaseUrls> {
  return makeDatabase(await ensureCluster(), name, null);
}

async function makeDatabase(state: State, name: string, template: string | null): Promise<DatabaseUrls> {
  if (!/^[a-z][a-z0-9_]{0,50}$/.test(name)) throw new Error(`Unsafe database name: ${name}`);
  const client = await superClient(state);
  try {
    await client.query(`create database ${name} owner ${OWNER_ROLE}${template ? ` template ${template}` : ""}`);
    await client.query(`revoke all on database ${name} from public`);
    await client.query(`grant connect on database ${name} to ${APP_ROLE}`);
  } finally {
    await client.end();
  }
  return databaseUrls(state, name);
}

/**
 * Removes test databases that a run which was killed left behind (a run removes its own when it ends).
 * Only names this file makes for tests, and only those older than `olderThanMs`, so a run going on now is left alone.
 */
export async function pruneLeftovers(olderThanMs = 3 * 60 * 60 * 1000): Promise<number> {
  const state = readState();
  if (!state || !existsSync(dataDir) || !isRunning()) return 0;
  const client = await superClient(state);
  const found = await client.query("select datname from pg_database where datname ~ '^lr3_[a-z0-9_]+_[0-9a-z]{8,9}_[0-9a-f]{6}$' and datname !~ '^lr3_tpl_'");
  await client.end();
  let removed = 0;
  for (const { datname } of found.rows as { datname: string }[]) {
    const made = Number.parseInt(datname.split("_").at(-2)!, 36);
    if (Number.isFinite(made) && Date.now() - made > olderThanMs) {
      await dropDatabase(datname);
      removed += 1;
    }
  }
  return removed;
}

export function databaseUrls(state: State, name: string): DatabaseUrls {
  return {
    name,
    ownerUrl: url(OWNER_ROLE, state.ownerPassword, state.port, name),
    appUrl: url(APP_ROLE, state.appPassword, state.port, name),
    superUrl: url("postgres", state.superPassword, state.port, name),
  };
}

export async function dropDatabase(name: string) {
  if (!/^[a-z][a-z0-9_]{0,50}$/.test(name)) throw new Error(`Unsafe database name: ${name}`);
  // The whole cluster goes at the end of a test run.
  if (throwaway) return;
  const state = readState();
  if (!state) return;
  const client = await superClient(state);
  try {
    await client.query(`drop database if exists ${name} with (force)`);
  } finally {
    await client.end();
  }
}

export function uniqueDatabaseName(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
}

// CLI: tsx scripts/devdb.ts start | stop | dev
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const command = process.argv[2];
  if (command === "start") {
    const state = await ensureCluster();
    console.log(`Development cluster running on 127.0.0.1:${state.port}`);
  } else if (command === "stop") {
    await stopCluster();
    console.log("Development cluster stopped");
  } else if (command === "dev") {
    // Creates (once) the database used by `npm run dev` and prints nothing secret.
    const state = await ensureCluster();
    const client = await superClient(state);
    const exists = await client.query("select 1 from pg_database where datname = 'lr3_dev'");
    await client.end();
    const urls = exists.rowCount ? databaseUrls(state, "lr3_dev") : await createDatabase("lr3_dev");
    await runMigrations(urls.ownerUrl);
    writeFileSync(path.join(root, ".env.local"), `DATABASE_URL=${urls.appUrl}\n`);
    console.log("Database lr3_dev is ready; .env.local written");
  } else if (command === "prune") {
    // Test databases are left behind when a run is killed; remove them all (run this when no tests are going).
    await ensureCluster();
    console.log(`Removed ${await pruneLeftovers(0)} leftover test databases`);
  } else {
    console.log("Usage: tsx scripts/devdb.ts start|stop|dev|prune");
    process.exitCode = 1;
  }
}
