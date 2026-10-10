/**
 * The host's command line. Used by the installer, by the Windows services and by an administrator.
 *
 *   install [--name <name>] [--no-discovery] [--for-restore]
 *                      sets this computer up as a host: data folder, permissions, database, services, firewall.
 *                      Needs an administrator window. Safe to run again (it is how an update is applied).
 *   uninstall          stops and removes the services and firewall rules. The data folder is kept.
 *   init ...           the set-up of the data folder alone, without services (same options as install)
 *   run-app            the application, as its service runs it
 *   run-gateway        the HTTPS front door with network watching and advertising, as its service runs it
 *   run-all            everything in this window, without services (trying a host out)
 *   status             the addresses this host can be reached at
 *   export-cert <file> the public certificate other devices need in order to trust this host
 *   backup [folder]    a backup of the database and the uploaded files, into a new folder
 *   restore <folder>   restores a backup into a new host set up with --for-restore
 *
 *   standalone         everything as one program for one person on this computer, with no services (standalone.ts)
 *   standalone-backup <folder> / standalone-restore <folder>
 *
 * Nothing here prints a password, and none is ever passed on a command line.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ADMIN_ONLY, restrictFolder, SID, type Grant, type Right } from "./acl";
import { backup, maintenanceLock, restore } from "./backup";
import { computerName, DEFAULT_PORTS, paths, programs, readConfig, requireRealFolder, tidyHostName, writeConfig, type HostConfig } from "./config";
import { APP_ROLE, databaseUrl, ensureRoles, initCluster, prepareDatabase, startServer, stopServer } from "./database";
import { runGateway, type Status } from "./discovery";
import { addressesOf, lanAddresses, writeCaddyfile } from "./proxy";
import { answering } from "./readiness";
import { createSecrets, loadAdminSecrets, loadAppSecrets } from "./secrets";
import { firewallCommands, firewallRemoveCommands, clearRepairState, readRepairState, removeService, SERVICE_IDS, servicesToStart, serviceState, writeRepairState, startService, stopService, writeServiceFiles } from "./services";

const flag = (name: string) => process.argv.includes(name);
const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const need = (): HostConfig => {
  const config = readConfig();
  if (!config) throw new Error("This host has not been set up. Run: install");
  return config;
};

/** Who may do what in each part of the data folder. Administrators and the system have full control everywhere. */
export function folderPlan(root?: string): { folder: string; grants: Grant[] }[] {
  const where = paths(root);
  const also = (...grants: Grant[]) => [...ADMIN_ONLY, ...grants];
  const app = SID.localService; // the application and the gateway
  const database = SID.networkService;
  return [
    { folder: where.root, grants: also({ sid: app, right: "ReadAndExecute" }, { sid: database, right: "ReadAndExecute" }) },
    { folder: where.secretsDir, grants: ADMIN_ONLY },
    { folder: where.backups, grants: ADMIN_ONLY },
    { folder: where.configDir, grants: also({ sid: app, right: "ReadAndExecute" }) },
    { folder: where.stateDir, grants: also({ sid: app, right: "Modify" }) },
    { folder: where.publicDir, grants: also({ sid: app, right: "Modify" }, { sid: SID.users, right: "ReadAndExecute" }) },
    { folder: where.pgdata, grants: also({ sid: database, right: "FullControl" }) },
    { folder: where.files, grants: also({ sid: app, right: "Modify" }) },
    { folder: where.caddy, grants: also({ sid: app, right: "Modify" }) },
    { folder: where.logs, grants: also({ sid: app, right: "Modify" }, { sid: database, right: "Modify" }) },
    { folder: where.services, grants: also({ sid: app, right: "ReadAndExecute" }, { sid: database, right: "ReadAndExecute" }) },
  ];
}

export type InitOptions = {
  name?: string;
  discovery?: boolean;
  ports?: Partial<HostConfig["ports"]>;
  /** A host that will receive a backup: everything is set up except the database itself, which the restore creates. */
  forRestore?: boolean;
  /**
   * "enforce" (the default, and the only mode for a real host) sets and verifies every folder's permissions
   * before anything is written. "test" is for automated tests in a temporary folder, where restricting the
   * folder to administrators would lock the test itself out; `extra` is granted on top of the plan.
   */
  permissions?: { mode: "enforce" } | { mode: "test"; extra: Grant[] } | { mode: "none-for-tests" };
};

