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
 *   standalone-check-backup <folder> opens a backup in an isolated temporary workspace.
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
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { unpackBackup } from "../lib/server/backup/backup-pack";
import {randomUUID} from "node:crypto";
import { changeJournal, readJournal, inspectCopy } from "./backup-journal";
import { startAutoBackups } from "./auto-backup";
import { backup, maintenanceLock, verifyBackup } from "./backup";
import { init, runApp } from "./cli";
import { paths, readSettings, standaloneDataDir, writeSettings, writeJson, type Settings } from "./config";
import { isRunning, startServer, stopServer } from "./database";
import { appReady } from "./readiness";
import { reviewRecovery, rehearseBackup, replaceWorkspace, type Confirmation } from "./recovery";
import { loadAdminSecrets, loadSecrets } from "./secrets";

/** The standalone data folder: AM_DATA_DIR if it is set, otherwise the person's own local application data. */
export function useStandaloneFolder(): string {
  // A service configuration must never redirect a desktop workspace.
  delete process.env.AM_CONFIG_DIR;
  delete process.env.AM_HOST_FILES;
  process.env.AM_DATA_DIR ??= standaloneDataDir();
  mkdirSync(process.env.AM_DATA_DIR, { recursive: true });
  return process.env.AM_DATA_DIR;
}

/** A port on this computer that nothing is using right now. */
export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });

export const isFree = (port: number) =>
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

/**
 * Makes the data folder ready and the database current, on ports that are free now, and leaves the database running.
 * Safe on every start: it is also how a newer version brings an older one's records up to date.
 */
export async function prepare(): Promise<Settings> {
  useStandaloneFolder();
  clearLeftoverLock();
  if (existsSync(paths().lock)) throw new Error("Another maintenance task is still running. Wait for it to finish before opening AssetFlow.");
  // A database left running by a start that was cut short (a power cut, the program killed) is stopped first,
  // properly, so this start has it to itself.
  if (existsSync(path.join(paths().pgdata, "PG_VERSION")) && isRunning()) stopServer();
  // The ports used last time are used again if they are still free, so the application keeps its address from
  // one day to the next (the window remembers unsaved work by it). Otherwise, ones that are free now.
  const existing = readSettings();
  const keep = async (port: number | undefined) => (port && (await isFree(port)) ? port : freePort());
  const ports = { database: await keep(existing?.ports.database), app: await keep(existing?.ports.app) };
  if (existing) writeSettings({ ...existing, ports });
  const { config } = await init({ ports, keepRunning: true });
  return config;
}

export function markMoved(confirmed:boolean) {
  if (!confirmed) throw Error("Confirm the move before retiring this copy.");
  useStandaloneFolder();
  writeJson(path.join(paths().stateDir,"moved-to-host.json"),{movedAt:new Date().toISOString()});
}

export async function runStandalone() {
  useStandaloneFolder();
  if (existsSync(path.join(paths().stateDir,"moved-to-host.json")))
    throw Error("This copy was moved to a shared host. Open that workspace to avoid separate changes.");
  const say = (line: string) => process.stdout.write(`${line}\n`);
  say("STATUS Preparing the records");
  const config = await prepare();
  say("STATUS Starting the database");
  startServer(config); // usually running already: prepare() leaves it so
  say("STATUS Starting AssetFlow");
  const app = runApp(config);
  let stopping = false;
  let stopBackups = async () => {};
  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    await stopBackups();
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
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  say(`READY http://127.0.0.1:${config.ports.app}`);
  const backupsDir = process.env.AM_BACKUPS_DIR ?? path.join(os.homedir(), "Documents", "Asset Management backups");
  stopBackups = startAutoBackups({ backupsDir, makeBackup: (folder) => backup(config, loadAdminSecrets(), undefined, folder, "automatic") });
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
  const result=await backup(config,loadAdminSecrets(),undefined,folder);
  const checked=await inspectCopy(result.folder);
  changeJournal(j=>{j.copies.push({...checked,id:randomUUID(),folder:result.folder,owned:true,
    state:"local",destination:null,attempts:0,automatic:false});});
  return result;
}

/** A short verified list for the native picker. The browser never receives paths. */
export async function standaloneRecent(){
  need();
  if(existsSync(path.join(paths().configDir,"host.json"))) throw Error("Use the local host console.");
  const result=[];
  for(const c of readJournal().copies.reverse()){
    if(!c.owned || c.localRemoved || c.state==="held") continue;
    try{
      const check=await inspectCopy(c.folder);
      if(check.digest===c.digest) result.push({folder:c.folder,madeAt:c.madeAt,bytes:c.bytes});
    }catch{continue;}
    if(result.length===3) break;
  }
  return result;
}

/** A local folder, including one unlocked from Drive, can be checked even before the first launch. */
export async function standaloneCheckBackup(folder: string) {
  return rehearseBackup(folder, await freePort());
}

/** Keep the original database and uploads together until the replacement is ready. */
export async function standaloneReview(folder:string){
  const config=need();
  if(existsSync(path.join(paths().configDir,"host.json"))) throw Error("Use the local host console.");
  const started=!isRunning() && startServer(config);
  try{
    const result=await reviewRecovery(folder,config,loadSecrets(),await freePort());
    if(result.mode!=="standalone") throw Error("Use the local host console.");
    return result;
  }finally{if(started) stopServer();}
}

export async function standaloneRestore(folder: string,confirmation:Confirmation) {
  const config = need();
  if(existsSync(path.join(paths().configDir,"host.json"))) throw Error("Use the local host console.");
  const release = maintenanceLock(undefined, "a restore");
  try {
    if (isRunning()) throw new Error("Close AssetFlow first: a backup is restored while it is closed.");
    const secrets = loadSecrets();
    if (!startServer(config)) throw new Error("Close AssetFlow before restoring the backup.");
    try {
      return await replaceWorkspace(folder, config, secrets,confirmation,undefined,"standalone");
    } finally {
      stopServer();
    }
  } finally {
    release();
  }
}
