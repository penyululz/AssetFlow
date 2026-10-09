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
import { closeSync, cpSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
 * Only one backup, restore or set-up runs on a host at a time. The lock is a file created exclusively, in the
 * administrators-only folder.
 *
 * A lock that is already there is NEVER taken over, whatever it says about who made it: deciding that its
 * owner has gone and removing it cannot be done safely by two programs at once. If a task was killed and left
 * its lock behind, a person removes the file, having checked that nothing is running.
 */
/**
 * `handedOver` is the token of a lock that the installer (or uninstaller) created before it stopped the
 * host's services, and is lending to this step. The step may go ahead only if the file names exactly that
 * token. The lock stays its creator's: this step never removes it, so the creator keeps it until its own
 * work is over. No token, a wrong token or no file: refused.
 */
export function maintenanceLock(root: string | undefined, what: string, handedOver?: string): () => void {
  const file = paths(root).lock;
  mkdirSync(path.dirname(file), { recursive: true });
  if (handedOver) {
    let token: unknown;
    try {
      token = (JSON.parse(readFileSync(file, "utf8")) as { token?: unknown }).token;
    } catch {
      token = undefined;
    }
    if (token !== handedOver) throw new Error("The maintenance lock is not the one this update was given. Nothing was changed.");
    return () => undefined; // its creator removes it
  }
  let handle: number;
  try {
    handle = openSync(file, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    let holder = "";
    try {
      holder = (JSON.parse(readFileSync(file, "utf8")) as { what?: string; since?: string }).what ?? "";
    } catch {
      // being written, or not readable: it is still held
    }
    throw new Error(`Another maintenance task is running on this host${holder ? ` (${holder})` : ""}. Wait for it to finish. If you are sure none is running (it was interrupted), delete ${file} and try again.`);
  }
  try {
    writeFileSync(handle, JSON.stringify({ pid: process.pid, what, since: new Date().toISOString() }));
  } catch (error) {
    closeSync(handle);
    rmSync(file, { force: true });
    throw error;
  }
  closeSync(handle);
  return () => rmSync(file, { force: true });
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
    const candidate = `${folder}.partial`;
    mkdirSync(candidate); // not recursive: if it is already there it belongs to someone else, and is left exactly as it is
    partial = candidate; // ours from here on, and only from here on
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
    try {
      if (partial) rmSync(partial, { recursive: true, force: true });
    } finally {
      release(); // whatever happened to the tidying up
    }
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


/**
 * Restores a backup into a host that has no database and no uploaded files. See the top of this file.
 * `afterDatabase` is for tests: it runs once the staging database is restored, before the files are copied.
 */
export async function restore(folder: string, config: HostConfig, secrets: AdminSecrets, root?: string, hooks: { afterDatabase?: () => void } = {}): Promise<Manifest> {
  const where = paths(root);
  const release = maintenanceLock(root, "a restore");
  // Names nobody else has: this restore removes what it made under them, and nothing it merely found.
  // The database's staging name does not depend on the real name's length, so it is always a valid identifier.
  const unique = randomBytes(8).toString("hex");
  const staging = `am_restore_${unique}`;
  const stagedFiles = `${where.files}.restoring-${unique}`;
  let createdDatabase = false;
  let createdFiles = false;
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
    await admin.query(`create database ${staging} owner ${OWNER_ROLE}`); // fails if the name exists: then it is not ours
    createdDatabase = true;
    await admin.query(`revoke all on database ${staging} from public`);
    // One transaction: the staging database ends up either complete or empty, never half restored.
    execFileSync(bin("pg_restore"), ["-h", "127.0.0.1", "-p", String(config.ports.database), "-U", OWNER_ROLE, "-d", staging, "--single-transaction", "--no-owner", "--exit-on-error", path.join(folder, "database.dump")], { env: { ...process.env, PGPASSWORD: secrets.ownerPassword }, stdio: "ignore", windowsHide: true });
    hooks.afterDatabase?.();

    mkdirSync(stagedFiles); // created exclusively before anything is copied into it, so a copy that fails half way is known to be ours
    createdFiles = true;
    if (existsSync(path.join(folder, "files"))) cpSync(path.join(folder, "files"), stagedFiles, { recursive: true, errorOnExist: true, force: false });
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
    // Back to how the host was. Only the pieces THIS restore created are removed; the reason for the failure is
    // what is reported, even if tidying up fails too.
    if (connected && createdDatabase && !promotedDatabase) await admin.query(`drop database ${staging} with (force)`).catch(() => undefined);
    if (createdFiles && !promotedDatabase) {
      try {
        rmSync(stagedFiles, { recursive: true, force: true });
      } catch {
        // left in place under its unique name; it is not mistaken for anything else
      }
    }
    if (promotedDatabase) throw new Error(`The database was restored, but its uploaded files could not be put in place (${(error as Error).message}). They are intact in ${stagedFiles}: move that folder to ${where.files} before starting the application.`);
    throw error;
  } finally {
    if (connected) await admin.end().catch(() => undefined);
    release();
  }
}
