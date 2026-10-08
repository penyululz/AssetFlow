/**
 * The four Windows services of a host, described for WinSW.
 *
 *   AssetManagementDatabase   PostgreSQL, on 127.0.0.1 only
 *   AssetManagementApp        the application, on 127.0.0.1 only (waits for the database)
 *   AssetManagementProxy      Caddy: the only one that listens on the network (HTTPS)
 *   AssetManagementDiscovery  follows network changes and advertises the host
 *
 * Each starts with Windows, is restarted if it stops unexpectedly, and writes logs that are rolled over by
 * size, so they never fill the disk. Nothing here depends on anyone being signed in or any window being open.
 *
 * Installing a service changes Windows, so it is done by the installer, run as an administrator by a person.
 * This module only writes the descriptions and gives the commands.
 */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { paths, programs, type HostConfig } from "./config";
import { serverOptions } from "./database";

export type ServiceSpec = { id: string; name: string; description: string; executable: string; args: string[]; dependsOn?: string[]; env?: Record<string, string>; stopTimeoutSeconds?: number };

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const arg = (value: string) => (/[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value);

export function serviceSpecs(config: HostConfig, root?: string, hostScripts = path.join(programs().app, "host")): ServiceSpec[] {
  const where = paths(root);
  const run = programs();
  const env = { AM_DATA_DIR: where.root, AM_INSTALL_DIR: run.app };
  return [
    {
      id: "AssetManagementDatabase", name: "Asset Management Database", description: "The database of Asset Management. Listens on this computer only.",
      executable: path.join(run.pgBin, "postgres.exe"), args: ["-D", where.pgdata, ...serverOptions(config)], stopTimeoutSeconds: 60,
    },
    {
      id: "AssetManagementApp", name: "Asset Management", description: "The Asset Management application. Listens on this computer only; other devices reach it through the HTTPS service.",
      executable: run.node, args: [path.join(hostScripts, "cli.mjs"), "run-app"], dependsOn: ["AssetManagementDatabase"], env,
    },
    {
      id: "AssetManagementProxy", name: "Asset Management HTTPS", description: "The HTTPS front door of Asset Management, with its private certificate authority.",
      executable: run.caddy, args: ["run", "--config", where.caddyfile, "--adapter", "caddyfile"], env,
    },
    {
      id: "AssetManagementDiscovery", name: "Asset Management Discovery", description: "Keeps Asset Management reachable when the network changes and lets devices on the same network find it.",
      executable: run.node, args: [path.join(hostScripts, "cli.mjs"), "run-discovery"], dependsOn: ["AssetManagementProxy"], env,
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

/**
 * Writes each service's WinSW executable and configuration into the data folder's `services` folder.
 * Returns the commands an administrator (or the installer) runs to install and start them, in order.
 */
export function writeServiceFiles(config: HostConfig, root?: string): { files: string[]; install: string[]; uninstall: string[] } {
  const where = paths(root);
  mkdirSync(where.services, { recursive: true });
  mkdirSync(where.logs, { recursive: true });
  const specs = serviceSpecs(config, root);
  const files: string[] = [];
  for (const spec of specs) {
    // WinSW reads the .xml that has the same name as its own .exe, so each service gets its own copy.
    const exe = path.join(where.services, `${spec.id}.exe`);
    copyFileSync(programs().winsw, exe);
    writeFileSync(path.join(where.services, `${spec.id}.xml`), winswXml(spec, where.logs));
    files.push(exe);
  }
  const each = (verb: string, list = specs) => list.map((spec) => `"${path.join(where.services, `${spec.id}.exe`)}" ${verb}`);
  return { files, install: [...each("install"), ...each("start")], uninstall: [...each("stop", [...specs].reverse()), ...each("uninstall", [...specs].reverse())] };
}

/** The one firewall rule a host needs: HTTPS in, on private and domain networks. The application and database ports are never opened. */
export const firewallCommand = (config: HostConfig) =>
  `New-NetFirewallRule -DisplayName "Asset Management HTTPS" -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${config.ports.https} -Profile Private,Domain`;
export const firewallRemoveCommand = `Remove-NetFirewallRule -DisplayName "Asset Management HTTPS"`;
