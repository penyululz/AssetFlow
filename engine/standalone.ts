/**
 * AssetFlow as one program on one computer, for one person at a time.
 *
 * Nothing here needs an administrator, a Windows service, a firewall rule or a certificate. When the program
 * is opened it starts its own database and the application, both listening on this computer only; when it is
 * closed it stops them. The records are kept in the person's own profile (%LOCALAPPDATA%\AssetManagement),
 * which Windows already keeps to that person.
 *
 *   standalone                 starts everything, prints "READY <address>" when it can be opened, and
 *                              runs until told to stop: the line "stop" on its input, or its input closing
 *                              (which is what happens if the window that started it goes away for any reason).
 *   standalone-backup <folder> a backup of the records and uploaded files into a new folder, while it runs.
 *   standalone-restore <folder> puts a backup in place of the records. What was there is kept beside it,
 *                              under another name, and is put back if the restore does not succeed.
 *   standalone-unlock <file> <folder> unlocks a backup copy downloaded from Google Drive into a new folder,
 *                              with the backup password read from its input. The folder can then be restored.
 *
 * While it runs, `standalone` also makes the daily automatic backup (auto-backup.ts).
 *
 * Other people do not connect to it. They are given what it exports: the week's report and the lists, as
 * Excel or PDF.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { unpackBackup } from "../lib/server/backup-pack";
import { startAutoBackups } from "./auto-backup";
import { backup, restore, verifyBackup } from "./backup";
import { init, runApp } from "./cli";
import { paths, readSettings, writeSettings, type Settings } from "./config";
import { databaseUrl, isRunning, startServer, stopServer } from "./database";
import { appReady } from "./readiness";
import { loadAdminSecrets } from "./secrets";

/** The standalone data folder: AM_DATA_DIR if it is set, otherwise the person's own local application data. */
export function useStandaloneFolder(): string {
  process.env.AM_DATA_DIR ??= path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "AssetManagement");
  mkdirSync(process.env.AM_DATA_DIR, { recursive: true });
  return process.env.AM_DATA_DIR;
}

/** A port on this computer that nothing is using right now. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });

/**
 * Makes the data folder ready and the database current, on ports that are free now. Safe on every start: it
 * is also how a newer version brings an older one's records up to date.
 */
const isFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });

/**
 * Removes the maintenance lock if the program that took it is gone. On a host shared by services and
 * installers a lock is never taken over by a program; here there is one person and one program (the window
 * itself refuses to be opened twice), so a lock whose owner no longer exists can only be a leftover of a
 * start that was cut short, and leaving it would shut the person out of their own records.
 */
export function clearLeftoverLock() {
  const file = paths().lock;
  if (!existsSync(file)) return;
  let owner: number | null = null;
  try {
    owner = Number((JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown }).pid) || null;
  } catch {
    owner = null;
  }
  if (owner) {
    try {
      process.kill(owner, 0); // does not stop it: only asks whether it exists
      return; // it does: a backup or another start is really running
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") return; // it exists, and is not ours to judge
    }
  }
  rmSync(file, { force: true });
}

export async function prepare(): Promise<Settings> {
  useStandaloneFolder();
  clearLeftoverLock();
  // A database left running by a start that was cut short (a power cut, the program killed) is stopped first,
  // properly, so this start has it to itself.
  if (existsSync(path.join(paths().pgdata, "PG_VERSION")) && isRunning()) stopServer();
  // The ports used last time are used again if they are still free, so the application keeps its address from
  // one day to the next (the window remembers unsaved work by it). Otherwise, ones that are free now.
  const existing = readSettings();
  const keep = async (port: number | undefined) => (port && (await isFree(port)) ? port : freePort());
  const ports = { database: await keep(existing?.ports.database), app: await keep(existing?.ports.app) };
  if (existing) writeSettings({ ...existing, ports });
  const { config } = await init({ ports });
  return config;
}

