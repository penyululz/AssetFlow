import { migrateEdition } from "../lib/db/edition";
/**
 * The host's own PostgreSQL: created at installation, with generated passwords, listening on this computer only.
 * It never connects to, reads from or reuses any other PostgreSQL installation on the machine.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { seedReferenceData } from "../lib/db/seed/reference";
import { programFile } from "./platform";
import { paths, programs, serverAddress, type Settings } from "./config";
import type { AdminSecrets, Secrets } from "./secrets";
import { upgradeGuard } from "./upgrade";

export const OWNER_ROLE = "labreport_owner";
export const APP_ROLE = "labreport_app";
const bin = (name: string) => programFile(programs().pgBin, name);

export const databaseUrl = (role: "postgres" | typeof OWNER_ROLE | typeof APP_ROLE, password: string, config: Settings, database = config.database) =>
  `postgres://${role}:${encodeURIComponent(password)}@${serverAddress(config).host}:${serverAddress(config).port}/${database}`;

/**
 * The options the server always runs with: this computer only, on the host's port. The rest keeps it light for one
 * register on an ordinary computer: less memory where there is 8 GB or less, up to 256 MB of change log on disk in
 * place of 1 GB, and none of the preparation that only pays off for queries lasting seconds.
 */
export const serverOptions = (config: Settings, memory = os.totalmem()) => [
  "-p", String(config.ports.database),
  ...[
    "listen_addresses=127.0.0.1", "max_connections=60", "logging_collector=off",
    `shared_buffers=${memory <= 8.5 * 1024 ** 3 ? "48MB" : "128MB"}`,
    "min_wal_size=32MB", "max_wal_size=256MB", "jit=off", "autovacuum_max_workers=1",
  ].flatMap((option) => ["-c", option]),
];

/** Creates the database cluster if there is none. Returns true if it was created now. */
export function initCluster(secrets: AdminSecrets, root?: string): boolean {
  const where = paths(root);
  if (existsSync(path.join(where.pgdata, "PG_VERSION"))) return false;
  mkdirSync(where.pgdata, { recursive: true });
  // Something is in the database folder that is not a database (an earlier set-up was interrupted). It is not
  // deleted for you: a folder that might hold records is never removed by guesswork.
  if (readdirSync(where.pgdata).length > 0) throw new Error(`The database folder ${where.pgdata} holds files but is not a complete database, probably from a set-up that was interrupted. If this host has never held records, delete that folder (as an administrator) and run set-up again.`);
  const pwFile = path.join(where.bootstrapDir, "pw.tmp");
  mkdirSync(path.dirname(pwFile), { recursive: true });
  writeFileSync(pwFile, secrets.superPassword,{flag:"wx",mode:0o600});
  try {
    try {
      execFileSync(bin("initdb"), ["-D", where.pgdata, "-U", "postgres", "-A", "scram-sha-256", "--pwfile", pwFile, "-E", "UTF8", "--locale=C"], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", windowsHide: true });
    } catch (error) {
      // What PostgreSQL itself said is what a person needs to see; the command line is not.
      const said = `${(error as { stderr?: string }).stderr ?? ""}`.trim().split(/\r?\n/).slice(-3).join(" ");
      throw new Error(`The database could not be created. PostgreSQL said: ${said || (error as Error).message.split("\n")[0]}`);
    }
  } finally {
    rmSync(pwFile, { force: true });
  }
  return true;
}

export const isRunning = (root?: string) => spawnSync(bin("pg_ctl"), ["status", "-D", paths(root).pgdata], { stdio: "ignore", windowsHide: true }).status === 0;

/**
 * Starts the server in the background (through pg_ctl, which drops administrator rights, as PostgreSQL requires)
 * and waits until it accepts connections. Returns true only if THIS call started it: a caller stops the server
 * afterwards only in that case, so set-up run again on a working host never stops its database.
 */
export function startServer(config: Settings, root?: string): boolean {
  if(config.server) return false;
  const where = paths(root);
  mkdirSync(where.logs, { recursive: true });
  if (isRunning(root)) return false; // someone else started it (the service, usually): it is not ours to stop
  execFileSync(bin("pg_ctl"), ["start", "-D", where.pgdata, "-w", "-l", path.join(where.logs, "database-setup.log"), "-o", serverOptions(config).join(" ")], { stdio: "ignore", windowsHide: true });
  return true;
}
export function stopServer(root?: string, config?:Settings) {
  if(config?.server) return;
  if (isRunning(root)) execFileSync(bin("pg_ctl"), ["stop", "-D", paths(root).pgdata, "-m", "fast", "-w"], { stdio: "ignore", windowsHide: true });
}

/** Creates the owner and application roles if they are missing. Needed by every host, including one that will receive a backup. Safe to run again. */
export async function ensureRoles(config: Settings, secrets: Secrets) {
  if (![secrets.appPassword,secrets.ownerPassword].every(value=>/^[A-Za-z0-9_-]{24,128}$/.test(value))) throw Error("Invalid generated role credentials.");
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  try {
    for (const [role, password] of [[OWNER_ROLE, secrets.ownerPassword], [APP_ROLE, secrets.appPassword]] as const) {
      const exists = await admin.query("select 1 from pg_roles where rolname = $1", [role]);
      // Role names are constants; the password is generated by this installation and holds only URL-safe characters.
      if (exists.rowCount === 0) await admin.query(`create role ${role} login password '${password}' nosuperuser nocreatedb nocreaterole`);
    }
  } finally {
    await admin.end();
  }
}

/** Creates the roles and the database if they are missing, and brings the schema up to date. Safe to run again. */
/**
 * Before any migration, a database made by a newer program is refused and one with records is backed up (engine/upgrade.ts).
 * `backupBeforeUpgrade: false` is for a database that is itself being restored from a backup.
 */
export async function prepareDatabase(config: Settings, secrets: Secrets, options: { root?: string; backupBeforeUpgrade?: boolean } = {}) {
  if (!/^[a-z][a-z0-9_]{0,50}$/.test(config.database)) throw new Error("Unsafe database name.");
  await ensureRoles(config, secrets);
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  try {
    const exists = await admin.query("select 1 from pg_database where datname = $1", [config.database]);
    if (exists.rowCount === 0) {
      await admin.query(`create database ${config.database} owner ${OWNER_ROLE}`);
      await admin.query(`revoke all on database ${config.database} from public`);
      await admin.query(`grant connect on database ${config.database} to ${APP_ROLE}`);
    }
  } finally {
    await admin.end();
  }
  // Migrations run as the owner. The application's own role can never change the schema.
  const owner = new pg.Pool({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config), max: 1 });
  try {
    const { pending } = await upgradeGuard(config, secrets, options.root, { backup: options.backupBeforeUpgrade !== false });
    // Each journal is transactional. Retry an interrupted extension before starting the app.
    await migrate(drizzle(owner), { migrationsFolder: programs().migrations });
    await migrateEdition(owner, programs().migrations);
    if (pending > 0) {
      const now = (await owner.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n;
      console.log(`[upgrade] Schema changes applied. The database is at ${now}.`);
    }
    await seedReferenceData(owner);
  } finally {
    await owner.end();
  }
}
