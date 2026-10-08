/**
 * Backups of a host: the database and the uploaded files, together, in one folder that is never written twice.
 *
 * Taking a backup
 *   The backup is written into a new folder with a unique name, under a ".partial" name while it is being
 *   made, and only given its real name once it is complete and has been checked. An existing backup is never
 *   opened for writing, so a backup that fails cannot damage an earlier one.
 *   pg_dump gives a consistent picture of the database at one moment while the application keeps running.
 *   Uploaded files are only ever added, never changed, so copying them after the dump can include a file
 *   the dump does not mention yet, never the other way round.
 *   The manifest lists every file with its size and SHA-256.
 *
 * Restoring
 *   A backup is restored only into a host that has NO database and NO uploaded files (a new host set up with
 *   "init --for-restore"). Nothing that exists is ever dropped, replaced or merged into.
 *   The database is restored under a staging name in one transaction, the files into a staging folder; every
 *   file the database refers to is checked to be present and intact; only then are both given their real
 *   names. If anything fails, the staging pieces are removed and the host is as it was: empty.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, cpSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { paths, programs, writeJson, type HostConfig } from "./config";
import { APP_ROLE, databaseUrl, OWNER_ROLE } from "./database";
import type { AdminSecrets } from "./secrets";

export type BackupFile = { path: string; bytes: number; sha256: string };
export type Manifest = { version: 2; madeAt: string; database: string; dump: { file: string; bytes: number; sha256: string }; files: { count: number; bytes: number; entries: BackupFile[] }; migrations: number };

const bin = (name: string) => path.join(programs().pgBin, `${name}.exe`);

/** A file's SHA-256, read as a stream: a large dump is never held in memory. */
export function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
  });
}

/** Every file under a folder, as paths relative to it with forward slashes. Links are refused. */
function listFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (entry.isSymbolicLink()) throw new Error("The uploaded files contain a link, which is not backed up or restored.");
    if (entry.isFile()) found.push(path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
  }
  return found.sort();
}

/** A path from a manifest, resolved inside the backup's files folder. Anything that would leave it is refused. */
function insideFiles(folder: string, relative: string): string {
  if (!relative || path.isAbsolute(relative) || relative.includes("\\") || relative.split("/").some((part) => part === ".." || part === "." || part === "")) throw new Error("The backup's list of files names a path outside the backup.");
  const base = path.resolve(folder, "files");
  const full = path.resolve(base, relative);
  if (!full.startsWith(base + path.sep)) throw new Error("The backup's list of files names a path outside the backup.");
  return full;
}

/**
 * Only one backup or restore runs on a host at a time. The lock is a file created exclusively; it names the
 * process that holds it, and a lock left by a process that no longer exists is taken over.
 */
export function maintenanceLock(root: string | undefined, what: string): () => void {
  const file = paths(root).lock;
  mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = openSync(file, "wx");
      closeSync(handle);
      writeJson(file, { pid: process.pid, what, since: new Date().toISOString() });
      return () => rmSync(file, { force: true });
    } catch {
      let holder: { pid?: number; what?: string } = {};
      try {
        holder = JSON.parse(readFileSync(file, "utf8")) as { pid?: number; what?: string };
      } catch {
        // just created by someone else and not written yet: it is held
      }
      let alive = true;
      if (typeof holder.pid === "number") {
        try {
          process.kill(holder.pid, 0);
        } catch {
          alive = false;
        }
      }
      if (alive) throw new Error(`Another maintenance task is running on this host (${holder.what ?? "starting"}). Wait for it to finish.`);
      rmSync(file, { force: true });
    }
  }
  throw new Error("The maintenance lock could not be taken.");
}

