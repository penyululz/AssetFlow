/**
 * The engine's data folder, set up and used for real in a throwaway folder: its settings, its own passwords,
 * its own PostgreSQL cluster, and backup and restore. The application itself is exercised by
 * scripts/standalone-smoke.ts and the browser tests.
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { backup, maintenanceLock, restore, verifyBackup } from "../../engine/backup";
import { init } from "../../engine/cli";
import { paths, readSettings, validateSettings, type Settings } from "../../engine/config";
import { APP_ROLE, databaseUrl, isRunning, OWNER_ROLE, startServer, stopServer } from "../../engine/database";
import { loadAdminSecrets, loadAppSecrets, loadSecrets } from "../../engine/secrets";

// Ports that were free a moment ago, asked of Windows, instead of fixed numbers that every run would share.
// They are not held until used: another program could take one in between, and the run would then fail at start-up.
const freePorts = async (count: number) => {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<net.Server>((resolve) => { const server = net.createServer(); server.listen(0, "127.0.0.1", () => resolve(server)); })));
  const ports = servers.map((server) => (server.address() as net.AddressInfo).port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
};
const [databasePort, appPort, secondDatabase, secondApp, spare] = (await freePorts(5)) as [number, number, number, number, number];
const PORTS = { database: databasePort, app: appPort };
const project = path.resolve(import.meta.dirname, "../..");
let dir: string;
let config: Settings;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "am-engine-"));
  process.env.AM_DATA_DIR = dir;
  process.env.AM_INSTALL_DIR = project;
  config = (await init({ ports: PORTS })).config;
}, 240_000);
afterAll(async () => {
  stopServer();
  await new Promise((resolve) => setTimeout(resolve, 500));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test("set-up makes a data folder of its own: validated settings, two protected credential files, a database nobody else shares", async () => {
  expect(readSettings()).toEqual({ id: config.id, database: "asset_management", ports: PORTS }); // nothing about a network: two local ports and a name
  expect(() => validateSettings({ ...config, ports: { ...PORTS, app: PORTS.database } })).toThrow(/the two are the same/);
  expect(() => validateSettings({ ...config, database: "x; drop" })).toThrow(/database/);
  const secrets = loadSecrets();
  for (const file of [paths().adminSecrets, paths().appSecrets]) {
    const raw = readFileSync(file);
    for (const password of Object.values(secrets)) expect(raw.includes(Buffer.from(password))).toBe(false);
  }
  expect(new Set(Object.values(secrets)).size).toBe(3);
  // the application's file holds only the application's password; the administrative ones are elsewhere
  expect(Object.keys(loadAppSecrets())).toEqual(["appPassword"]);
  expect(Object.keys(loadAdminSecrets()).sort()).toEqual(["ownerPassword", "superPassword"]);
  expect(path.dirname(paths().adminSecrets)).not.toBe(path.dirname(paths().appSecrets));

  startServer(config);
  const app = new pg.Client({ connectionString: databaseUrl(APP_ROLE, secrets.appPassword, config) });
  await app.connect();
  expect((await app.query("select count(*)::int as n from ref_options")).rows[0].n).toBeGreaterThan(50);
  await expect(app.query("create table sneaky (id int)")).rejects.toThrow();
  expect((await app.query("show listen_addresses")).rows[0].listen_addresses).toBe("127.0.0.1");
  await app.end();
  await expect(new pg.Client({ connectionString: databaseUrl(APP_ROLE, "wrong-password", config) }).connect()).rejects.toThrow();
});

test("J10: set-up run again changes nothing and does not stop a database that was already running", async () => {
  expect(startServer(config)).toBe(false); // already running: not ours
  expect(isRunning()).toBe(true);
  const secrets = loadSecrets();
  const again = await init({ ports: { app: spare } }); // settings that exist are kept as they are
  expect(again.created).toBe(false);
  expect(again.config).toEqual(config);
  expect(loadSecrets()).toEqual(secrets);
  expect(isRunning()).toBe(true); // still serving
  // and set-up refuses to run alongside a backup or restore
  const release = maintenanceLock(undefined, "a test");
  await expect(init()).rejects.toThrow(/Another maintenance task/);
  release();
}, 180_000);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

test("J07 and J08: a backup always goes into a new folder, lists every file with its hash, and a changed file is caught", async () => {
  const secrets = loadSecrets();
  startServer(config);
  const owner = new pg.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config) });
  await owner.connect();
  await owner.query("insert into labs (number, code, name) values (1, 'BK1', 'Backup Lab')");
  const user = (await owner.query("insert into users (name) values ('Backup Admin') returning id")).rows[0].id;
  const photo = "photo bytes";
  await owner.query("insert into files (sha256, name, mime, size, purpose, created_by) values ($1, 'evidence.png', 'image/png', $2, 'assessment', $3)", [sha(photo), photo.length, user]);
  await owner.end();
  mkdirSync(path.join(paths().files, sha(photo).slice(0, 2)), { recursive: true });
  writeFileSync(path.join(paths().files, sha(photo).slice(0, 2), sha(photo)), photo);

  // A concurrent upload not committed in the snapshot and a private staging file must stay outside it.
  writeFileSync(path.join(paths().files,"later-upload"),"not committed yet");
  const first = await backup(config, secrets);
  rmSync(path.join(paths().files,"later-upload"));
  const sourceFile=path.join(paths().files,sha(photo).slice(0,2),sha(photo));
  writeFileSync(sourceFile,"other bytes");
  try { await expect(backup(config,secrets)).rejects.toThrow(/damaged|complete/); }
  finally { writeFileSync(sourceFile,photo); }
  await verifyBackup(first.folder);
  const second = await backup(config, secrets); // at once: the same second
  expect(second.folder).not.toBe(first.folder);
  expect(first.manifest.files.entries).toEqual([{ path: `${sha(photo).slice(0, 2)}/${sha(photo)}`, bytes: photo.length, sha256: sha(photo) }]);
  expect(first.manifest.migrations).toBeGreaterThan(20);
  expect(readdirSync(paths().backups).some((name) => name.endsWith(".partial"))).toBe(false); // nothing half-made is left
  expect(readFileSync(path.join(first.folder, "database.dump")).includes(Buffer.from(secrets.appPassword))).toBe(false);

  // an existing backup is never written into: the same target is refused and the first backup is untouched
  const before = readFileSync(path.join(first.folder, "manifest.json"), "utf8");
  await expect(backup(config, secrets, undefined, first.folder)).rejects.toThrow(/already exists/);
  expect(readFileSync(path.join(first.folder, "manifest.json"), "utf8")).toBe(before);
  await verifyBackup(first.folder);
  // two at the same moment: one is told another is running; neither mixes with the other
  const both = await Promise.allSettled([backup(config, secrets), backup(config, secrets)]);
  expect(both.some((result) => result.status === "fulfilled")).toBe(true);
  for (const result of both) if (result.status === "rejected") expect(String(result.reason)).toContain("Another maintenance task");

  // J08: a file replaced by other bytes of the SAME length is caught; so is an extra file, and a path that leaves the backup
  const copy = mkdtempSync(path.join(os.tmpdir(), "am-copy-"));
  cpSync(first.folder, copy, { recursive: true });
  const stored = path.join(copy, "files", sha(photo).slice(0, 2), sha(photo));
  writeFileSync(stored, "PHOTO BYTES");
  await expect(verifyBackup(copy)).rejects.toThrow(/missing or damaged/);
  writeFileSync(stored, photo);
  writeFileSync(path.join(copy, "files", "extra.bin"), "x");
  await expect(verifyBackup(copy)).rejects.toThrow(/does not list/);
  rmSync(path.join(copy, "files", "extra.bin"));
  const manifest = JSON.parse(readFileSync(path.join(copy, "manifest.json"), "utf8"));
  writeFileSync(path.join(copy, "manifest.json"), JSON.stringify({ ...manifest, files: { ...manifest.files, entries: [{ ...manifest.files.entries[0], path: "../../outside" }] } }));
  await expect(verifyBackup(copy)).rejects.toThrow(/outside the backup/);
  writeFileSync(path.join(copy, "manifest.json"), JSON.stringify({ madeAt: "x", database: "y", dump: manifest.dump, files: { count: 1, bytes: 11 } }));
  await expect(verifyBackup(copy)).rejects.toThrow(/earlier version/);
  rmSync(copy, { recursive: true, force: true });
}, 180_000);

test("J01 and J06: restore never touches a host that has a database, and a restore that fails leaves nothing behind", async () => {
  const secrets = loadSecrets();
  const good = (await backup(config, secrets)).folder;
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  const databases = async () => (await admin.query("select datname from pg_database where datname like '%host%' or datname like 'asset%' order by 1")).rows.map((row) => row.datname);
  const labs = async () => {
    const check = new pg.Client({ connectionString: databaseUrl(APP_ROLE, secrets.appPassword, config) });
    await check.connect();
    const found = (await check.query("select count(*)::int as n from labs")).rows[0].n;
    await check.end();
    return found;
  };

  // J01: this host has a database. It is not inspected for "emptiness" and never dropped: the restore is refused.
  await expect(restore(good, config, secrets)).rejects.toThrow(/already has a database/);
  expect(await labs()).toBe(1);
  // even when the database's tables are not what is expected (the old check would have read that as "empty")
  await admin.query("create database broken_host owner labreport_owner");
  await expect(restore(good, { ...config, database: "broken_host" }, secrets)).rejects.toThrow(/already has a database/);
  expect(await databases()).toContain("broken_host");
  await admin.query("drop database broken_host");

  // A new host: no database of that name, no uploaded files.
  const fresh = { ...config, database: "restored_host" };
  const freshRoot = mkdtempSync(path.join(os.tmpdir(), "am-restore-"));
  // J06: the restore fails after the database part (here, on purpose). Nothing is published and nothing is left.
  await expect(restore(good, fresh, secrets, freshRoot, { afterDatabase: () => { throw new Error("the disk filled up"); } })).rejects.toThrow(/disk filled up/);
  expect(await databases()).toEqual(["asset_management"]); // neither the real name nor the staging name exists
  expect(existsSync(path.join(freshRoot, "files"))).toBe(false);
  expect(readdirSync(freshRoot).filter((name) => name.startsWith("files.restoring"))).toEqual([]);
  expect(existsSync(paths(freshRoot).lock)).toBe(false); // and the lock was released

  // a backup whose database refers to a file that is not in it is not complete, and is not restored
  const incomplete = mkdtempSync(path.join(os.tmpdir(), "am-incomplete-"));
  cpSync(good, incomplete, { recursive: true });
  rmSync(path.join(incomplete, "files"), { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(incomplete, "manifest.json"), "utf8"));
  writeFileSync(path.join(incomplete, "manifest.json"), JSON.stringify({ ...manifest, files: { count: 0, bytes: 0, entries: [] } }));
  await expect(restore(incomplete, fresh, secrets, freshRoot)).rejects.toThrow(/refers to an uploaded file that is not in the backup/);
  expect(await databases()).toEqual(["asset_management"]);
  rmSync(incomplete, { recursive: true, force: true });

  // The whole backup, into the new host: database and files arrive together.
  const restored = await restore(good, fresh, secrets, freshRoot);
  expect(restored.files.count).toBe(1);
  const check = new pg.Client({ connectionString: databaseUrl(APP_ROLE, secrets.appPassword, fresh) });
  await check.connect();
  expect((await check.query("select name from labs where code = 'BK1'")).rows[0].name).toBe("Backup Lab");
  await expect(check.query("create table sneaky (id int)")).rejects.toThrow(); // the application's role is still limited
  await check.end();
  const file = restored.files.entries[0]!;
  expect(readFileSync(path.join(freshRoot, "files", ...file.path.split("/")), "utf8")).toBe("photo bytes");
  // and a second restore into it is refused: it now has a database
  await expect(restore(good, fresh, secrets, freshRoot)).rejects.toThrow(/already has a database/);
  await admin.query("drop database restored_host with (force)"); // the test's own throwaway database
  await admin.end();
  rmSync(freshRoot, { recursive: true, force: true });
}, 240_000);

test("L05: a maintenance lock that is already there is never taken over, whoever it says made it", async () => {
  const secrets = loadSecrets();
  // Left behind by a task that was killed: it names a process that no longer exists.
  writeFileSync(paths().lock, JSON.stringify({ pid: 999999, what: "a backup", since: "2026-01-01T00:00:00Z" }));
  await expect(backup(config, secrets)).rejects.toThrow(/Another maintenance task is running.*a backup.*delete .*maintenance\.lock/s);
  expect(() => maintenanceLock(undefined, "a test")).toThrow(/Another maintenance task/);
  expect(JSON.parse(readFileSync(paths().lock, "utf8")).pid).toBe(999999); // untouched
  rmSync(paths().lock); // a person, having checked that nothing is running
  const release = maintenanceLock(undefined, "a test");
  release();
  expect(existsSync(paths().lock)).toBe(false);
  expect(paths().lock.startsWith(paths().secretsDir)).toBe(true)
  // N04: a lock taken by the installer is adopted only by the step that was given its token
  writeFileSync(paths().lock, JSON.stringify({ what: "an update by the installer", token: "installer-12345" }));
  expect(() => maintenanceLock(undefined, "set-up", "installer-99999")).toThrow(/not the one this update was given/);
  expect(() => maintenanceLock(undefined, "a backup")).toThrow(/Another maintenance task/);
  const adopted = maintenanceLock(undefined, "an update of the host", "installer-12345");
  expect(existsSync(paths().lock)).toBe(true);
  adopted();
  expect(existsSync(paths().lock)).toBe(true); // P03: lent, not given. Its creator removes it when its own work is over.
  rmSync(paths().lock);
  expect(() => maintenanceLock(undefined, "set-up", "installer-12345")).toThrow(/not the one this update was given/); // no file: nothing to adopt
});

test("L04: a backup or restore removes only what it created itself", async () => {
  const secrets = loadSecrets();
  startServer(config);
  // Someone else's half-made backup is at the place a new backup would use while it is being written.
  const target = path.join(dir, "elsewhere", "my-backup");
  mkdirSync(`${target}.partial`, { recursive: true });
  writeFileSync(path.join(`${target}.partial`, "theirs.txt"), "not ours");
  await expect(backup(config, secrets, undefined, target)).rejects.toThrow();
  expect(readFileSync(path.join(`${target}.partial`, "theirs.txt"), "utf8")).toBe("not ours"); // still there
  expect(existsSync(target)).toBe(false);

  // Things that merely look like staging pieces, from before: a database and a folder with the old fixed names.
  const good = (await backup(config, secrets)).folder;
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  await admin.query("create database stage_host_restoring owner labreport_owner");
  const freshRoot = mkdtempSync(path.join(os.tmpdir(), "am-stage-"));
  mkdirSync(path.join(freshRoot, "files.restoring"));
  writeFileSync(path.join(freshRoot, "files.restoring", "keep.bin"), "keep");
  const fresh = { ...config, database: "stage_host" };
  // a restore that is refused part-way, and one that is refused at once for a bad backup
  await expect(restore(good, fresh, secrets, freshRoot, { afterDatabase: () => { throw new Error("stopped on purpose"); } })).rejects.toThrow(/stopped on purpose/);
  await expect(restore(path.join(dir, "no-such-backup"), fresh, secrets, freshRoot)).rejects.toThrow(/not a backup/);
  const left = (await admin.query("select datname from pg_database where datname like 'stage_host%' order by 1")).rows.map((row) => row.datname);
  expect(left).toEqual(["stage_host_restoring"]); // theirs is untouched; ours (a unique name) is gone
  expect(readFileSync(path.join(freshRoot, "files.restoring", "keep.bin"), "utf8")).toBe("keep");
  expect(readdirSync(freshRoot).filter((name) => name.startsWith("files.restoring-"))).toEqual([]);
  await admin.query("drop database stage_host_restoring"); // the test's own
  await admin.end();
  rmSync(freshRoot, { recursive: true, force: true });
}, 240_000);

test("L02: a brand-new host set up to receive a backup has the roles the restore needs, and takes the backup", async () => {
  const secrets = loadSecrets();
  startServer(config);
  const good = (await backup(config, secrets)).folder;
  stopServer();
  // A second, separate host: its own folder, its own cluster, its own passwords.
  const second = mkdtempSync(path.join(os.tmpdir(), "am-second-"));
  process.env.AM_DATA_DIR = second;
  try {
    const made = await init({ ports: { database: secondDatabase, app: secondApp }, forRestore: true });
    expect(made.created).toBe(true);
    const theirs = loadSecrets();
    expect(theirs.ownerPassword).not.toBe(secrets.ownerPassword);
    startServer(made.config);
    try {
      const admin = new pg.Client({ connectionString: databaseUrl("postgres", theirs.superPassword, made.config, "postgres") });
      await admin.connect();
      expect((await admin.query("select rolname from pg_roles where rolname like 'labreport_%' order by 1")).rows.map((row) => row.rolname)).toEqual(["labreport_app", "labreport_owner"]);
      expect((await admin.query("select count(*)::int as n from pg_database where datname = $1", [made.config.database])).rows[0].n).toBe(0); // no database yet: the restore makes it
      await admin.end();
      const restored = await restore(good, made.config, theirs);
      expect(restored.files.count).toBe(1);
      const app = new pg.Client({ connectionString: databaseUrl(APP_ROLE, theirs.appPassword, made.config) });
      await app.connect();
      expect((await app.query("select name from labs where code = 'BK1'")).rows[0].name).toBe("Backup Lab");
      await app.end();
      // and ordinary set-up afterwards brings it up to date without complaint
      expect((await init()).created).toBe(false);
    } finally {
      stopServer();
    }
  } finally {
    process.env.AM_DATA_DIR = dir;
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(second, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}, 300_000);

