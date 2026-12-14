/**
 * The engine behind the AssetFlow window: its own database and the application, on this computer only.
 * Started and stopped by the desktop program (desktop/standalone.mjs); a person never needs to run it by hand.
 *
 *   standalone                  starts everything and runs until told to stop (see standalone.ts)
 *   standalone-backup <folder>  a backup of the records and uploaded files into a new folder, while it runs
 *   standalone-restore <folder> puts a backup in place of the records, while it is closed
 *
 * Nothing here needs an administrator, prints a password, or passes one on a command line.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { maintenanceLock } from "./backup";
import { DEFAULT_PORTS, paths, programs, readSettings, requireRealFolder, writeSettings, type Settings } from "./config";
import { APP_ROLE, databaseUrl, ensureRoles, initCluster, prepareDatabase, startServer, stopServer } from "./database";
import { createSecrets, loadAdminSecrets, loadAppSecrets } from "./secrets";

export type InitOptions = {
  ports?: Partial<Settings["ports"]>;
  /** A data folder that will receive a backup: everything is made except the database itself, which the restore creates. */
  forRestore?: boolean;
};

/**
 * Makes the data folder ready: its folders, its settings, its own passwords, its own database cluster, and
 * the database brought up to date. Everything it creates is new and belongs to this folder alone. Safe to
 * run again: what exists is kept, and a database that is already running is left running.
 */
export async function init(options: InitOptions = {}): Promise<{ config: Settings; created: boolean }> {
  const where = paths();
  requireRealFolder(where.root);
  mkdirSync(where.secretsDir, { recursive: true }); // where the lock lives
  // Never at the same time as a backup, a restore or another start. Taken first, before anything is changed.
  const release = maintenanceLock(undefined, "set-up");
  try {
    for (const folder of [where.configDir, where.stateDir, where.pgdata, where.files, where.backups, where.logs]) mkdirSync(folder, { recursive: true });
    let config = readSettings();
    if (!config) {
      config = { id: randomBytes(3).toString("hex"), ports: { ...DEFAULT_PORTS, ...options.ports }, database: "asset_management" };
      writeSettings(config);
    }
    createSecrets();
    const secrets = { ...loadAdminSecrets(), ...loadAppSecrets() };
    let created = false;
    try {
      created = initCluster(secrets);
      const startedHere = startServer(config);
      try {
        // The roles are needed by every data folder, including one that will receive a backup; only the database itself waits for the restore.
        await ensureRoles(config, secrets);
        if (!options.forRestore) await prepareDatabase(config, secrets);
      } finally {
        if (startedHere) stopServer(); // one that was already running is left running
      }
    } finally {
      rmSync(where.bootstrapDir, { recursive: true, force: true }); // held the one-time password file while the cluster was made
    }
    return { config, created };
  } finally {
    release();
  }
}

/** The application, bound to this computer only, with its one credential taken from the protected store. */
export function runApp(config: Settings): ChildProcess {
  const { appPassword } = loadAppSecrets();
  const run = programs();
  const standalone = path.join(run.app, "server.js");
  const args = existsSync(standalone) ? [standalone] : [run.next, "start", "-H", "127.0.0.1", "-p", String(config.ports.app)];
  return spawn(run.node, args, {
    cwd: run.app,
    // Its output goes where ours goes. Its input is nobody's: whoever started us may be talking to us on ours.
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
    env: { ...process.env, AM_REQUIRE_LOGIN: "0", NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", DATABASE_URL: databaseUrl(APP_ROLE, appPassword, config), LR3_FILES_DIR: paths().files, PORT: String(config.ports.app), HOSTNAME: "127.0.0.1" },
  });
}

async function main(command: string | undefined) {
  // Loaded when asked for, because standalone.ts uses this file.
  const standalone = await import("./standalone");
  if (command === "standalone") await standalone.runStandalone();
  else if (command === "standalone-backup") {
    if (!process.argv[3]) throw new Error("Say which new folder the backup should go into.");
    const made = await standalone.standaloneBackup(process.argv[3]);
    console.log(`Backup made in ${made.folder}: database ${made.manifest.dump.bytes} bytes, ${made.manifest.files.count} uploaded files.`);
  } else if (command === "standalone-restore") {
    if (!process.argv[3]) throw new Error("Say which backup folder to restore.");
    const done = await standalone.standaloneRestore(process.argv[3]);
    console.log(`Restored the backup made at ${done.madeAt}.${done.keptDatabase ? ` What was here before is kept as the database ${done.keptDatabase}${done.keptFiles ? ` and the folder ${done.keptFiles}` : ""}.` : ""}`);
  } else if (command === "standalone-unlock") {
    if (!process.argv[3] || !process.argv[4]) throw new Error("Say which locked backup file to unlock, and which new folder to unlock it into.");
    // The password comes on the input, never on the command line, where other programs could read it.
    let password = "";
    for await (const chunk of process.stdin) password += String(chunk);
    const done = await standalone.standaloneUnlock(process.argv[3], process.argv[4], password.replace(/\r?\n$/, ""));
    console.log(`Unlocked ${done.files} files into ${process.argv[4]}, a backup made at ${done.manifest.madeAt}.`);
  } else {
    console.log("Usage: standalone | standalone-backup <folder> | standalone-restore <folder> | standalone-unlock <file> <folder>");
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).replace(/\.(ts|mjs)$/, "") === import.meta.filename.replace(/\.(ts|mjs)$/, "")) {
  main(process.argv[2]).catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