/** Takes a backup into a NEW folder: `<data>/backups/<time>-<random>` or, if given, `target`, which must not exist. */
export async function backup(config: HostConfig, secrets: AdminSecrets, root?: string, target?: string): Promise<{ folder: string; manifest: Manifest }> {
  const where = paths(root);
  const release = maintenanceLock(root, "a backup");
  let partial: string | null = null;
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
    const folder = path.resolve(target ?? path.join(where.backups, `${stamp}-${randomBytes(4).toString("hex")}`));
    if (existsSync(folder)) throw new Error(`${folder} already exists. A backup is always made in a new folder, so an earlier backup is never written over.`);
    mkdirSync(path.dirname(folder), { recursive: true });
    partial = `${folder}.partial`;
    mkdirSync(partial); // not recursive: fails if another backup is being written to the same place
    const dump = path.join(partial, "database.dump");
    // The password goes in the environment of this one child process, never on its command line.
    execFileSync(bin("pg_dump"), ["-h", "127.0.0.1", "-p", String(config.ports.database), "-U", OWNER_ROLE, "-d", config.database, "-F", "c", "-f", dump], { env: { ...process.env, PGPASSWORD: secrets.ownerPassword }, stdio: "ignore", windowsHide: true });
    if (existsSync(where.files)) cpSync(where.files, path.join(partial, "files"), { recursive: true, errorOnExist: true, force: false });
    const entries: BackupFile[] = [];
    for (const relative of listFiles(path.join(partial, "files"))) {
      const full = path.join(partial, "files", relative);
      entries.push({ path: relative, bytes: statSync(full).size, sha256: await sha256(full) });
    }
    const owner = new pg.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config) });
    await owner.connect();
    let migrations: number;
    try {
      migrations = Number((await owner.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n);
    } finally {
      await owner.end();
    }
    const manifest: Manifest = {
      version: 2, madeAt: new Date().toISOString(), database: config.database,
      dump: { file: "database.dump", bytes: statSync(dump).size, sha256: await sha256(dump) },
      files: { count: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0), entries }, migrations,
    };
    writeJson(path.join(partial, "manifest.json"), manifest);
    await verifyBackup(partial);
    renameSync(partial, folder); // published only now, whole and checked
    partial = null;
    return { folder, manifest };
  } finally {
    if (partial) rmSync(partial, { recursive: true, force: true });
    release();
  }
}

/** Checks that a backup folder is whole: the dump and every single file are the ones the manifest describes, and nothing else is there. */
export async function verifyBackup(folder: string): Promise<Manifest> {
  const manifestFile = path.join(folder, "manifest.json");
  if (!existsSync(manifestFile)) throw new Error("This folder is not a backup: it has no manifest.");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as Manifest;
  if (manifest.version !== 2 || !Array.isArray(manifest.files?.entries)) throw new Error("This backup was made by an earlier version and does not list its files one by one, so it cannot be checked. It has not been restored.");
  const dump = path.join(folder, "database.dump");
  if (manifest.dump.file !== "database.dump" || !existsSync(dump) || statSync(dump).size !== manifest.dump.bytes || (await sha256(dump)) !== manifest.dump.sha256) throw new Error("The backup's database file is missing or is not the one that was backed up.");
  for (const entry of manifest.files.entries) {
    const full = insideFiles(folder, entry.path);
    if (!existsSync(full) || statSync(full).size !== entry.bytes || (await sha256(full)) !== entry.sha256) throw new Error(`A backed-up file is missing or damaged: ${entry.path}.`);
  }
  const present = listFiles(path.join(folder, "files"));
  if (present.length !== manifest.files.entries.length) throw new Error("The backup holds files that its manifest does not list.");
  return manifest;
}

const STAGING = "_restoring";

/**
 * Restores a backup into a host that has no database and no uploaded files. See the top of this file.
 * `afterDatabase` is for tests: it runs once the staging database is restored, before the files are copied.
 */
