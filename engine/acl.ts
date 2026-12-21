/**
 * Folder permissions for the credential and settings folders (3.4 Stage 2, threat model T-F1).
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

/** Whether the folder is restricted as above. `extra` lists any other SIDs that have access. */
export function verifyRestricted(folder: string): { ok: boolean; extra: string[]; inherits: boolean } {
  if (process.platform !== "win32") {
    const open = (statSync(folder).mode & 0o077) !== 0;
    return { ok: !open, extra: open ? ["group or others"] : [], inherits: false };
  }
  // Windows PowerShell cannot load PowerShell 7's Security module from an inherited module path.
  // Use only its own modules in this child process. The folder travels separately as data.
  const script =
    "$ErrorActionPreference = 'Stop'; $env:PSModulePath = $PSHOME + '\\Modules'; " +
    "$acl = Get-Acl -LiteralPath $env:AM_ACL_FOLDER; " +
    "'protected=' + $acl.AreAccessRulesProtected; " +
    "foreach ($rule in $acl.Access) { $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value }";
  const output = execFileSync(system32(path.join("WindowsPowerShell", "v1.0", "powershell")), ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, AM_ACL_FOLDER: folder },
  });
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const inherits = lines[0] !== "protected=True";
  const allowed = new Set([currentUserSid(), SYSTEM, ADMINISTRATORS]);
  const extra = [...new Set(lines.slice(1).filter((sid) => !allowed.has(sid)))];
  return { ok: !inherits && extra.length === 0, extra, inherits };
}
