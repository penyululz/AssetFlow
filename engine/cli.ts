/**
 * The engine behind the AssetFlow window: its own database and the application, on this computer only.
 * Started and stopped by the desktop program (desktop/standalone.mjs); a person never needs to run it by hand.
 *
 *   standalone                  starts everything and runs until told to stop (see standalone.ts)
 *   standalone-backup <folder>  a backup of the records and uploaded files into a new folder, while it runs
 *   standalone-check-backup <folder>  rehearse a restore in a temporary, separate database
 *   standalone-restore <folder> puts a backup in place of the records, while it is closed
 *
 * Nothing here needs an administrator, prints a password, or passes one on a command line.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { format } from "node:util";
import { secretStore } from "./platform";
import { restrictFolder, verifyAllRestricted, verifyRestricted } from "./acl";
import { maintenanceLock } from "./backup";
import { DEFAULT_PORTS, paths, programs, readSettings, requireRealFolder, writeSettings, type Settings } from "./config";
import { APP_ROLE, databaseUrl, ensureRoles, initCluster, prepareDatabase, startServer, stopServer } from "./database";
import { recoverInterruptedRestore } from "./recovery";
import { createSecrets, loadAppSecrets, loadSecrets } from "./secrets";
import { serviceLog } from "./service-log";

export type InitOptions = {
  ports?: Partial<Settings["ports"]>;
  /** A data folder that will receive a backup: everything is made except the database itself, which the restore creates. */
  forRestore?: boolean;
  /** Leaves the database running for the caller, instead of stopping it only for it to be started again. */
  keepRunning?: boolean;
};

/**
 * Makes the data folder ready: its folders, its settings, its own passwords, its own database cluster, and
 * the database brought up to date. Everything it creates is new and belongs to this folder alone. Safe to
 * run again: what exists is kept, and a database that is already running is left running.
 */
export async function init(options: InitOptions = {}): Promise<{ config: Settings; created: boolean }> {
  const where = paths();
  requireRealFolder(where.root);
  requireRealFolder(where.configDir);
  requireRealFolder(where.secretsDir);
  mkdirSync(where.secretsDir, { recursive: true }); // where the lock lives
  mkdirSync(where.configDir, { recursive: true });
  // Before anything is written into them: this account, SYSTEM and Administrators only (threat model T-F1).
  const guarded = [where.secretsDir, where.configDir];
  const before = verifyAllRestricted(guarded);
  const open = guarded.filter((_, index) => !before[index]!.ok);
  for (const folder of open) restrictFolder(folder);
  for (const [index, check] of (open.length ? verifyAllRestricted(open) : []).entries())
    if (!check.ok) throw new Error(`The folder ${open[index]} could not be limited to this account, SYSTEM and Administrators${check.extra.length ? ` (also open to ${check.extra.join(", ")})` : ""}. Nothing was written into it.`);
  // Never at the same time as a backup, a restore or another start. Taken first, before anything is changed.
  const release = maintenanceLock(undefined, "set-up");
  try {
    for (const folder of [where.configDir, where.stateDir, where.pgdata, where.backups, where.logs]) mkdirSync(folder, { recursive: true });
    let config = readSettings();
    if (!config) {
      config = { id: randomBytes(3).toString("hex"), ports: { ...DEFAULT_PORTS, ...options.ports }, database: "asset_management" };
      writeSettings(config);
    }
    createSecrets();
    const secrets = loadSecrets();
    let created = false;
    try {
      created = config.server ? false : initCluster(secrets);
      const startedHere = startServer(config);
      let ready = false;
      try {
        await recoverInterruptedRestore(config, secrets);
        mkdirSync(where.files, { recursive: true });
        // The roles are needed by every data folder, including one that will receive a backup; only the database itself waits for the restore.
        await ensureRoles(config, secrets);
        if (!options.forRestore) await prepareDatabase(config, secrets);
        ready = true;
      } finally {
        if (startedHere && !(ready && options.keepRunning)) stopServer(); // one that was already running is left running
      }
    } finally {
      rmSync(where.bootstrapDir, { recursive: true, force: true }); // held the one-time password file while the cluster was made
    }
    return { config, created };
  } finally {
    release();
  }
}

/** One private file per hosted child. Even a crash leaves only DPAPI ciphertext on Windows. */
export function appConnection(url: string, hosted: boolean, folder: string) {
  if (!hosted) return { env: { DATABASE_URL: url }, dispose: () => {} };
  requireRealFolder(folder);
  if (!verifyRestricted(folder).ok) throw new Error("Application credentials require a private folder.");
  const file = path.join(folder, "connection-" + randomBytes(16).toString("hex") + ".sealed");
  secretStore().seal(file, url);
  return { env: { DATABASE_URL_FILE:file }, dispose: () => rmSync(file, { force:true }) };
}

/**
 * The application, bound to this computer only, with its one credential taken from the protected store. `host` is
 * what a shared workspace adds (engine/host.ts): its host.json, and the port named there.
 */