export async function restore(folder: string, config: HostConfig, secrets: AdminSecrets, root?: string, hooks: { afterDatabase?: () => void } = {}): Promise<Manifest> {
  const where = paths(root);
  const release = maintenanceLock(root, "a restore");
  const staging = `${config.database}${STAGING}`;
  const stagedFiles = `${where.files}.restoring`;
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  let connected = false;
  let promotedDatabase = false;
  try {
    const manifest = await verifyBackup(folder);
    await admin.connect();
    connected = true;
    // The destination must not exist. Any failure to find that out is a refusal, never taken as "it is empty".
    const exists = await admin.query("select 1 from pg_database where datname = $1", [config.database]);
    if (exists.rowCount) throw new Error("This host already has a database. A backup is only restored into a new host that has none: set one up with \"init --for-restore\" and restore into that. Nothing here was changed.");
    if (listFiles(where.files).length > 0) throw new Error("This host already has uploaded files. A backup is only restored into a new host that has none. Nothing here was changed.");
    // Pieces left by an earlier restore that did not finish are ours (they carry the staging name) and are cleared.
    await admin.query(`drop database if exists ${staging} with (force)`);
    rmSync(stagedFiles, { recursive: true, force: true });

    await admin.query(`create database ${staging} owner ${OWNER_ROLE}`);
    await admin.query(`revoke all on database ${staging} from public`);
    // One transaction: the staging database ends up either complete or empty, never half restored.
    execFileSync(bin("pg_restore"), ["-h", "127.0.0.1", "-p", String(config.ports.database), "-U", OWNER_ROLE, "-d", staging, "--single-transaction", "--no-owner", "--exit-on-error", path.join(folder, "database.dump")], { env: { ...process.env, PGPASSWORD: secrets.ownerPassword }, stdio: "ignore", windowsHide: true });
    hooks.afterDatabase?.();

    if (existsSync(path.join(folder, "files"))) cpSync(path.join(folder, "files"), stagedFiles, { recursive: true, errorOnExist: true, force: false });
    else mkdirSync(stagedFiles, { recursive: true });
    // The copy is checked against the manifest, and every file the restored database refers to must be among them, intact.
    for (const entry of manifest.files.entries) {
      const full = path.join(stagedFiles, ...entry.path.split("/"));
      if (!existsSync(full) || statSync(full).size !== entry.bytes || (await sha256(full)) !== entry.sha256) throw new Error(`A file was not copied intact: ${entry.path}.`);
    }
    const staged = new pg.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config, staging) });
    await staged.connect();
    try {
      const applied = Number((await staged.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n);
      if (applied !== manifest.migrations) throw new Error("The restored database is not at the version the backup says it was.");
      const referenced = (await staged.query("select sha256, size from files")).rows as { sha256: string; size: number }[];
      for (const file of referenced) {
        const full = path.join(stagedFiles, file.sha256.slice(0, 2), file.sha256);
        if (!existsSync(full) || statSync(full).size !== file.size || (await sha256(full)) !== file.sha256) throw new Error("The backup's database refers to an uploaded file that is not in the backup, or is damaged there. The backup is not complete, so it was not restored.");
      }
    } finally {
      await staged.end();
    }

    // Promotion: both pieces take their real names. The destination was checked not to exist, and the lock has been held throughout.
    await admin.query(`alter database ${staging} rename to ${config.database}`);
    promotedDatabase = true;
    await admin.query(`grant connect on database ${config.database} to ${APP_ROLE}`);
    rmSync(where.files, { recursive: true, force: true }); // an empty folder, checked above
    renameSync(stagedFiles, where.files);
    return manifest;
  } catch (error) {
    // Back to how the host was: empty. Only the staging pieces, which this restore made, are removed.
    if (connected && !promotedDatabase) await admin.query(`drop database if exists ${staging} with (force)`).catch(() => undefined);
    if (!promotedDatabase) rmSync(stagedFiles, { recursive: true, force: true });
    if (promotedDatabase) throw new Error(`The database was restored, but its uploaded files could not be put in place (${(error as Error).message}). They are intact in ${stagedFiles}: move that folder to ${where.files} before starting the application.`);
    throw error;
  } finally {
    if (connected) await admin.end().catch(() => undefined);
    release();
  }
}
