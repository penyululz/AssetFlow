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
import { backupProblems } from "../domain/backup-problems";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";

export type Fetch = typeof fetch;
export type GoogleClient = { clientId: string; clientSecret: string };
export type GoogleLink = {
  email: string;
  subject?:string;
  reviewId?:string;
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
  mkdirSync(path.dirname(name), { recursive: true,mode:0o700 });
  const partial = `${name}.${process.pid}.partial`;
  writeFileSync(partial, JSON.stringify(value, null, 2),{mode:0o600});
  renameSync(partial, name);
}

/**
 * The Google sign-in key AssetFlow uses (a "Desktop app" OAuth client made once in Google Cloud). Taken from
 * AM_GOOGLE_CLIENT_ID and AM_GOOGLE_CLIENT_SECRET when set, otherwise from what was entered in
 * Settings. Settings migrate the old desktop key to the same protected user store.
 */
export function readClient(): (GoogleClient & { from: "environment" | "settings" }) | null {
  const id = process.env.AM_GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.AM_GOOGLE_CLIENT_SECRET?.trim();
  if (id && secret) return { clientId: id, clientSecret: secret, from: "environment" };
  const saved = readJsonFile<GoogleClient & {sealed?:boolean}>(file("client.json"));
  if(!saved?.clientId || !saved.clientSecret) return null;
  try {
    if(!saved.sealed) saveClient(saved);
    return {clientId:saved.clientId,clientSecret:saved.sealed?unseal(saved.clientSecret):saved.clientSecret,from:"settings"};
  } catch {return null;}
}
export const saveClient = (client: GoogleClient) => writeJsonFile(file("client.json"),{clientId:client.clientId,clientSecret:seal(client.clientSecret),sealed:true});
export const forgetClient = () => rmSync(file("client.json"), { force: true });