/** First-time set-up of the data folder. Everything it creates is new: its own database cluster, passwords and certificate authority. */
/** Takes the host's maintenance lock, or adopts the one the installer took and handed on by its token. */
function lockHost(what: string, handedOver?: string) {
  const where = paths();
  requireRealFolder(where.root);
  mkdirSync(where.secretsDir, { recursive: true }); // where the lock lives
  // A step started by the installer finds the token of the installer's lock in its environment.
  return maintenanceLock(undefined, what, handedOver ?? (process.env.AM_LOCK_TOKEN || undefined));
}

export async function init(options: InitOptions = {}) {
  const permissions = options.permissions ?? { mode: "enforce" };
  // Set-up never runs at the same time as a backup, a restore or another set-up. Taken first, before anything is changed.
  const release = lockHost("set-up");
  try {
    return await initLocked(options, permissions);
  } finally {
    release();
  }
}

async function initLocked(options: InitOptions, permissions: NonNullable<InitOptions["permissions"]>) {
  const where = paths();
  // Sets one part of the data folder to its normal policy (plus, in tests, the test's own account).
  // The data folder itself is never reset downwards: each part inside it is protected on its own, and resetting
  // from the top would open the protected parts to the top's wider readers until their own turn came.
  const plan = folderPlan();
  const apply = (folder: string, more: Grant[] = []) => {
    const grants = [...plan.find((entry) => entry.folder === folder)!.grants, ...more.filter((grant) => !plan.find((entry) => entry.folder === folder)!.grants.some((have) => have.sid === grant.sid))];
    if (permissions.mode === "enforce") restrictFolder(folder, grants, SID.administrators, folder !== where.root);
    else if (permissions.mode === "test") restrictFolder(folder, [...grants, ...permissions.extra.filter((grant) => !grants.some((have) => have.sid === grant.sid))], null, folder !== where.root);
  };
  // 1. Folders, with their permissions set and verified BEFORE anything goes into them.
  for (const { folder } of plan) {
    mkdirSync(folder, { recursive: true });
    apply(folder);
  }
  // 2. Settings.
  let config = readConfig();
  if (!config) {
    config = { hostId: randomBytes(3).toString("hex"), name: tidyHostName(options.name ?? "assets"), advertisedName: null, ports: { ...DEFAULT_PORTS, ...options.ports }, database: "asset_management", discovery: options.discovery ?? true };
    writeConfig(config);
  }
  // 3. Passwords, into folders that are already restricted.
  createSecrets();
  const secrets = { ...loadAdminSecrets(), ...loadAppSecrets() };
  // 4. The database.
  // PostgreSQL refuses to run with administrator rights, so initdb and pg_ctl start it WITHOUT them: as the
  // person running set-up, minus the Administrators group. That person is named in no folder's policy, so
  // for the length of this step only, they are given what the database programs need: the database folder,
  // the logs, and a short-lived folder holding the one-time password file. Never the credentials or backups.
  // The normal policies are put back afterwards whatever happens, and a failure to do so fails the set-up.
  const person = permissions.mode === "enforce" ? currentUserSid() : null;
  const during: [string, Right][] = person ? [[where.root, "ReadAndExecute"], [where.pgdata, "FullControl"], [where.logs, "Modify"]] : [];
  mkdirSync(where.bootstrapDir, { recursive: true });
  let created = false;
  let failure: unknown = null;
  try {
    if (permissions.mode === "enforce") restrictFolder(where.bootstrapDir, [...ADMIN_ONLY, ...(person && !ADMIN_ONLY.some((grant) => grant.sid === person) ? [{ sid: person, right: "ReadAndExecute" as Right }] : [])]);
    else if (permissions.mode === "test") restrictFolder(where.bootstrapDir, [...ADMIN_ONLY, ...permissions.extra], null);
    for (const [folder, right] of during) apply(folder, [{ sid: person!, right }]);
    created = initCluster(secrets);
    const startedHere = startServer(config);
    try {
      // The roles are needed by every host, including one that will receive a backup; only the database itself waits for the restore.
      await ensureRoles(config, secrets);
      if (!options.forRestore) await prepareDatabase(config, secrets);
    } finally {
      if (startedHere) stopServer(); // a database that was already running (the service) is left running
    }
  } catch (error) {
    failure = error;
  }
  // Taking the temporary access away again. Every step is tried whatever happened to the others: the most
  // sensitive first (the database folder), the data folder last. If any of them cannot be done and verified,
  // set-up fails and says exactly which, even if everything else succeeded.
  const undone: string[] = [];
  const attempt = (what: string, work: () => void) => {
    try {
      work();
    } catch (error) {
      undone.push(`${what}: ${(error as Error).message}`);
    }
  };
  for (const [folder] of [...during].reverse()) attempt(`restoring the permissions of ${folder}`, () => apply(folder));
  if (permissions.mode === "enforce") attempt(`closing ${where.bootstrapDir}`, () => restrictFolder(where.bootstrapDir, ADMIN_ONLY));
  attempt(`removing ${where.bootstrapDir}`, () => rmSync(where.bootstrapDir, { recursive: true, force: true }));
  if (undone.length) {
    throw new Error(`Set-up could not take back the temporary access it gave while creating the database, so this host must NOT be used until that is repaired. ${undone.join(" | ")}${failure ? ` (Set-up had also failed: ${(failure as Error).message})` : ""} Run set-up again as an administrator.`);
  }
  if (failure) throw failure;
  writeCaddyfile(config);
  return { config, created };
}

