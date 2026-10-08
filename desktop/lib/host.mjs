/**
 * What the launcher knows about a host on THIS computer, and how it asks for administrator work to be done.
 *
 * The launcher itself never runs as an administrator and never holds a password. It reads the host's public
 * folder (addresses and the public certificate, readable by anyone on the computer). Anything that changes
 * Windows (setting the host up, removing its services, taking a backup of the protected data) is done by the
 * host's own command line in a separate window that Windows asks the person to approve.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const dataDir = () => process.env.AM_DATA_DIR ?? path.join(process.env.ProgramData ?? "C:\\ProgramData", "AssetManagement");
export const publicInfoFile = () => path.join(dataDir(), "public", "host.json");
export const publicCertFile = () => path.join(dataDir(), "public", "asset-management-ca.crt");

/** The host on this computer, or null if this computer is not one (or its gateway has never run). */
export function localHost() {
  try {
    if (!existsSync(publicInfoFile())) return null;
    const info = JSON.parse(readFileSync(publicInfoFile(), "utf8"));
    const addresses = info.addresses ?? {};
    const isUrl = (value) => typeof value === "string" && /^https:\/\/[A-Za-z0-9.()-]+:\d{2,5}$/.test(value);
    if (!isUrl(addresses.local)) return null;
    return {
      name: String(info.name ?? ""),
      local: addresses.local,
      named: isUrl(addresses.named) ? addresses.named : null,
      byName: isUrl(addresses.byName) ? addresses.byName : null,
      byAddress: Array.isArray(addresses.byAddress) ? addresses.byAddress.filter(isUrl) : [],
      advertised: info.advertised === true,
      at: typeof info.at === "string" ? info.at : null,
      certificate: existsSync(publicCertFile()) ? publicCertFile() : null,
    };
  } catch {
    return null;
  }
}

/** Where the installed application is: beside the launcher in an installation, or the project folder in development. */
export function appDir(resourcesPath, development) {
  return development ? path.resolve(import.meta.dirname, "..", "..") : path.join(resourcesPath, "app");
}

/**
 * Runs one command of the host's command line as an administrator. Windows asks the person to approve it.
 * What the command printed is returned. Resolves { ok, output }; a refusal at the Windows prompt is ok: false.
 */
export function runElevated(app, args) {
  const node = existsSync(path.join(app, "runtime", "node", "node.exe")) ? path.join(app, "runtime", "node", "node.exe") : path.join(app, ".tools", "node", "node.exe");
  const cli = path.join(app, "host", "cli.mjs");
  if (!existsSync(node) || !existsSync(cli)) return Promise.resolve({ ok: false, output: "The host programs are not part of this installation." });
  const log = path.join(os.tmpdir(), `asset-management-${Date.now()}.log`);
  const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  // The elevated window runs cmd, which runs the command and writes what it says to a file the launcher then reads.
  const inner = `set "AM_INSTALL_DIR=${app}" && "${node}" "${cli}" ${args.map((arg) => `"${String(arg).replace(/"/g, "")}"`).join(" ")} > "${log}" 2>&1`;
  const script = `$p = Start-Process -FilePath cmd.exe -ArgumentList '/d','/s','/c',${quote(`"${inner}"`)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode`;
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { windowsHide: true, timeout: 15 * 60 * 1000 }, (error) => {
      let output = "";
      try {
        output = readFileSync(log, "utf8").trim();
      } catch {
        output = error ? "It was not approved at the Windows prompt, so nothing was changed." : "";
      }
      resolve({ ok: !error, output });
    });
  });
}
