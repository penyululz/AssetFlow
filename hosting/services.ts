/**
 * The three Windows services of a host, described for WinSW.
 *
 *   AssetManagementDatabase  PostgreSQL, on 127.0.0.1 only.            Runs as NetworkService.
 *   AssetManagementApp       the application, on 127.0.0.1 only.        Runs as LocalService.
 *   AssetManagementGateway   the HTTPS front door, kept right as the
 *                            network changes, and advertised.           Runs as LocalService.
 *
 * None runs as the system or as an administrator. PostgreSQL refuses to start with administrator rights, and
 * a program that listens on the network should not have them. Each account can reach only the parts of the
 * data folder it needs (see acl.ts and the table in config.ts); neither can read the database's
 * administrative passwords or the backups.
 *
 * Each service starts with Windows, is restarted if it stops unexpectedly, and writes logs that are rolled
 * over by size. Nothing depends on anyone being signed in or any window being open.
 *
 * Installing a service changes Windows, so it is done by the installer, run as an administrator by a person.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { paths, programs, type HostConfig } from "./config";
import { serverOptions } from "./database";

export type ServiceSpec = { id: string; name: string; description: string; executable: string; args: string[]; account: "LocalService" | "NetworkService"; dependsOn?: string[]; env?: Record<string, string>; stopTimeoutSeconds?: number };

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const arg = (value: string) => (/[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value);

export function serviceSpecs(config: HostConfig, root?: string): ServiceSpec[] {
  const where = paths(root);
  const run = programs();
  const env = { AM_DATA_DIR: where.root, AM_INSTALL_DIR: run.app };
  return [
    {
      id: "AssetManagementDatabase", name: "Asset Management Database", description: "The database of Asset Management. Listens on this computer only.",
      executable: path.join(run.pgBin, "postgres.exe"), args: ["-D", where.pgdata, ...serverOptions(config)], account: "NetworkService", stopTimeoutSeconds: 60,
    },
    {
      id: "AssetManagementApp", name: "Asset Management", description: "The Asset Management application. Listens on this computer only; other devices reach it through the gateway.",
      executable: run.node, args: [run.hostCli, "run-app"], account: "LocalService", dependsOn: ["AssetManagementDatabase"], env,
    },
    {
      id: "AssetManagementGateway", name: "Asset Management Gateway", description: "The HTTPS front door of Asset Management. Keeps it reachable when the network changes and lets devices on the same network find it.",
      executable: run.node, args: [run.hostCli, "run-gateway"], account: "LocalService", env,
    },
  ];
}

/** One service as a WinSW configuration file. */
export function winswXml(spec: ServiceSpec, logs: string): string {
  return `<service>
  <id>${xml(spec.id)}</id>
  <name>${xml(spec.name)}</name>
  <description>${xml(spec.description)}</description>
  <executable>${xml(spec.executable)}</executable>
  <arguments>${xml(spec.args.map(arg).join(" "))}</arguments>
  <startmode>Automatic</startmode>
  <delayedAutoStart>true</delayedAutoStart>
  <!-- A built-in account with no administrator rights and no password. -->
  <serviceaccount>
    <domain>NT AUTHORITY</domain>
    <user>${spec.account}</user>
  </serviceaccount>
${(spec.dependsOn ?? []).map((id) => `  <depend>${xml(id)}</depend>`).join("\n")}
${Object.entries(spec.env ?? {}).map(([name, value]) => `  <env name="${xml(name)}" value="${xml(value)}" />`).join("\n")}
  <!-- Restarted if it stops unexpectedly: after 10 seconds, then 30, then every minute. The count starts again after an hour of running. -->
  <onfailure action="restart" delay="10 sec" />
  <onfailure action="restart" delay="30 sec" />
  <onfailure action="restart" delay="60 sec" />
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>${spec.stopTimeoutSeconds ?? 20} sec</stoptimeout>
  <stopparentprocessfirst>true</stopparentprocessfirst>
  <logpath>${xml(logs)}</logpath>
  <log mode="roll-by-size">
    <sizeThreshold>5120</sizeThreshold>
    <keepFiles>5</keepFiles>
  </log>
</service>
`;
}

export type ServiceFiles = { wrappers: { id: string; exe: string }[]; install: string[][]; start: string[][]; stop: string[][]; uninstall: string[][] };

/**
 * Writes each service's WinSW executable and configuration into the data folder's `services` folder, which
 * must already be restricted so that only administrators can change what is in it.
 * Refuses if a program a service would run is not there: a service that cannot start is not installed.
 */
