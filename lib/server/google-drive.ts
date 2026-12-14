/**
 * This computer's link to one Google account, and the few Google Drive calls automatic backups need.
 *
 * Each computer links its own account (owner, 14 Dec 2026): whoever signs in with their Gmail or work Google
 * account gets the backups in that account's own Drive. AssetFlow asks only for `drive.file`, which lets it see
 * the files it made itself and nothing else in the Drive.
 *
 * Nothing leaves the computer until an account is linked. After that only the engine and the application on
 * this computer talk to Google (oauth2.googleapis.com and www.googleapis.com); the window's network lock is
 * unchanged, and signing in happens in the computer's own browser.
 *
 * Plain HTTPS calls, no Google software package: the calls needed are few, and the official package is large.
 * Used by both the application (linking) and the engine (backups), so nothing here depends on Next.js.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";

export type Fetch = typeof fetch;
export type GoogleClient = { clientId: string; clientSecret: string };
export type GoogleLink = {
  email: string;
  linkedAt: string;
  /** Sealed with DPAPI: only this Windows account on this computer can open them. */
  refreshToken: string;
  password: string;
  folderId?: string;
};
export type AutoBackupStatus = {
  lastLocalAt?: string;
  lastLocalFolder?: string;
  lastUploadAt?: string;
  lastUploadName?: string;
  lastUploadEmail?: string;
  /** A local backup still to be uploaded, after a failed try. */
  uploadPending?: string;
  lastAttemptAt?: string;
  lastError?: string;
  lastErrorAt?: string;
};

export const BACKUPS_KEPT = 14;
export const DRIVE_FOLDER = "AssetFlow backups";
export const SCOPES = ["openid", "email", "https://www.googleapis.com/auth/drive.file"];

/** The records folder of the desktop program, or the project folder in development. */
const dataDir = () => process.env.AM_DATA_DIR ?? process.cwd();
/** The folder that holds the Google link. */
export const googleDir = () => path.join(/* turbopackIgnore: true */ dataDir(), process.env.AM_DATA_DIR ? "google" : ".google");
const file = (name: string) => path.join(googleDir(), name);
export const statusFile = () => file("automatic-backups.json");
export const backupNowFile = () => file("backup-now");

// ---- sealing with DPAPI ----------------------------------------------------------------------------------

export type Sealer = { seal: (plain: string) => string; open: (sealed: string) => string };
const powershell = (script: string, input: string) =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { input, encoding: "utf8", windowsHide: true, maxBuffer: 1024 * 1024 }).trim();
const PROTECT = "Add-Type -AssemblyName System.Security; $p=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($p,$null,'CurrentUser'))";
const UNPROTECT = "Add-Type -AssemblyName System.Security; $s=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($s,$null,'CurrentUser'))";
export const windowsSealer: Sealer = {
  seal: (plain) => powershell(PROTECT, Buffer.from(plain, "utf8").toString("base64")),
  open: (sealed) => Buffer.from(powershell(UNPROTECT, sealed), "base64").toString("utf8"),
};
let sealer: Sealer = windowsSealer;
/** For tests: replaces the sealer and returns a way to put the old one back. */
export function useSealer(next: Sealer) {
  const previous = sealer;
  sealer = next;
  return () => void (sealer = previous);
}
export const seal = (plain: string) => sealer.seal(plain);
export const unseal = (sealed: string) => sealer.open(sealed);

// ---- what is kept on disk ----------------------------------------------------------------------------------

function readJsonFile<T>(name: string): T | null {
  try {
    return JSON.parse(readFileSync(name, "utf8")) as T;
  } catch {
    return null;
  }
}
/** Written beside and renamed into place, so a reader never sees half a file. */
function writeJsonFile(name: string, value: unknown) {
  mkdirSync(path.dirname(name), { recursive: true });
  const partial = `${name}.${process.pid}.partial`;
  writeFileSync(partial, JSON.stringify(value, null, 2));
  renameSync(partial, name);
}

