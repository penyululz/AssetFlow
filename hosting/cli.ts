/**
 * The host's command line. Used by the installer, by the Windows services and by an administrator.
 *
 *   init [--name <name>] [--no-acl] [--no-discovery]   first-time set-up of the data folder (safe to run again)
 *   run-app            the application, as its service runs it
 *   run-discovery      network watching and advertising, as its service runs it
 *   run-all            everything in this window, without services (trying a host out; tests)
 *   status             the addresses this host can be reached at
 *   export-cert <file> the certificate other devices need in order to trust this host
 *   backup [folder]    a backup of the database and the uploaded files
 *   restore <folder>   restores a backup into a host that holds no records
 *   services           writes the service files and prints the commands that install them
 *
 * Nothing here prints a password, and none is ever passed on a command line.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { backup, restore } from "./backup";
import { DEFAULT_PORTS, paths, programs, readConfig, tidyHostName, writeConfig, computerName, type HostConfig } from "./config";
import { APP_ROLE, databaseUrl, initCluster, prepareDatabase, runServer, startServer, stopServer } from "./database";
import { runDiscovery, type Status } from "./discovery";
import { addressesOf, lanAddresses, writeCaddyfile } from "./proxy";
import { loadSecrets, newSecret, restrictToAdministrators, saveSecrets } from "./secrets";
import { firewallCommand, writeServiceFiles } from "./services";

const flag = (name: string) => process.argv.includes(name);
const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const need = (): HostConfig => {
  const config = readConfig();
  if (!config) throw new Error("This host has not been set up. Run: init");
  return config;
};

/** First-time set-up. Everything it creates is new: its own database cluster, its own passwords, its own certificate authority. */
export async function init(options: { name?: string; acl?: boolean; discovery?: boolean; ports?: Partial<HostConfig["ports"]> } = {}) {
  const where = paths();
  for (const folder of [where.root, path.dirname(where.config), where.files, where.backups, where.caddy, where.logs]) mkdirSync(folder, { recursive: true });
  let config = readConfig();
  if (!config) {
    config = {
      hostId: randomBytes(3).toString("hex"),
      name: tidyHostName(options.name ?? "assets"),
      advertisedName: null,
      ports: { ...DEFAULT_PORTS, ...options.ports },
      database: "asset_management",
      discovery: options.discovery ?? true,
    };
    writeConfig(config);
  }
  if (!existsSync(where.secrets)) saveSecrets({ superPassword: newSecret(), ownerPassword: newSecret(), appPassword: newSecret() });
  if (options.acl !== false) for (const folder of [path.dirname(where.config), where.caddy]) restrictToAdministrators(folder);
  const secrets = loadSecrets();
  const created = initCluster(secrets);
  if (created && options.acl !== false) restrictToAdministrators(where.pgdata);
  startServer(config);
  try {
    await prepareDatabase(config, secrets);
  } finally {
    stopServer();
  }
  writeCaddyfile(config);
  return { config, created };
}

/** The application, bound to this computer only, with its credentials taken from the protected store. */
export function runApp(config = need()): ChildProcess {
  const secrets = loadSecrets();
  const run = programs();
  return spawn(run.node, [run.next, "start", "-H", "127.0.0.1", "-p", String(config.ports.app)], {
    cwd: run.app,
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, NODE_ENV: "production", DATABASE_URL: databaseUrl(APP_ROLE, secrets.appPassword, config), LR3_FILES_DIR: paths().files, PORT: String(config.ports.app), HOSTNAME: "127.0.0.1" },
  });
}

export function runProxy(): ChildProcess {
  return spawn(programs().caddy, ["run", "--config", paths().caddyfile, "--adapter", "caddyfile"], { stdio: "inherit", windowsHide: true });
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

async function main(command: string | undefined) {
  if (command === "init") {
    const { config, created } = await init({ name: option("--name"), acl: !flag("--no-acl"), discovery: !flag("--no-discovery") });
    console.log(created ? "A new host has been set up." : "This host was already set up; its database is up to date.");
    console.log(`Computer: ${computerName()}. Data folder: ${paths().root}`);
    printStatus(config);
  } else if (command === "run-app") {
    const child = runApp();
    child.on("exit", (code) => process.exit(code ?? 1));
  } else if (command === "run-discovery") {
    await runDiscovery();
  } else if (command === "run-all") {
    const config = need();
    const children = [runServer(config)];
    await new Promise((resolve) => setTimeout(resolve, 2500));
    children.push(runApp(config), runProxy());
    const discovery = await runDiscovery();
    printStatus(config);
    const stop = async () => {
      await discovery.stop();
      for (const child of children.reverse()) child.kill();
      process.exit(0);
    };
    process.on("SIGINT", () => void stop());
    process.on("SIGTERM", () => void stop());
  } else if (command === "status") {
    printStatus(need());
  } else if (command === "export-cert") {
    const target = process.argv[3];
    if (!target) throw new Error("Say where to put the certificate, for example: export-cert C:\\Users\\Public\\asset-management-ca.crt");
    if (!existsSync(paths().rootCert)) throw new Error("The certificate authority has not been created yet. It is created the first time the HTTPS service starts.");
    copyFileSync(paths().rootCert, target);
    console.log(`The public certificate of this host's authority is in ${target}. It holds no secret. Give it to the devices that will use this host.`);
  } else if (command === "backup") {
    const config = need();
    const made = await backup(config, loadSecrets(), undefined, process.argv[3]);
    console.log(`Backup made in ${made.folder}: database ${made.manifest.dump.bytes} bytes, ${made.manifest.files.count} uploaded files.`);
  } else if (command === "restore") {
    const folder = process.argv[3];
    if (!folder) throw new Error("Say which backup folder to restore.");
    const manifest = await restore(folder, need(), loadSecrets());
    console.log(`Restored the backup made at ${manifest.madeAt}.`);
  } else if (command === "services") {
    const config = need();
    const written = writeServiceFiles(config);
    console.log("Service files written. To install and start the services, run these in an administrator PowerShell window, in this order:");
    for (const line of written.install) console.log(`  & ${line}`);
    console.log(`  ${firewallCommand(config)}`);
    console.log("To remove them:");
    for (const line of written.uninstall) console.log(`  & ${line}`);
  } else {
    console.log("Usage: init | run-app | run-discovery | run-all | status | export-cert <file> | backup [folder] | restore <folder> | services");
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