export async function runStandalone() {
  const say = (line: string) => process.stdout.write(`${line}\n`);
  say("STATUS Preparing the records");
  const config = await prepare();
  say("STATUS Starting the database");
  startServer(config);
  say("STATUS Starting AssetFlow");
  const app = runApp(config);
  let stopping = false;
  let stopBackups = () => undefined as void;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    stopBackups();
    app.kill();
    try {
      stopServer();
    } finally {
      process.exit(code);
    }
  };
  app.on("exit", () => {
    if (!stopping) {
      say("FAILED The application stopped by itself. See the log in the data folder.");
      stop(1);
    }
  });
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (text: string) => {
    if (text.split(/\r?\n/).some((line) => line.trim() === "stop")) stop();
  });
  process.stdin.on("end", () => stop()); // whoever started this has gone
  process.on("SIGINT", () => stop());
  process.on("SIGTERM", () => stop());

  const end = Date.now() + 180_000;
  while (!(await appReady(config.ports.app))) {
    if (stopping) return;
    if (Date.now() > end) {
      say("FAILED AssetFlow did not start within three minutes.");
      return stop(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  say(`READY http://127.0.0.1:${config.ports.app}`);
  const backupsDir = process.env.AM_BACKUPS_DIR ?? path.join(os.homedir(), "Documents", "Asset Management backups");
  stopBackups = startAutoBackups({ backupsDir, makeBackup: (folder) => backup(config, loadAdminSecrets(), undefined, folder) });
}

const need = (): Settings => {
  useStandaloneFolder();
  const config = readSettings();
  if (!config) throw new Error("AssetFlow has not been started on this computer yet, so there is nothing here.");
  return config;
};

/** Unlocks a backup copy from Google Drive into the new `folder`, and checks it as a restore would. */
export async function standaloneUnlock(file: string, folder: string, password: string) {
  const done = await unpackBackup(file, folder, password);
  try {
    return { ...done, manifest: await verifyBackup(folder) };
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

/** A backup into `folder`, which must not exist yet. AssetFlow must be open (its database running). */
export async function standaloneBackup(folder: string) {
  const config = need();
  if (!isRunning()) throw new Error("Open AssetFlow first: a backup is taken while it is running.");
  return backup(config, loadAdminSecrets(), undefined, folder);
}

/**
 * Puts a backup in place of the records. AssetFlow must be closed.
 * The records and uploaded files that were there are kept under another name (given back in the result), and
 * are put back exactly as they were if anything goes wrong.
 */
export async function standaloneRestore(folder: string): Promise<{ madeAt: string; keptDatabase: string | null; keptFiles: string | null }> {
  const config = need();
  await verifyBackup(folder); // a damaged backup is refused before anything is touched
  if (isRunning()) throw new Error("Close AssetFlow first: a backup is restored while it is closed.");
  const secrets = loadAdminSecrets();
  const where = paths();
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const asideDatabase = `${config.database}_before_${stamp}`;
  const asideFiles = `${where.files}.before-${stamp}`;
  const admin = async <T>(work: (client: pg.Client) => Promise<T>) => {
    const client = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  };
  startServer(config);
  let movedDatabase = false;
  let movedFiles = false;
  try {
    movedDatabase = await admin(async (client) => {
      if ((await client.query("select 1 from pg_database where datname = $1", [config.database])).rowCount === 0) return false;
      await client.query(`alter database "${config.database}" rename to "${asideDatabase}"`);
      return true;
    });
    if (existsSync(where.files)) {
      renameSync(where.files, asideFiles);
      movedFiles = true;
    }
    const manifest = await restore(folder, config, secrets);
    return { madeAt: manifest.madeAt, keptDatabase: movedDatabase ? asideDatabase : null, keptFiles: movedFiles ? asideFiles : null };
  } catch (error) {
    // Back to exactly what was there.
    await admin(async (client) => {
      if (!movedDatabase) return;
      await client.query(`drop database if exists "${config.database}"`);
      await client.query(`alter database "${asideDatabase}" rename to "${config.database}"`);
    }).catch(() => undefined);
    if (movedFiles && !existsSync(where.files)) renameSync(asideFiles, where.files);
    throw error;
  } finally {
    stopServer();
  }
}
