/**
 * Who may read and write each part of a host's data folder.
 *
 * A folder's permissions are REPLACED, not added to: inheritance from the parent is cut, every earlier
 * grant is dropped, the owner is set, and exactly the listed accounts are given exactly the listed rights.
 * Everything already inside the folder is reset to inherit from it, so an old grant on a file cannot
 * survive. Afterwards the result is read back and compared; anything else on the list is a failure.
 *
 * This is done BEFORE anything secret is written into a folder, and a failure stops the set-up.
 */
import { execFileSync } from "node:child_process";
import { requireRealFolder } from "./config";

/** Well-known accounts by SID, so this works whatever language Windows is in. */
export const SID = { system: "S-1-5-18", administrators: "S-1-5-32-544", localService: "S-1-5-19", networkService: "S-1-5-20", users: "S-1-5-32-545" } as const;
export type Right = "FullControl" | "Modify" | "ReadAndExecute";
export type Grant = { sid: string; right: Right };

/** Administrators and the system always have full control of every part. */
export const ADMIN_ONLY: Grant[] = [{ sid: SID.system, right: "FullControl" }, { sid: SID.administrators, right: "FullControl" }];

// The folder and the grants are passed as data on standard input, never put into the command text.
const APPLY = `
$ErrorActionPreference = 'Stop'
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$folder = $request.folder
if (-not (Test-Path -LiteralPath $folder -PathType Container)) { throw "The folder does not exist: $folder" }
if ($request.owner) {
  # Handing a folder to Administrators needs administrator rights. Checked first, so that without them nothing at all is changed.
  $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Administrator rights are needed to set up a host. Nothing was changed." }
}
# Links are looked for before anything is changed. (The data folder itself is not searched through: each of its
# parts is, when its own turn comes.)
if ($request.resetChildren) {
  $link = Get-ChildItem -LiteralPath $folder -Force -Recurse -Attributes ReparsePoint -ErrorAction Stop | Select-Object -First 1
  if ($link) { throw "A link was found inside the folder: $($link.FullName)" }
}
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
if ($request.owner) { $acl.SetOwner((New-Object System.Security.Principal.SecurityIdentifier($request.owner))) }
foreach ($grant in $request.grants) {
  $sid = New-Object System.Security.Principal.SecurityIdentifier($grant.sid)
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, $grant.right, 'ContainerInherit,ObjectInherit', 'None', 'Allow')
  $acl.AddAccessRule($rule)
}
# Only the access list (and the owner, when asked) is written: nothing here needs the right to change auditing.
(Get-Item -LiteralPath $folder -Force).SetAccessControl($acl)
# Everything inside goes back to inheriting from THIS folder, and (when an owner is given) to that owner: an
# earlier grant on a child does not survive, and neither does an earlier owner, who could otherwise grant
# themselves access again. This is never done from the data folder downwards, only within one part of it,
# so a protected part is never opened up, even for a moment, by resetting its parent.
if ($request.resetChildren -and (Get-ChildItem -LiteralPath $folder -Force | Select-Object -First 1)) {
  if ($request.owner) {
    & icacls.exe (Join-Path $folder '*') /setowner "*$($request.owner)" /T /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "The owner of what is inside $folder could not be set (icacls $LASTEXITCODE)." }
  }
  & icacls.exe (Join-Path $folder '*') /reset /T /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "The permissions of what is inside $folder could not be reset (icacls $LASTEXITCODE)." }
  if ($request.owner) {
    $stray = Get-ChildItem -LiteralPath $folder -Force -Recurse | Where-Object { (Get-Acl -LiteralPath $_.FullName).GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $request.owner } | Select-Object -First 1
    if ($stray) { throw "Something inside $folder still belongs to another account: $($stray.FullName)" }
  }
}
`;
const READ = `
$ErrorActionPreference = 'Stop'
$folder = ([Console]::In.ReadToEnd() | ConvertFrom-Json).folder
$acl = Get-Acl -LiteralPath $folder
$rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object {
  @{ sid = $_.IdentityReference.Value; right = $_.FileSystemRights.ToString(); allow = ($_.AccessControlType -eq 'Allow'); inherited = $_.IsInherited }
}
@{ protected = $acl.AreAccessRulesProtected; owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value; rules = @($rules) } | ConvertTo-Json -Depth 4 -Compress
`;
const run = (script: string, input: unknown) =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { input: JSON.stringify(input), encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024 });

export type FolderAcl = { protected: boolean; owner: string; rules: { sid: string; right: string; allow: boolean; inherited: boolean }[] };
export function readAcl(folder: string): FolderAcl {
  const found = JSON.parse(run(READ, { folder })) as { protected: boolean; owner: string; rules: FolderAcl["rules"] | FolderAcl["rules"][number] | null };
  return { protected: found.protected, owner: found.owner, rules: found.rules ? (Array.isArray(found.rules) ? found.rules : [found.rules]) : [] };
}

const normalised = (right: string) => right.replace(/, Synchronize/g, "").trim();

/**
 * Makes `folder` accessible to exactly `grants`, and proves it. `owner` is set when given (the real set-up
 * gives ownership to Administrators; that needs administrator rights, which the installer has).
 * Throws if the folder is a link, if the permissions cannot be set, or if what results is not exactly what was asked.
 */
export function restrictFolder(folder: string, grants: Grant[], owner: string | null = SID.administrators, resetChildren = true) {
  requireRealFolder(folder);
  try {
    run(APPLY, { folder, grants, owner, resetChildren });
  } catch (error) {
    throw new Error(`The permissions of ${folder} could not be set, so nothing protected was written there. ${String((error as { stderr?: string }).stderr ?? (error as Error).message).split("\n")[0]}`);
  }
  const now = readAcl(folder);
  const wanted = grants.map((grant) => `${grant.sid}=${grant.right}`).sort();
  const actual = now.rules.filter((rule) => rule.allow && !rule.inherited).map((rule) => `${rule.sid}=${normalised(rule.right)}`).sort();
  const extra = now.rules.filter((rule) => rule.inherited || !rule.allow);
  if (owner && now.owner !== owner) throw new Error(`${folder} does not belong to the account it was given to, so nothing protected was written there.`);
  if (!now.protected || extra.length || wanted.join("|") !== actual.join("|")) {
    throw new Error(`The permissions of ${folder} are not what was set (found ${actual.join(", ") || "none"}), so nothing protected was written there.`);
  }
}