/**
 * The Google sign-in key AssetFlow uses (a "Desktop app" OAuth client made once in Google Cloud). Taken from
 * AM_GOOGLE_CLIENT_ID and AM_GOOGLE_CLIENT_SECRET when set, otherwise from what an administrator entered in
 * Settings. Google itself says a desktop client's secret cannot be kept secret, so it is stored as it is.
 */
export function readClient(): (GoogleClient & { from: "environment" | "settings" }) | null {
  const id = process.env.AM_GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.AM_GOOGLE_CLIENT_SECRET?.trim();
  if (id && secret) return { clientId: id, clientSecret: secret, from: "environment" };
  const saved = readJsonFile<GoogleClient>(file("client.json"));
  return saved?.clientId && saved.clientSecret ? { ...saved, from: "settings" } : null;
}
export const saveClient = (client: GoogleClient) => writeJsonFile(file("client.json"), client);
export const forgetClient = () => rmSync(file("client.json"), { force: true });

export const readLink = () => readJsonFile<GoogleLink>(file("link.json"));
export const writeLink = (link: GoogleLink) => writeJsonFile(file("link.json"), link);
export const removeLink = () => rmSync(file("link.json"), { force: true });

export const readStatus = (): AutoBackupStatus => readJsonFile<AutoBackupStatus>(statusFile()) ?? {};
export const writeStatus = (change: Partial<AutoBackupStatus>) => {
  const next = { ...readStatus(), ...change };
  for (const key of Object.keys(next) as (keyof AutoBackupStatus)[]) if (next[key] === undefined) delete next[key];
  writeJsonFile(statusFile(), next);
};
export function askForBackupNow() {
  mkdirSync(googleDir(), { recursive: true });
  writeFileSync(backupNowFile(), new Date().toISOString());
}
export const backupNowAsked = () => existsSync(backupNowFile());
export const clearBackupNow = () => rmSync(backupNowFile(), { force: true });

// ---- Google calls -------------------------------------------------------------------------------------------

/** A refusal from Google that will not go away by trying again: the account must be linked again. */
export class GoogleLinkLost extends Error {}

async function googleJson<T>(response: Response, what: string): Promise<T> {
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // not JSON: reported below by its status
  }
  if (!response.ok) {
    const error = body.error as string | { message?: string } | undefined;
    const reason = typeof error === "string" ? `${error}${body.error_description ? `: ${String(body.error_description)}` : ""}` : (error?.message ?? `HTTP ${response.status}`);
    if (response.status === 400 && error === "invalid_grant") throw new GoogleLinkLost("Google no longer accepts this computer's link. Link the account again under Settings.");
    if (response.status === 401) throw new GoogleLinkLost("Google no longer accepts this computer's link. Link the account again under Settings.");
    throw new Error(`Google refused to ${what} (${reason}).`);
  }
  return body as T;
}

