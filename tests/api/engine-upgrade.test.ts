import { extensionCount } from "../../lib/db/edition";
/**
 * Upgrading a workspace (3.4 Stage 2, spec 5.10): a workspace with records is backed up and the backup checked before
 * any migration runs (M1), and a database made by a newer program is refused (M2). Runs in a throwaway data folder
 * with its own PostgreSQL cluster.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { verifyBackup } from "../../engine/backup";
import { init } from "../../engine/cli";
import { paths, type Settings } from "../../engine/config";
import { APP_ROLE, databaseUrl, OWNER_ROLE, prepareDatabase, startServer, stopServer } from "../../engine/database";
import { loadSecrets, type Secrets } from "../../engine/secrets";

const freePorts = async (count: number) => {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<net.Server>((resolve) => { const server = net.createServer(); server.listen(0, "127.0.0.1", () => resolve(server)); })));
  const ports = servers.map((server) => (server.address() as net.AddressInfo).port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
};
const [databasePort, appPort] = (await freePorts(2)) as [number, number];
const project = path.resolve(import.meta.dirname, "../..");
const KNOWN = JSON.parse(readFileSync(path.join(project, "drizzle", "meta", "_journal.json"), "utf8")).entries.length as number;
let dir: string;
let oldMigrations: string;
let config: Settings;
let secrets: Secrets;

const owner = (database = config.database) => new pg.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config, database) });
async function query<T = Record<string, unknown>>(text: string, values: unknown[] = [], database?: string): Promise<T[]> {
  const client = owner(database);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end();
  }
}
const applied = async (database?: string) => Number((await query<{ n: number }>("select count(*)::int as n from drizzle.__drizzle_migrations", [], database))[0]!.n);
const preUpgrade = () => readdirSync(paths().backups).filter((name) => name.startsWith("pre-upgrade"));

/** A database as 3.3.0 left it: the first 40 migrations only. */
async function makeOldDatabase(database: string, withRecords: boolean) {
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  try {
    await admin.query(`create database ${database} owner ${OWNER_ROLE}`);
    await admin.query(`revoke all on database ${database} from public`);
    await admin.query(`grant connect on database ${database} to ${APP_ROLE}`);
  } finally {
    await admin.end();
  }
  const pool = new pg.Pool({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config, database), max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: oldMigrations });
    if (withRecords) {
      const lab = (await pool.query("insert into labs (number, code, name) values (1, 'A', 'Lab A') returning id")).rows[0].id;
      const person = (await pool.query("insert into users (name) values ('Old Admin') returning id")).rows[0].id;
      await pool.query(
        `with n as (insert into item_names (name, normalized) values ('Microscope', 'microscope') returning id)
         insert into items (lab_id, name_id, kind, tracking, quantity, tag, created_by) select $1, n.id, 'equipment', 'individual', 1, 'A-0001', $2 from n`,
        [lab, person],
      );
    }
  } finally {
    await pool.end();
  }
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "am-stage-upgrade-"));
  oldMigrations = path.join(mkdtempSync(path.join(os.tmpdir(), "am-stage-old-")), "drizzle");
  cpSync(path.join(project, "drizzle"), oldMigrations, { recursive: true });
  const journal = JSON.parse(readFileSync(path.join(oldMigrations, "meta", "_journal.json"), "utf8"));
  journal.entries = journal.entries.slice(0, 40);
  writeFileSync(path.join(oldMigrations, "meta", "_journal.json"), JSON.stringify(journal));
  process.env.AM_DATA_DIR = dir;
  process.env.AM_INSTALL_DIR = project;
  config = (await init({ ports: { database: databasePort, app: appPort }, forRestore: true })).config;
  secrets = loadSecrets();
  startServer(config);
  await makeOldDatabase(config.database, true);
}, 300_000);
afterAll(async () => {
  stopServer();
  await new Promise((resolve) => setTimeout(resolve, 500));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  rmSync(path.dirname(oldMigrations), { recursive: true, force: true });
});

test("the starting point is a 3.3.0 workspace with records", async () => {
  expect(await applied()).toBe(40);
  expect(KNOWN).toBeGreaterThan(40);
});

test("pre-upgrade backup failure leaves database untouched", async () => {
  // Something that is not a folder where the backups go: the backup cannot be made.
  rmSync(paths().backups, { recursive: true, force: true });
  writeFileSync(paths().backups, "not a folder");
  try {
    await expect(prepareDatabase(config, secrets)).rejects.toThrow(/could not be backed up before the upgrade/);
    expect(await applied()).toBe(40);
    expect((await query<{ t: string | null }>("select to_regclass('workspace_mode')::text as t"))[0]!.t).toBeNull();
  } finally {
    rmSync(paths().backups, { force: true });
    mkdirSync(paths().backups);
  }
}, 120_000);

test("upgrade with pending migrations makes and verifies a pre-upgrade backup first", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await prepareDatabase(config, secrets);
    // M3: what was pending, and how it ended, are on the record.
    const said = log.mock.calls.map((call) => String(call[0]));
    expect(said).toContain(`[upgrade] ${KNOWN - 40 + extensionCount} schema changes to apply (from ${40} to ${KNOWN}).`);
    expect(said).toContain(`[upgrade] Schema changes applied. The database is at ${KNOWN}.`);
  } finally {
    log.mockRestore();
  }
  const made = preUpgrade();
  expect(made).toHaveLength(1);
  expect(made[0]).toMatch(/^pre-upgrade 3\.3\.0 to 3\.4\.0 \d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);
  const manifest = await verifyBackup(path.join(paths().backups, made[0]!));
  expect(manifest.version).toBe(2);
  expect(manifest.migrations).toBe(40);
  expect(readdirSync(paths().backups).some((name) => name.endsWith(".partial"))).toBe(false);
  expect(await applied()).toBe(KNOWN);
  if (!extensionCount) expect((await query("select to_regclass('workspace_mode') as t"))[0]).toEqual({ t: null });
  else expect((await query<{ mode: string }>("select mode from workspace_mode"))[0]!.mode).toBe("standalone");
  expect((await query<{ n: number }>("select count(*)::int as n from items"))[0]!.n).toBe(1);
}, 120_000);

test("an up-to-date workspace starts without another backup", async () => {
  await prepareDatabase(config, secrets);
  expect(preUpgrade()).toHaveLength(1);
});

test("an empty workspace upgrades without a backup", async () => {
  const empty = { ...config, database: "am_empty_upgrade" };
  await makeOldDatabase(empty.database, false);
  await prepareDatabase(empty, secrets);
  expect(await applied(empty.database)).toBe(KNOWN);
  expect(preUpgrade()).toHaveLength(1);
}, 120_000);

test("a newer database is refused", async () => {
  await query("insert into drizzle.__drizzle_migrations (hash, created_at) values ('made-by-a-newer-version', 99999999999999)");
  try {
    await expect(prepareDatabase(config, secrets)).rejects.toThrow(/newer version of AssetFlow/);
    expect(await applied()).toBe(KNOWN + 1);
  } finally {
    await query("delete from drizzle.__drizzle_migrations where hash = 'made-by-a-newer-version'");
  }
  expect(existsSync(paths().backups)).toBe(true);
});
