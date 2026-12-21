/**
 * Folder permissions for the credential and settings folders.
 *
 * DPAPI's machine scope stops a copied file from being read on another computer, not another account on this one
 * from reading it here. So `secrets` and `config` are cut off from what their parent folder allows: inheritance off,
 * and full control for the current user, SYSTEM and Administrators only. People and groups are compared by security
 * identifier (SID), never by name, because names differ between Windows languages.
 */
import { chmodSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { programFile } from "./platform";

const SYSTEM = "S-1-5-18";
const ADMINISTRATORS = "S-1-5-32-544";

/** Windows' own tools, by full path: another program of the same name earlier on PATH is never run instead. */
const system32 = (name: string) => programFile(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32"), name);

let userSid: string | undefined;
/** The current user's security identifier. */
function currentUserSid(): string {
  if (userSid) return userSid;
  const line = execFileSync(system32("whoami"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true }).trim();
  const sid = line.split(",").at(-1)?.replaceAll('"', "");
  if (!sid?.startsWith("S-1-")) throw new Error("Could not tell which Windows account this is, so the folder permissions were not set.");
  userSid = sid;
  return sid;
}

/** Inheritance off; full control for this user, SYSTEM and Administrators; nobody else. */
export function restrictFolder(folder: string): void {
  if (process.platform !== "win32") {
    chmodSync(folder, 0o700);
    return;
  }
  const grants = [currentUserSid(), SYSTEM, ADMINISTRATORS].map((sid) => `*${sid}:(OI)(CI)F`);
  // Any permission given to someone else directly on the folder is dropped first; then inheritance goes.
  execFileSync(system32("icacls"), [folder, "/reset"], { stdio: "ignore", windowsHide: true });
  execFileSync(system32("icacls"), [folder, "/inheritance:r", "/grant:r", ...grants], { stdio: "ignore", windowsHide: true });
}

export type Restriction = { ok: boolean; extra: string[]; inherits: boolean };
/** Whether the folder is restricted as above. `extra` lists any other SIDs that have access. */
export const verifyRestricted = (folder: string): Restriction => verifyAllRestricted([folder])[0]!;

/** The same for several folders, with PowerShell started once: starting it is most of the time this takes. */
export function verifyAllRestricted(folders: string[]): Restriction[] {
  if (process.platform !== "win32") return folders.map((folder) => {
    const open = (statSync(folder).mode & 0o077) !== 0;
    return { ok: !open, extra: open ? ["group or others"] : [], inherits: false };
  });
  // Windows PowerShell cannot load PowerShell 7's Security module from an inherited module path.
  // Use only its own modules in this child process. The folders travel separately, as data on its input.
  const script =
    "$ErrorActionPreference = 'Stop'; $env:PSModulePath = $PSHOME + '\\Modules'; " +
    "$folders = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json; " +
    "foreach ($folder in $folders) { $acl = Get-Acl -LiteralPath $folder; " +
    "'protected=' + $acl.AreAccessRulesProtected; " +
    "foreach ($rule in $acl.Access) { $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } }";
  const output = execFileSync(system32(path.join("WindowsPowerShell", "v1.0", "powershell")), ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    input: Buffer.from(JSON.stringify(folders), "utf8").toString("base64"),
  });
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const allowed = new Set([currentUserSid(), SYSTEM, ADMINISTRATORS]);
  const found: Restriction[] = [];
  for (const line of lines) {
    if (line.startsWith("protected=")) found.push({ ok: line === "protected=True", extra: [], inherits: line !== "protected=True" });
    else if (!found.length) throw new Error("The folder permissions could not be read.");
    else if (!allowed.has(line) && !found.at(-1)!.extra.includes(line)) {
      found.at(-1)!.extra.push(line);
      found.at(-1)!.ok = false;
    }
  }
  // One answer for each folder, or none is believed.
  if (found.length !== folders.length) throw new Error("The folder permissions could not be read.");
  return found;
}
