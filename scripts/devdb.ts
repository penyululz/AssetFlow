/**
 * Throwaway PostgreSQL 17 cluster for development and tests.
 *
 * Lives entirely in .devdb/ inside the project, listens on 127.0.0.1 on its own
 * port, and has its own generated passwords. It never connects to, reads from
 * or reuses any other PostgreSQL installation on the machine.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { seedReferenceData } from "../lib/db/seed/reference";

const root = path.resolve(import.meta.dirname, "..");
const devDir = path.join(root, ".devdb");
const dataDir = path.join(devDir, "data");
const stateFile = path.join(devDir, "state.json");
const pgBin = process.env.LR3_PG_BIN ?? path.join(root, ".tools", "pgsql", "bin");

export const OWNER_ROLE = "labreport_owner";
export const APP_ROLE = "labreport_app";

type State = { port: number; superPassword: string; ownerPassword: string; appPassword: string };

export type DatabaseUrls = { name: string; ownerUrl: string; appUrl: string; superUrl: string };

const bin = (name: string) => path.join(pgBin, `${name}.exe`);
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
      port: await freePort(5543),
      superPassword: secret(),
      ownerPassword: secret(),
      appPassword: secret(),
    };
    const pwFile = path.join(devDir, "pwfile.tmp");
    writeFileSync(pwFile, state.superPassword);
    try {
      execFileSync(
        bin("initdb"),
        ["-D", dataDir, "-U", "postgres", "-A", "scram-sha-256", "--pwfile", pwFile, "-E", "UTF8", "--locale=C"],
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
        `-p ${state.port} -c listen_addresses=127.0.0.1 -c max_connections=60`,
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

export async function runMigrations(ownerUrl: string) {
  const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: path.join(root, "drizzle") });
    // Required reference data: adds what is missing, never changes what is there.
    await seedReferenceData(pool);
  } finally {
    await pool.end();
  }
}

/** Creates a new, empty, migrated database. Fails if the name already exists. */
export async function createDatabase(name: string): Promise<DatabaseUrls> {
  if (!/^[a-z][a-z0-9_]{0,50}$/.test(name)) throw new Error(`Unsafe database name: ${name}`);
  const state = await ensureCluster();
  const client = await superClient(state);
  try {
    await client.query(`create database ${name} owner ${OWNER_ROLE}`);
    await client.query(`revoke all on database ${name} from public`);
    await client.query(`grant connect on database ${name} to ${APP_ROLE}`);
  } finally {
    await client.end();
  }
  const urls = databaseUrls(state, name);
  await runMigrations(urls.ownerUrl);
  return urls;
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
    // Browser-test databases are left behind when the test server is killed; remove them.
    const state = await ensureCluster();
    const client = await superClient(state);
    const found = await client.query("select datname from pg_database where datname ~ '^lr3_(test|regr|auth|e2e)_'");
    await client.end();
    for (const row of found.rows as { datname: string }[]) await dropDatabase(row.datname);
    console.log(`Removed ${found.rowCount} leftover test databases`);
  } else {
    console.log("Usage: tsx scripts/devdb.ts start|stop|dev|prune");
    process.exitCode = 1;
  }
}