/** The application, bound to this computer only, with its one credential taken from the protected store. */
export function runApp(config = need()): ChildProcess {
  const { appPassword } = loadAppSecrets();
  const run = programs();
  return spawn(run.node, [run.next, "start", "-H", "127.0.0.1", "-p", String(config.ports.app)], {
    cwd: run.app,
    // Its output goes where ours goes. Its input is nobody's: whoever started us may be talking to us on ours.
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
    env: { ...process.env, NODE_ENV: "production", DATABASE_URL: databaseUrl(APP_ROLE, appPassword, config), LR3_FILES_DIR: paths().files, PORT: String(config.ports.app), HOSTNAME: "127.0.0.1" },
  });
}

function printStatus(config: HostConfig) {
  const file = paths().status;
  const status = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Status) : null;
  const addresses = status?.addresses ?? addressesOf(config);
  console.log(`On this computer:        ${addresses.local}`);
  console.log(`On the network, by name: ${addresses.named}${status?.advertised ? "" : "   (not being advertised at the moment)"}`);
  console.log(`By this computer's name: ${addresses.byName}`);
  for (const url of addresses.byAddress) console.log(`By address:              ${url}`);
  if (addresses.byAddress.length === 0) console.log("By address:              none: this computer is not connected to a network");
  if (status?.note) console.log(status.note);
}