export function writeServiceFiles(config: HostConfig, root?: string): ServiceFiles {
  const where = paths(root);
  const run = programs();
  if (!existsSync(run.hostCli)) throw new Error("The host runtime has not been built (host/cli.mjs is missing). Run \"npm run build:host\" before creating services.");
  for (const [what, file] of [["Node", run.node], ["PostgreSQL", path.join(run.pgBin, "postgres.exe")], ["the HTTPS proxy", run.caddy], ["the service wrapper", run.winsw], ["the application", run.next]] as const) {
    if (!existsSync(file)) throw new Error(`${what} is missing from this installation (${file}), so the services were not created.`);
  }
  mkdirSync(where.services, { recursive: true });
  mkdirSync(where.logs, { recursive: true });
  const specs = serviceSpecs(config, root);
  const wrappers = specs.map((spec) => {
    // WinSW reads the .xml that has the same name as its own .exe, so each service gets its own copy.
    const exe = path.join(where.services, `${spec.id}.exe`);
    copyFileSync(run.winsw, exe);
    writeFileSync(path.join(where.services, `${spec.id}.xml`), winswXml(spec, where.logs));
    return { id: spec.id, exe };
  });
  const each = (verb: string, list = wrappers) => list.map((wrapper) => [wrapper.exe, verb]);
  const reversed = [...wrappers].reverse();
  return { wrappers, install: each("install"), start: each("start"), stop: each("stop", reversed), uninstall: each("uninstall", reversed) };
}

/**
 * The firewall rules a host needs. They apply whatever Windows calls the network (private, domain or public):
 * a lab's Wi-Fi is very often marked public, and a host that only answers on "private" networks then cannot
 * be reached by anyone, for a reason nobody can see. What protects the host is not the network's label: only
 * HTTPS is offered, every request needs a signed-in account, and the two rules are as narrow as they can be:
 *  - HTTPS in, to the gateway's port;
 *  - mDNS in (UDP 5353), limited to the bundled Node program, so the host can answer "who is <name>.local?".
 * The application and database ports are never opened.
 */
