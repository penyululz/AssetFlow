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
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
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
 * The firewall rules a host needs, for private and domain networks only:
 *  - HTTPS in, to the gateway's port;
 *  - mDNS in (UDP 5353), limited to the bundled Node program, so the host can answer "who is <name>.local?".
 * The application and database ports are never opened.
 */
export const FIREWALL_RULES = ["Asset Management HTTPS", "Asset Management Discovery"];
export function firewallCommands(config: HostConfig): string[] {
  const node = programs().node.replace(/'/g, "''");
  return [
    `New-NetFirewallRule -DisplayName '${FIREWALL_RULES[0]}' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${config.ports.https} -Profile Private,Domain | Out-Null`,
    `New-NetFirewallRule -DisplayName '${FIREWALL_RULES[1]}' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 5353 -Program '${node}' -Profile Private,Domain | Out-Null`,
  ];
}
export const firewallRemoveCommands = () => FIREWALL_RULES.map((name) => `Remove-NetFirewallRule -DisplayName '${name}' -ErrorAction SilentlyContinue`);
