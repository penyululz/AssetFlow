/**
 * The host's generated passwords, kept with Windows DPAPI.
 *
 * The three database passwords are made at installation and never shown, typed or stored in plain text. They
 * are encrypted with the machine's DPAPI key (so the Windows services, which run as the system, can read
 * them, and a copy of the file is useless on any other computer), and the file is readable only by
 * Administrators and the system account.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { paths } from "./config";

export type Secrets = { superPassword: string; ownerPassword: string; appPassword: string };

const powershell = (script: string, input: string): string =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { input, encoding: "utf8", windowsHide: true, maxBuffer: 1024 * 1024 }).trim();

// What is piped in and out is base64, so no secret is ever on a command line.
const PROTECT = `Add-Type -AssemblyName System.Security; $plain=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($plain, [Text.Encoding]::UTF8.GetBytes('AssetManagement.v1'), 'LocalMachine'))`;
const UNPROTECT = `Add-Type -AssemblyName System.Security; $sealed=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($sealed, [Text.Encoding]::UTF8.GetBytes('AssetManagement.v1'), 'LocalMachine'))`;

export const newSecret = () => randomBytes(24).toString("base64url");

export function saveSecrets(secrets: Secrets, root?: string) {
  const file = paths(root).secrets;
  mkdirSync(path.dirname(file), { recursive: true });
  const sealed = powershell(PROTECT, Buffer.from(JSON.stringify(secrets), "utf8").toString("base64"));
  writeFileSync(file, Buffer.from(sealed, "base64"));
}

export function loadSecrets(root?: string): Secrets {
  const file = paths(root).secrets;
  if (!existsSync(file)) throw new Error("This host has not been set up: its protected credentials are missing.");
  const plain = powershell(UNPROTECT, readFileSync(file).toString("base64"));
  return JSON.parse(Buffer.from(plain, "base64").toString("utf8")) as Secrets;
}

/**
 * Limits a folder to Administrators and the system account, and stops it inheriting wider permissions.
 * Used for the configuration folder (credentials), the database and the certificate authority's key.
 */
export function restrictToAdministrators(folder: string) {
  // Well-known SIDs, so this works whatever language Windows is in: S-1-5-18 system, S-1-5-32-544 Administrators.
  execFileSync("icacls.exe", [folder, "/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "/T", "/Q"], { windowsHide: true, stdio: "ignore" });
}
