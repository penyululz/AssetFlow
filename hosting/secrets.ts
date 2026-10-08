/**
 * The host's generated passwords, kept with Windows DPAPI in two files:
 *
 *   secrets/admin.bin   the database superuser's and the schema owner's passwords. Used by set-up, migration,
 *                       backup and restore. Readable by administrators and the system only.
 *   config/app.bin      the application role's password, the only one the running application needs.
 *                       Also readable by the application's service account.
 *
 * DPAPI's machine scope means a copy of either file is useless on another computer. It does NOT keep a file
 * from another account on this computer: that is what the folder permissions are for, which is why they are
 * set and verified before a file is written (see acl.ts and init in cli.ts).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { paths } from "./config";

export type AdminSecrets = { superPassword: string; ownerPassword: string };
export type AppSecrets = { appPassword: string };
export type Secrets = AdminSecrets & AppSecrets;

const powershell = (script: string, input: string): string =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { input, encoding: "utf8", windowsHide: true, maxBuffer: 1024 * 1024 }).trim();

// What is piped in and out is base64, so no secret is ever on a command line.
const PROTECT = `Add-Type -AssemblyName System.Security; $plain=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($plain, [Text.Encoding]::UTF8.GetBytes('AssetManagement.v1'), 'LocalMachine'))`;
const UNPROTECT = `Add-Type -AssemblyName System.Security; $sealed=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($sealed, [Text.Encoding]::UTF8.GetBytes('AssetManagement.v1'), 'LocalMachine'))`;

export const newSecret = () => randomBytes(24).toString("base64url");

function seal(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(powershell(PROTECT, Buffer.from(JSON.stringify(value), "utf8").toString("base64")), "base64"), { flag: "wx" }); // never written over
}
function open<T>(file: string, what: string): T {
  if (!existsSync(file)) throw new Error(`This host has not been set up: ${what} are missing.`);
  return JSON.parse(Buffer.from(powershell(UNPROTECT, readFileSync(file).toString("base64")), "base64").toString("utf8")) as T;
}

/** Creates the passwords if this host has none. Existing ones are never replaced. Call only after the folders have been restricted. */
export function createSecrets(root?: string): boolean {
  const where = paths(root);
  if (existsSync(where.adminSecrets) !== existsSync(where.appSecrets)) throw new Error("Only one of this host's two credential files is present. Restore the data folder from a backup; a new one is not made, because the database would no longer accept it.");
  if (existsSync(where.adminSecrets)) return false;
  seal(where.adminSecrets, { superPassword: newSecret(), ownerPassword: newSecret() } satisfies AdminSecrets);
  seal(where.appSecrets, { appPassword: newSecret() } satisfies AppSecrets);
  return true;
}

export const loadAdminSecrets = (root?: string) => open<AdminSecrets>(paths(root).adminSecrets, "its administrative credentials");
export const loadAppSecrets = (root?: string) => open<AppSecrets>(paths(root).appSecrets, "the application's credentials");
export const loadSecrets = (root?: string): Secrets => ({ ...loadAdminSecrets(root), ...loadAppSecrets(root) });