const elevated = () => {
  try {
    execFileSync("net.exe", ["session"], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
};
const currentUserSid = () => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"], { encoding: "utf8", windowsHide: true }).trim();
const powershell = (command: string) => {
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", windowsHide: true });
  } catch (error) {
    const said = `${(error as { stderr?: string }).stderr ?? ""}`.trim().split(/\r?\n/)[0] ?? "";
    throw new Error(`A Windows Firewall rule could not be set. Windows said: ${said || "nothing"}. The database and services are in place; run set-up again once this is sorted out.`);
  }
};
const tryRun = (command: string[]) => {
  try {
    execFileSync(command[0]!, command.slice(1), { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
};

/** Stops every service of the host that exists, last-started first, and confirms each has stopped. Nothing else is changed. */
function stopServices() {
  for (const id of [...SERVICE_IDS].reverse()) stopService(id);
}

/**
 * Sets this computer up as a host, or brings a host up to date. Run by a person, as an administrator.
 *
 * One maintenance lock is held from before the first service is stopped until after the last one is started,
 * so a backup, a restore, another update or an uninstall can never overlap with any part of it.
 * `--lock-token` adopts the lock the installer took before it stopped the services. `--was-running` names
 * the services that were running before the installer stopped them: on an update only those are started
 * again, so a service that had been stopped on purpose stays stopped.
 */
/** Phases of a repair record from which set-up may carry on by itself: the programs on this computer are whole. */
const SAFE_TO_SET_UP = ["prepared", "programs-replaced", "setting-up", "starting"];

async function install() {
  if (!elevated()) throw new Error("Setting up a host changes Windows services and the firewall, so it needs an administrator window. Right-click and choose \"Run as administrator\".");
  const update = readConfig() !== null;
  const token = option("--lock-token") || undefined;
  const wasRunning = process.argv.includes("--was-running") ? (option("--was-running") ?? "").split(",").filter(Boolean) : null;
  const release = lockHost(update ? "an update of the host" : "set-up of the host", token);
  try {
    // The running services are stopped, and confirmed stopped, BEFORE anything of theirs is touched. If one
    // will not stop, nothing has been changed and the update goes no further.
    const running = SERVICE_IDS.filter((id) => serviceState(id) === "running");
    // Whether this host's services were all in place before this began. If one was not (the host was removed,
    // or was never completely set up), "what was running" says nothing about what should run now.
    const registered = SERVICE_IDS.every((id) => serviceState(id) !== "absent");
    // What an earlier failed update or recovery wrote down as meant to be running. Read before anything is
    // stopped; if it cannot be understood, set-up stops here.
    const repair = readRepairState();
    // Work that stopped while programs were being taken away or replaced is finished by the installer, which
    // puts the programs right first. Set-up on its own does not migrate or start anything on a mixture.
    if (repair && !SAFE_TO_SET_UP.includes(repair.phase) && !token && !process.env.AM_LOCK_TOKEN) {
      throw new Error(`An earlier update or removal stopped part-way through this host's programs (${repair.phase}), so they may be incomplete. Run the Asset Management installer again: it replaces them and then finishes this set-up. Nothing was changed.`);
    }
    const marker = path.join(paths().configDir, "set-up-complete");
    const before = wasRunning ?? (update && running.length > 0 ? [...running] : null);
    // What is meant to be running when this is over, written down BEFORE anything is stopped or changed, so a
    // failure at any later point (permissions, the database, the services, the firewall) cannot lose it.
    if (update && !repair && !flag("--for-restore")) {
      writeRepairState({ wasRunning: servicesToStart({ completedBefore: registered && existsSync(marker), wasRunning: before }), failed: [], phase: "setting-up", what: "set-up of the host" });
    }
    stopServices();
    const { config, created } = await initLocked({ name: option("--name"), discovery: !flag("--no-discovery"), forRestore: flag("--for-restore") }, { mode: "enforce" });
    const files = writeServiceFiles(config);
    for (const wrapper of files.wrappers) {
      if (serviceState(wrapper.id) === "absent") execFileSync(wrapper.exe, ["install"], { stdio: "ignore", windowsHide: true });
      if (serviceState(wrapper.id) === "absent") throw new Error(`The service ${wrapper.id} could not be installed. Nothing was started.`);
    }
    for (const command of firewallRemoveCommands()) powershell(command);
    for (const command of firewallCommands(config)) powershell(command);
    if (flag("--for-restore")) {
      startService(SERVICE_IDS[0]); // the database only: the application waits until a backup has been restored
      console.log("This host is ready to receive a backup. Run: restore <folder>, then: install");
      return;
    }
    // A new host starts everything. An update starts what was running before it began.
    // A host that has never been completely set up (a new one, or one whose earlier set-up failed part-way) starts everything.
    const started = servicesToStart({ completedBefore: !created && update && registered && existsSync(marker), wasRunning: before, repair: repair?.wasRunning ?? null });
    try {
      for (const id of started) startService(id);
      // Windows calls a service running as soon as its program has been started. Set-up is only complete once
      // each one actually does its job.
      await answering(config, started, loadAppSecrets().appPassword);
    } catch (error) {
      // What was meant to be running is written down, so the next repair does not take its lead from whatever is.
      writeRepairState({ wasRunning: started, failed: [], phase: "starting", what: "set-up of the host", note: (error as Error).message.split("\n")[0] });
      throw error;
    }
    writeFileSync(marker, new Date().toISOString());
    clearRepairState(); // only now: every service that was meant to run has been started and found working
    console.log(created ? "This computer is now an Asset Management host." : "This host has been updated.");
    printStatus(config);
  } finally {
    release();
  }
}

/** Removes the services and firewall rules. Needs nothing but Windows itself, so it also works on a damaged installation. */
function uninstall() {
  if (!elevated()) throw new Error("Removing the services needs an administrator window.");
  const release = lockHost("removal of the host's services", option("--lock-token") || undefined);
  try {
    if (process.env.AM_UPDATE_PHASE === "old-programs") {
      // Asked for by the uninstaller of a version that is being replaced, inside an update whose installer
      // holds the lock (checked just above: without its token this would have been refused). Only the
      // programs are being replaced, so the services and firewall rules stay. They must already be stopped.
      if (!process.env.AM_LOCK_TOKEN) throw new Error("This is not part of an update that holds this host's maintenance lock.");
      const running = SERVICE_IDS.filter((id) => !["absent", "stopped"].includes(serviceState(id)));
      if (running.length) throw new Error(`These services are not stopped: ${running.join(", ")}. Nothing was changed.`);
      console.log("Part of an update: the services and firewall rules are kept.");
      return;
    }
    stopServices();
    for (const id of [...SERVICE_IDS].reverse()) removeService(id, path.join(paths().services, `${id}.exe`));
    for (const command of firewallRemoveCommands()) powershell(command);
    // The host is no longer set up: the next set-up starts every service, whatever was running before.
    rmSync(path.join(paths().configDir, "set-up-complete"), { force: true });
    clearRepairState(); // nothing is meant to be running any more
    // What the launcher reads to know this computer is a host. Without it the launcher offers set-up again,
    // not a button that opens a host that is no longer there. The certificate stays: it is this host's own.
    rmSync(paths().publicInfo, { force: true });
    rmSync(paths().status, { force: true });
  } finally {
    release();
  }
  if (process.env.AM_UPDATE_PHASE === "old-programs") return;
  console.log(`The services and firewall rules have been removed. This host's data is kept in ${paths().root}.`);
}
async function main(command: string | undefined) {
  if (command === "install") await install();
  else if (command === "uninstall") uninstall();
  else if (command === "stop-services") {
    if (!elevated()) throw new Error("Stopping the services needs an administrator window.");
    const release = lockHost("stopping the host's services");
    try {
      stopServices();
    } finally {
      release();
    }
    console.log("The host's services are stopped.");
  }
  else if (command === "init") {
    const { config, created } = await init({ name: option("--name"), discovery: !flag("--no-discovery"), forRestore: flag("--for-restore") });
    console.log(created ? "A new host has been set up." : "This host was already set up; its database is up to date.");
    console.log(`Computer: ${computerName()}. Data folder: ${paths().root}`);
    printStatus(config);
  } else if (command === "run-app") {
    const child = runApp();
    child.on("exit", (code) => process.exit(code ?? 1));
  } else if (command === "run-gateway") {
    const gateway = await runGateway();
    const stop = () => void gateway.stop().then(() => process.exit(0));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } else if (command === "run-all") {
    const config = need();
    // For trying a host out from a development folder. A real host is run by its Windows services, whose accounts
    // are the only ones allowed into its database folder once set-up has finished.
    if (SERVICE_IDS.some((id) => serviceState(id) !== "absent")) throw new Error("This computer has the Asset Management services installed. Start and stop the host with them (Services, or the launcher), not with run-all.");
    const startedHere = startServer(config);
    const app = runApp(config);
    const gateway = await runGateway();
    printStatus(config);
    const stop = async () => {
      await gateway.stop();
      app.kill();
      if (startedHere) stopServer();
      process.exit(0);
    };
    process.on("SIGINT", () => void stop());
    process.on("SIGTERM", () => void stop());
  } else if (command === "status") {
    printStatus(need());
  } else if (command === "export-cert") {
    const target = process.argv[3];
    if (!target) throw new Error("Say where to put the certificate, for example: export-cert C:\\Users\\Public\\asset-management-ca.crt");
    if (!existsSync(paths().rootCert)) throw new Error("The certificate authority has not been created yet. It is created the first time the gateway starts.");
    copyFileSync(paths().rootCert, target);
    console.log(`The public certificate of this host's authority is in ${target}. It holds no secret. Give it to the devices that will use this host.`);
  } else if (command === "standalone") {
    // One program on one computer: see standalone.ts. (Loaded here, when asked for, because it uses this file.)
    await (await import("./standalone")).runStandalone();
  } else if (command === "standalone-backup") {
    if (!process.argv[3]) throw new Error("Say which new folder the backup should go into.");
    const made = await (await import("./standalone")).standaloneBackup(process.argv[3]);
    console.log(`Backup made in ${made.folder}: database ${made.manifest.dump.bytes} bytes, ${made.manifest.files.count} uploaded files.`);
  } else if (command === "standalone-restore") {
    if (!process.argv[3]) throw new Error("Say which backup folder to restore.");
    const done = await (await import("./standalone")).standaloneRestore(process.argv[3]);
    console.log(`Restored the backup made at ${done.madeAt}.${done.keptDatabase ? ` What was here before is kept as the database ${done.keptDatabase}${done.keptFiles ? ` and the folder ${done.keptFiles}` : ""}.` : ""}`);
  } else if (command === "backup") {
    const config = need();
    const made = await backup(config, loadAdminSecrets(), undefined, process.argv[3]);
    console.log(`Backup made in ${made.folder}: database ${made.manifest.dump.bytes} bytes, ${made.manifest.files.count} uploaded files.`);
  } else if (command === "restore") {
    const folder = process.argv[3];
    if (!folder) throw new Error("Say which backup folder to restore.");
    const manifest = await restore(folder, need(), loadAdminSecrets());
    console.log(`Restored the backup made at ${manifest.madeAt}. Now run: install`);
  } else {
    console.log("Usage: install | uninstall | init | run-app | run-gateway | run-all | status | export-cert <file> | backup [folder] | restore <folder>");
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).replace(/\.(ts|mjs)$/, "") === import.meta.filename.replace(/\.(ts|mjs)$/, "")) {
  main(process.argv[2]).catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
export { lanAddresses };
