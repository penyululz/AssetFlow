/**
 * Automatic backups (owner, 14 Dec 2026): once a day while AssetFlow is open, the same backup File → Back up the
 * records… makes, into Documents\Asset Management backups\Automatic, keeping the newest 14. When this computer
 * is linked to a Google account, the backup is also locked with the backup password and put in that account's
 * Drive, where the newest 14 are kept too.
 *
 * A failed upload never touches the local backup; it is tried again an hour later. Manual backups are never
 * removed: only folders this file made, in the Automatic folder, are trimmed.
 */
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BACKUP_FILE_EXTENSION, packBackup } from "../lib/server/backup-pack";
import {
  accessToken, backupFolder, backupNowAsked, BACKUPS_KEPT, clearBackupNow, GoogleLinkLost, readClient, readLink, readStatus,
  trimDriveBackups, unseal, uploadFile, writeLink, writeStatus, type Fetch,
} from "../lib/server/google-drive";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
export const AUTOMATIC_PREFIX = "Asset Management backup ";

export type AutoBackupDeps = {
  /** Makes a backup into the new folder given. */
  makeBackup: (folder: string) => Promise<unknown>;
  /** Documents\Asset Management backups, or wherever the desktop program says. */
  backupsDir: string;
  fetcher?: Fetch;
  now?: () => Date;
};

const stamp = (when: Date) => when.toISOString().replace(/[:T]/g, "-").slice(0, 19);
const ago = (now: Date, iso: string | undefined) => (iso ? now.getTime() - new Date(iso).getTime() : Number.POSITIVE_INFINITY);

/** Removes the automatic backups past the newest `keep`. Only folders named as this file names them are touched. */
export function trimLocalBackups(automaticDir: string, keep = BACKUPS_KEPT): string[] {
  if (!existsSync(automaticDir)) return [];
  const made = readdirSync(automaticDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(AUTOMATIC_PREFIX) && /\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const old = made.slice(keep);
  for (const name of old) rmSync(path.join(automaticDir, name), { recursive: true, force: true });
  return old;
}

/** One look: makes a backup if one is due, then uploads the newest if it is not in Drive yet. */
export async function autoBackupTick(deps: AutoBackupDeps): Promise<{ made?: string; uploaded?: string; error?: string }> {
  const now = deps.now?.() ?? new Date();
  const fetcher = deps.fetcher ?? ((...args: Parameters<Fetch>) => fetch(...args));
  const asked = backupNowAsked();
  let status = readStatus();
  const result: { made?: string; uploaded?: string; error?: string } = {};
  const automaticDir = path.join(deps.backupsDir, "Automatic");

  const due = asked || (ago(now, status.lastLocalAt) >= DAY && ago(now, status.lastAttemptAt) >= HOUR);
  if (due) {
    clearBackupNow();
    writeStatus({ lastAttemptAt: now.toISOString() });
    const folder = path.join(automaticDir, `${AUTOMATIC_PREFIX}${stamp(now)}`);
    try {
      mkdirSync(automaticDir, { recursive: true });
      await deps.makeBackup(folder);
      trimLocalBackups(automaticDir);
      writeStatus({ lastLocalAt: now.toISOString(), lastLocalFolder: folder, lastError: undefined, lastErrorAt: undefined });
      result.made = folder;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeStatus({ lastError: `The automatic backup was not made: ${message}`, lastErrorAt: now.toISOString() });
      return { error: message };
    }
    status = readStatus();
  }

  const link = readLink();
  const client = readClient();
  const latest = status.lastLocalFolder;
  const inDrive = !!status.lastUploadAt && status.lastUploadEmail === link?.email && ago(new Date(status.lastUploadAt), status.lastLocalAt) >= 0;
  if (!link || !client || !latest || !existsSync(latest) || inDrive) return result;
  // After a failed upload, wait an hour, unless a new backup was just made.
  if (!result.made && ago(now, status.lastErrorAt) < HOUR) return result;

  const locked = path.join(os.tmpdir(), `assetflow-upload-${process.pid}-${Date.now()}${BACKUP_FILE_EXTENSION}`);
  try {
    await packBackup(latest, locked, unseal(link.password));
    const token = await accessToken(fetcher, client, link);
    const folderId = await backupFolder(fetcher, token, link.folderId);
    if (folderId !== link.folderId) writeLink({ ...link, folderId });
    const name = `AssetFlow backup ${path.basename(latest).slice(AUTOMATIC_PREFIX.length)}${BACKUP_FILE_EXTENSION}`;
    await uploadFile(fetcher, token, folderId, locked, name);
    await trimDriveBackups(fetcher, token, folderId);
    writeStatus({ lastUploadAt: now.toISOString(), lastUploadName: name, lastUploadEmail: link.email, uploadPending: undefined, lastError: undefined, lastErrorAt: undefined });
    result.uploaded = name;
  } catch (error) {
    const message = error instanceof GoogleLinkLost ? error.message : `The copy did not reach Google Drive: ${error instanceof Error ? error.message : String(error)}`;
    writeStatus({ uploadPending: latest, lastError: message, lastErrorAt: now.toISOString() });
    result.error = message;
  } finally {
    rmSync(locked, { force: true });
    rmSync(`${locked}.partial`, { force: true });
  }
  return result;
}

/** Looks once a minute, starting two minutes after AssetFlow opens. Returns a function that stops it. */
export function startAutoBackups(deps: AutoBackupDeps): () => void {
  let running = false;
  const look = () => {
    if (running) return;
    running = true;
    autoBackupTick(deps)
      .then((outcome) => {
        if (outcome.made) console.log(`[backup] automatic backup made in ${outcome.made}`);
        if (outcome.uploaded) console.log(`[backup] copied to Google Drive as ${outcome.uploaded}`);
        if (outcome.error) console.error(`[backup] ${outcome.error}`);
      })
      .catch((error: unknown) => console.error("[backup] the automatic backup stopped", error))
      .finally(() => (running = false));
  };
  const first = setTimeout(look, 2 * 60_000);
  const timer = setInterval(look, 60_000);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