export function runApp(config: Settings, host: Record<string, string> = {}): ChildProcess {
  const { appPassword } = loadAppSecrets();
  const run = programs();
  const standalone = path.join(run.app, "server.js");
  const args = existsSync(standalone) ? [standalone] : [run.next, "start", "-H", "127.0.0.1", "-p", String(config.ports.app)];
  const env: NodeJS.ProcessEnv = { ...process.env, ...host };
  const keys = Object.keys(env).filter(key => /^DATABASE_URL(?:_FILE)?$/i.test(key));
  if (keys.length > 1) throw new Error("Cannot set both DATABASE_URL and DATABASE_URL_FILE.");
  for (const key of keys) delete env[key];
  const connection = appConnection(databaseUrl(APP_ROLE, appPassword, config), !!host.AM_HOST_CONFIG, paths().configDir);
  const service = process.env.AF_SERVICE_STDIN === "1";
  try {
    const child = spawn(run.node, args, {
      cwd: run.app,
      // The engine owns stdin, including private control requests.
      stdio: ["ignore", service ? "ignore" : "inherit", service ? "pipe" : "inherit"],
      windowsHide: true,
      env: { ...env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", ...connection.env,
        LR3_FILES_DIR: paths().files, PORT: host.PORT ?? String(config.ports.app), HOSTNAME: "127.0.0.1" },
    });
    child.stderr?.on("data", serviceLog(paths().logs));
    child.once("close", () => {
      try { connection.dispose(); }
      catch { console.error("Could not remove the private application connection file."); }
    });
    return child;
  } catch (error) {
    connection.dispose();
    throw error;
  }
}

import { runExtraCommand } from "./edition";
async function main(command: string | undefined) {
  if (process.env.AF_SERVICE_STDIN==="1") {
    const log = serviceLog(paths().logs);
    console.log = console.error = (...words: unknown[]) => log(`[${new Date().toISOString()}] ${format(...words)}\n`);
  }
  if (command === "standalone" || command?.startsWith("standalone-")) {
    delete process.env.AM_CONFIG_DIR;
    delete process.env.AM_HOST_FILES;
  }
  // Loaded when asked for, because standalone.ts uses this file.
  const standalone = await import("./standalone");
  if (command === "standalone") await standalone.runStandalone();
  else if (command === "standalone-backup") {
    if (!process.argv[3]) throw new Error("Say which new folder the backup should go into.");
    const made = await standalone.standaloneBackup(process.argv[3]);
    console.log(`Backup made in ${made.folder}: database ${made.manifest.dump.bytes} bytes, ${made.manifest.files.count} uploaded files.`);
  } else if (command === "standalone-check-backup") {
    if (!process.argv[3]) throw new Error("Say which backup folder to check.");
    const result = await standalone.standaloneCheckBackup(process.argv[3]);
    console.log(`Recovery check passed for the backup made at ${result.madeAt}. Sites: ${result.sites}. Items: ${result.items}. Upload records: ${result.uploads}. Files checked: ${result.files} (${result.bytes} bytes). Your records were not changed.`);
  } else if(command==="standalone-recent"){
    console.log(JSON.stringify(await standalone.standaloneRecent()));
  } else if(command==="standalone-review"){
    if(!process.argv[3]) throw Error("Choose a backup first.");
    console.log(JSON.stringify(await standalone.standaloneReview(process.argv[3])));
  } else if (command === "standalone-restore") {
    if (!process.argv[3]) throw new Error("Say which backup folder to restore.");
    let confirmation="";
    process.stdin.setEncoding("utf8");
    for await(const chunk of process.stdin){confirmation+=chunk;if(confirmation.length>2048) throw Error("Confirmation too long.");}
    if(!confirmation) throw Error("Rehearse first and confirm the workspace name.");
    const done = await standalone.standaloneRestore(process.argv[3],JSON.parse(confirmation));
    console.log(`Restored the backup made at ${done.madeAt}.${done.keptDatabase ? ` What was here before is kept as the database ${done.keptDatabase}${done.keptFiles ? ` and the folder ${done.keptFiles}` : ""}.` : ""}`);
  } else if (command === "standalone-unlock") {
    if (!process.argv[3] || !process.argv[4]) throw new Error("Say which locked backup file to unlock, and which new folder to unlock it into.");
    // The password comes on the input, never on the command line, where other programs could read it.
    let password = "";
    for await (const chunk of process.stdin) password += String(chunk);
    const done = await standalone.standaloneUnlock(process.argv[3], process.argv[4], password.replace(/\r?\n$/, ""));
    console.log(`Unlocked ${done.files} files into ${process.argv[4]}, a backup made at ${done.manifest.madeAt}.`);
  } else {
    if (await runExtraCommand(command)) return;
    console.error("Usage: standalone | standalone-backup <folder> | standalone-check-backup <folder> | standalone-review <folder> | standalone-restore <folder> | standalone-unlock <file> <folder>");
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).replace(/\.(ts|mjs)$/, "") === import.meta.filename.replace(/\.(ts|mjs)$/, "")) {
  main(process.argv[2]).catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