export const readLink = () => readJsonFile<GoogleLink>(file("link.json"));
/** A desktop link is portable only within the original OS user's protected store. */
export function usableLink(){
  const link=readLink();
  if(!link) return null;
  try { if(unseal(link.password) && unseal(link.refreshToken)) return link; } catch {}
  return null;
}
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
export class DriveActionNeeded extends Error {}
export class GoogleLinkLost extends DriveActionNeeded {}
export class RetryDrive extends Error { constructor(readonly afterMs:number){super('Retry later');} }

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
    if (response.status === 400 && error === "invalid_grant") throw new GoogleLinkLost("Google no longer accepts this computer's link. Link the account again under Settings.");
    if (response.status === 401) throw new GoogleLinkLost("Google no longer accepts this computer's link. Link the account again under Settings.");
    const why=(body.error as {errors?:{reason?:string}[]})?.errors?.[0]?.reason;
    if(why==="storageQuotaExceeded") throw new DriveActionNeeded(backupProblems.quota);
    if(response.status===429 || response.status>=500 || why==="rateLimitExceeded" || why==="userRateLimitExceeded"){
      const retry=response.headers.get("retry-after");
      const ms=retry && !/^\d+$/.test(retry)?Date.parse(retry)-Date.now():Number(retry)*1000;
      throw new RetryDrive(Number.isFinite(ms)?Math.max(0,ms):0);
    }
    throw new DriveActionNeeded("Check permission to "+what+".");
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
  const token=(await googleJson<{access_token:string}>(response,"give a Drive key")).access_token;
  if(!token) throw new GoogleLinkLost();
  const identity=await googleJson<{sub:string;email:string;email_verified:boolean}>(
    await fetcher("https://www.googleapis.com/oauth2/v3/userinfo",{headers:auth(token)}),"verify the account");
  if(!identity.email_verified || !identity.sub || identity.email?.toLowerCase()!==link.email.toLowerCase() ||
    (link.subject && identity.sub!==link.subject)) throw new GoogleLinkLost();
  return token;
}

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const quote = (text: string) => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** The "AssetFlow backups" folder in the linked Drive, made if it is not there (or was deleted). */
export async function backupFolder(fetcher: Fetch, token: string, known?: string): Promise<string> {
  if (known) {
    const response = await fetcher(`${DRIVE}/${encodeURIComponent(known)}?fields=id,trashed`, { headers: auth(token) });
    if(response.status===404) throw new DriveActionNeeded("Reconnect the missing backup folder.");
    const folder=await googleJson<{id:string;trashed:boolean}>(response,"check the backup folder");
    if(folder.id!==known || folder.trashed!==false) throw new DriveActionNeeded("Review the backup folder.");
    return known;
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

type Transfer={
  reservedId?:string; session?:string; acknowledged?:number;
};
function sessionAddress(value:string){
  const url=new URL(value);
  if(url.origin!=="https://www.googleapis.com" || !url.pathname.startsWith("/upload/drive/v3/files") ||
    url.username || url.password || url.hash) throw new DriveActionNeeded("Review the upload destination.");
  return url.href;
}

/** Reserve a Drive id before creating anything. A lost completion can then be queried by exact id. */
export async function uploadFile(fetcher:Fetch,token:string,folderId:string,local:string,name:string,
  saved:Transfer,checkpoint:(progress:Transfer)=>void,owner:Record<string,string>):Promise<string>{
  const size=statSync(local).size;
  let id=saved.reservedId;
  if(!id){
    const result=await googleJson<{ids:string[]}>(await fetcher(DRIVE+"/generateIds?count=1&space=drive",
      {headers:auth(token)}),"reserve a backup ID");
    id=result.ids?.[0];
    if(!id) throw Error("Missing backup ID.");
    checkpoint({reservedId:id});
  }
  const check=async()=>{
    const response=await fetcher(DRIVE+"/"+encodeURIComponent(id!)+"?fields=id",{headers:auth(token)});
    if(response.status===404) return false;
    const found=await googleJson<{id:string}>(response,"locate the backup");
    if(found.id!==id) throw new DriveActionNeeded("Review the backup ID.");
    return true;
  };
  const accept=async(response:Response)=>{
    if(response.status===409 && await check()) return id!;
    const file=await googleJson<{id:string}>(response,"take the upload");
    if(file.id!==id) throw new DriveActionNeeded("Review the stored backup ID.");
    return id!;
  };
  const position=(response:Response)=>{
    const range=response.headers.get("range");
    if(!range) return 0;
    const ack=/^bytes=0-(\d+)$/.exec(range);
    const offset=ack?Number(ack[1])+1:NaN;
    if(!Number.isSafeInteger(offset) || offset>size) throw Error("Missing progress.");
    return offset;
  };
  let session=saved.session?sessionAddress(unseal(saved.session)):"";
  let sent=0;
  if(session){
    const probe=await fetcher(session,{method:"PUT",headers:{"content-range":"bytes */"+size},body:Buffer.alloc(0)});
    if(probe.status===404 || probe.status===410){
      if(await check()) return id;
      checkpoint({session:undefined,acknowledged:0});
      session="";
    } else if(probe.status!==308) return accept(probe);
    else {
      sent=position(probe);
      checkpoint({acknowledged:sent});
    }
  } else if(saved.reservedId && await check()) return id;
  if(!session){
    const start=await fetcher("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id",{
      method:"POST",headers:{...auth(token),"content-type":"application/json; charset=UTF-8",
        "x-upload-content-type":"application/octet-stream","x-upload-content-length":String(size)},
      body:JSON.stringify({id,name,parents:[folderId],appProperties:{...owner,assetflow:"backup"}}),
    });
    if(start.status===409 && await check()) return id;
    if(!start.ok) await googleJson(start,"start the upload");
    session=sessionAddress(start.headers.get("location")??"");
    checkpoint({session:seal(session),acknowledged:0});
  }
  const handle=await open(local,"r");
  try{
    while(sent<size){
      const length=Math.min(UPLOAD_PIECE,size-sent);
      const piece=Buffer.alloc(length);
      if((await handle.read(piece,0,length,sent)).bytesRead!==length) throw Error("Incomplete file.");
      const response=await fetcher(session,{method:"PUT",headers:{"content-range":"bytes "+sent+"-"+(sent+length-1)+"/"+size},body:piece});
      if(response.status!==308) return accept(response);
      const next=position(response);
      if(next<=sent || next>sent+length) throw Error("Upload stalled.");
      sent=next;
      checkpoint({acknowledged:sent});
    }
    if(await check()) return id;
    throw Error("Awaiting final acknowledgement.");
  }finally{await handle.close();}
}

export async function verifyUpload(fetcher: Fetch, token:string, folderId:string, id:string, size:number, digest:string) {
  const response = await fetcher(DRIVE+"/"+encodeURIComponent(id)+"?fields=id,parents,trashed,size,sha256Checksum",{headers:auth(token)});
  if(!response.ok) await googleJson(response,"verify the upload");
  const file = await response.json() as {id:string;parents:string[];trashed:boolean;size:string;sha256Checksum:string};
  if (file.id!==id || file.trashed!==false || !file.parents?.includes(folderId) || Number(file.size)!==size || file.sha256Checksum!==digest)
    throw Error("Upload verification pending.");
}

/** Only called after checking the specific journal record and verifying a newer copy. */
export async function trashUpload(fetcher:Fetch,token:string,id:string){
  const result=await googleJson<{id:string;trashed:boolean}>(await fetcher(DRIVE+"/"+encodeURIComponent(id)+"?fields=id,trashed",
    {method:"PATCH",headers:{...auth(token),"content-type":"application/json"},body:JSON.stringify({trashed:true})}),"move an old backup to the bin");
  if(result.id!==id || !result.trashed) throw Error("Could not confirm cleanup.");
}

/** Tells Google to cancel this computer's key. Best effort: unlinking goes ahead even if Google cannot be reached. */
export async function revokeLink(fetcher: Fetch, link: GoogleLink): Promise<boolean> {
  try {
    const response = await fetcher("https://oauth2.googleapis.com/revoke", { method: "POST", redirect:"error",signal:AbortSignal.timeout(15000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: unseal(link.refreshToken) }) });
    return response.ok;
  } catch {
    return false;
  }
}