/** A short-lived key for Drive calls, from the long-lived one kept sealed. */
export async function accessToken(fetcher: Fetch, client: GoogleClient, link: GoogleLink): Promise<string> {
  const response = await fetcher("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: unseal(link.refreshToken), client_id: client.clientId, client_secret: client.clientSecret }),
  });
  return (await googleJson<{ access_token: string }>(response, "give a Drive key")).access_token;
}

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const quote = (text: string) => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** The "AssetFlow backups" folder in the linked Drive, made if it is not there (or was deleted). */
export async function backupFolder(fetcher: Fetch, token: string, known?: string): Promise<string> {
  if (known) {
    const response = await fetcher(`${DRIVE}/${encodeURIComponent(known)}?fields=id,trashed`, { headers: auth(token) });
    if (response.ok && !((await response.json()) as { trashed?: boolean }).trashed) return known;
  }
  const q = `name = ${quote(DRIVE_FOLDER)} and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const found = await googleJson<{ files: { id: string }[] }>(await fetcher(`${DRIVE}?q=${encodeURIComponent(q)}&fields=files(id)&spaces=drive`, { headers: auth(token) }), "look for the backups folder");
  if (found.files[0]) return found.files[0].id;
  const made = await googleJson<{ id: string }>(
    await fetcher(`${DRIVE}?fields=id`, { method: "POST", headers: { ...auth(token), "content-type": "application/json" }, body: JSON.stringify({ name: DRIVE_FOLDER, mimeType: "application/vnd.google-apps.folder" }) }),
    "make the backups folder",
  );
  return made.id;
}

const UPLOAD_PIECE = 32 * 256 * 1024; // 8 MiB: Google wants pieces in multiples of 256 KiB

/** Uploads one file into the folder, in pieces, and returns its Drive id. */
export async function uploadFile(fetcher: Fetch, token: string, folderId: string, local: string, name: string): Promise<string> {
  const size = statSync(local).size;
  const start = await fetcher("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id", {
    method: "POST",
    headers: { ...auth(token), "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "application/octet-stream", "x-upload-content-length": String(size) },
    body: JSON.stringify({ name, parents: [folderId], appProperties: { assetflow: "backup" } }),
  });
  if (!start.ok) await googleJson(start, "start the upload");
  const session = start.headers.get("location");
  if (!session) throw new Error("Google did not say where to upload the backup.");
  const handle = await open(local, "r");
  try {
    let sent = 0;
    for (;;) {
      const length = Math.min(UPLOAD_PIECE, size - sent);
      const piece = Buffer.alloc(length);
      if (length) await handle.read(piece, 0, length, sent);
      const range = length ? `bytes ${sent}-${sent + length - 1}/${size}` : `bytes */${size}`;
      const response = await fetcher(session, { method: "PUT", headers: { "content-range": range }, body: piece });
      if (response.status === 308) {
        // Google says how much it has; carry on from there.
        const have = response.headers.get("range");
        sent = have ? Number(have.split("-")[1]) + 1 : 0;
        continue;
      }
      return (await googleJson<{ id: string }>(response, "take the upload")).id;
    }
  } finally {
    await handle.close();
  }
}

/** The AssetFlow backups in the folder, newest first. */
export async function listDriveBackups(fetcher: Fetch, token: string, folderId: string): Promise<{ id: string; name: string; createdTime: string }[]> {
  const q = `${quote(folderId)} in parents and trashed = false and appProperties has { key='assetflow' and value='backup' }`;
  const found = await googleJson<{ files: { id: string; name: string; createdTime: string }[] }>(
    await fetcher(`${DRIVE}?q=${encodeURIComponent(q)}&orderBy=createdTime desc&pageSize=100&fields=files(id,name,createdTime)`, { headers: auth(token) }),
    "list the backups",
  );
  return found.files;
}

/** Moves the backups past the newest `keep` to the Drive's bin (where they can still be got back for 30 days). */
export async function trimDriveBackups(fetcher: Fetch, token: string, folderId: string, keep = BACKUPS_KEPT): Promise<number> {
  const old = (await listDriveBackups(fetcher, token, folderId)).slice(keep);
  for (const backup of old) {
    await googleJson(await fetcher(`${DRIVE}/${encodeURIComponent(backup.id)}?fields=id`, { method: "PATCH", headers: { ...auth(token), "content-type": "application/json" }, body: JSON.stringify({ trashed: true }) }), "move an old backup to the bin");
  }
  return old.length;
}

/** Tells Google to cancel this computer's key. Best effort: unlinking goes ahead even if Google cannot be reached. */
export async function revokeLink(fetcher: Fetch, link: GoogleLink): Promise<boolean> {
  try {
    const response = await fetcher("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: unseal(link.refreshToken) }) });
    return response.ok;
  } catch {
    return false;
  }
}