export const FIREWALL_RULES = ["Asset Management HTTPS", "Asset Management Discovery"];
export function firewallCommands(config: HostConfig): string[] {
  const node = programs().node.replace(/'/g, "''");
  return [
    `$ErrorActionPreference = 'Stop'; New-NetFirewallRule -DisplayName '${FIREWALL_RULES[0]}' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${config.ports.https} -Profile Any | Out-Null; exit 0`,
    `$ErrorActionPreference = 'Stop'; New-NetFirewallRule -DisplayName '${FIREWALL_RULES[1]}' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 5353 -Program '${node}' -Profile Any | Out-Null; exit 0`,
  ];
}
// A rule that is not there is not an error. (Removing a rule that does not exist makes PowerShell end with a
// failure code even when told to be quiet about it, so the rule is looked for first.)
export const firewallRemoveCommands = () =>
  FIREWALL_RULES.map((name) => `$ErrorActionPreference = 'Stop'; $rule = Get-NetFirewallRule -DisplayName '${name}' -ErrorAction SilentlyContinue; if ($rule) { $rule | Remove-NetFirewallRule }; exit 0`);

// ---- asking Windows about a service, and waiting for it to do as asked --------------------------------

export const SERVICE_IDS = ["AssetManagementDatabase", "AssetManagementApp", "AssetManagementGateway"] as const;
export type ServiceState = "absent" | "stopped" | "running" | "changing";

/** What `sc.exe query <name>` said, as one of four states. Anything not understood is "changing", never "stopped". */
export function parseServiceState(output: string, exitCode: number): ServiceState {
  // Only the query's own result says a service does not exist (ERROR_SERVICE_DOES_NOT_EXIST). The number can
  // also appear inside a successful answer, as an existing service's last exit code, and means nothing there.
  if (exitCode === 1060) return "absent";
  if (exitCode !== 0) return "changing"; // could not be asked: not known to be stopped, not known to be absent
  const state = /STATE\s*:\s*(\d+)/.exec(output)?.[1];
  return state === "1" ? "stopped" : state === "4" ? "running" : "changing";
}

export function serviceState(id: string): ServiceState {
  try {
    return parseServiceState(execFileSync("sc.exe", ["query", id], { encoding: "utf8", windowsHide: true }), 0);
  } catch (error) {
    const failed = error as { status?: number; stdout?: string };
    return parseServiceState(String(failed.stdout ?? ""), failed.status ?? -1);
  }
}

function waitFor(id: string, wanted: ServiceState, seconds: number): boolean {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    if (serviceState(id) === wanted) return true;
    if (Date.now() > end) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
}
const sc = (...args: string[]) => {
  try {
    execFileSync("sc.exe", args, { stdio: "ignore", windowsHide: true });
  } catch {
    // the state is what is checked afterwards, not this command's answer
  }
};

/**
 * Which services set-up starts when it has finished.
 * A host whose set-up has never completed gets all of them, however set-up was started: an earlier attempt
 * that failed part-way leaves services installed but never started, and "what was running before" is then
 * nothing. Only a host that has been completely set up before keeps a deliberately stopped service stopped.
 *
 * `repair` is what a failed update or recovery wrote down as meant to be running (see repair-state below).
 * When it is there it decides, not what happens to be running now: after a failure those are not the same.
 */
export function servicesToStart(host: { completedBefore: boolean; wasRunning: string[] | null; repair?: string[] | null }): string[] {
  if (!host.completedBefore) return [...SERVICE_IDS];
  const intended = host.repair ?? host.wasRunning;
  if (intended === null) return [...SERVICE_IDS];
  return SERVICE_IDS.filter((id) => intended.includes(id));
}

// ---- the repair record ---------------------------------------------------------------------------------
// Written (by the installer's coordinator, or by set-up) when work on the host's services could not be
// finished or undone: which services are meant to be running, which failed, and how far the work had got.
// It lives in the host's `config` folder, which only administrators can write. It is removed only after
// every service it names has been started and found to be doing its job.

export type RepairState = { wasRunning: string[]; failed: string[]; phase: string; what?: string; since?: string; note?: string };
/** Every phase a repair record may name: the installer's (update-coordinator.ps1) and set-up's own. */
export const REPAIR_PHASES = ["prepared", "programs-changing", "programs-replaced", "removing", "setting-up", "starting"];
const repairFile = (root?: string) => path.join(paths(root).configDir, "repair-state.json");

/** The repair record, or null if there is none. One that cannot be understood is an error, never ignored. */
export function readRepairState(root?: string): RepairState | null {
  const file = repairFile(root);
  if (!existsSync(file)) return null;
  const refuse = (why: string) => new Error(`The repair record (${file}) ${why}. Nothing was changed. If you know which services should be running, delete it and run set-up again: every service is then started.`);
  let found: unknown;
  try {
    found = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw refuse("cannot be read");
  }
  const record = found as Partial<RepairState> | null;
  const ids = (list: unknown): list is string[] => Array.isArray(list) && list.every((id) => (SERVICE_IDS as readonly string[]).includes(id as string));
  if (!record || typeof record !== "object" || !ids(record.wasRunning) || !ids(record.failed ?? []) || typeof record.phase !== "string" || !REPAIR_PHASES.includes(record.phase)) throw refuse("names something that is not one of this host's services, or is incomplete");
  return { wasRunning: SERVICE_IDS.filter((id) => record.wasRunning!.includes(id)), failed: record.failed ?? [], phase: record.phase, what: record.what, since: record.since, note: record.note };
}
export function writeRepairState(state: RepairState, root?: string) {
  // Written beside the record and swapped in, so a failure part-way leaves the earlier record whole.
  const file = repairFile(root);
  writeFileSync(`${file}.next`, JSON.stringify({ ...state, since: state.since ?? new Date().toISOString() }));
  renameSync(`${file}.next`, file);
}
export function clearRepairState(root?: string) {
  rmSync(repairFile(root), { force: true });
}

/** Stops a service and confirms it. One that does not exist or is already stopped is left alone. Throws if it will not stop. */
export function stopService(id: string) {
  const state = serviceState(id);
  if (state === "absent" || state === "stopped") return;
  sc("stop", id);
  if (!waitFor(id, "stopped", 90)) throw new Error(`The service ${id} did not stop, so nothing was changed. Stop it in Services and try again.`);
}
/** Starts a service and confirms it is running. Throws if it is not. */
export function startService(id: string) {
  if (serviceState(id) === "running") return;
  sc("start", id);
  if (!waitFor(id, "running", 90)) throw new Error(`The service ${id} did not start. Its log is in the host's logs folder.`);
}
/** Removes a stopped service, with its own wrapper if that is still there and with Windows itself if not, and confirms it has gone. */
export function removeService(id: string, wrapper: string) {
  if (serviceState(id) === "absent") return;
  if (existsSync(wrapper)) {
    try {
      execFileSync(wrapper, ["uninstall"], { stdio: "ignore", windowsHide: true });
    } catch {
      // falls through to Windows' own removal
    }
  }
  if (serviceState(id) !== "absent") sc("delete", id);
  if (!waitFor(id, "absent", 30)) throw new Error(`The service ${id} could not be removed. Close the Services window if it is open, and try again.`);
}