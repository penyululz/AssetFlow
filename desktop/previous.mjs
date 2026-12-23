/**
 * Records from an earlier installation.
 *
 * Uninstalling moves them to %LOCALAPPDATA%\AssetManagement-previous (build/records.nsh). A first installation leaves
 * first-install.txt beside the application; an update does not. The first start after a first installation asks
 * whether to use what it finds. Nothing here deletes records: they are only renamed.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const read = (file) => { try { return readFileSync(file, "utf8").trim(); } catch { return ""; } };
const time = (...files) => { for (const file of files) try { return statSync(file).mtimeMs; } catch { /* The next one. */ } return 0; };
const folders = (folder) => { try { return readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(folder, e.name)); } catch { return []; } };
const holdsRecords = (folder) => existsSync(path.join(folder, "config", "settings.json"));
/** The database writes this file when it stops, so it says when the records were last used. */
const lastUsed = (folder) => time(path.join(folder, "pgdata", "global", "pg_control"), path.join(folder, "config", "settings.json"));

export function findPrevious({ install, dataDir, backups }) {
  const installation = read(path.join(install, "first-install.txt"));
  const store = dataDir + "-previous";
  if (!installation || read(path.join(store, "answered.txt")) === installation) return null;
  const records = [dataDir, ...folders(store)].filter(holdsRecords).map((folder) => ({ folder, at: lastUsed(folder) })).sort((a, b) => b.at - a.at);
  const copies = [...folders(backups), ...folders(path.join(backups, "Automatic"))]
    .filter((folder) => existsSync(path.join(folder, "manifest.json")) && existsSync(path.join(folder, "database.dump")))
    .map((folder) => ({ folder, at: time(path.join(folder, "manifest.json")) })).sort((a, b) => b.at - a.at);
  return { installation, store, records: records.slice(0, 3), backup: records.length ? null : copies[0] ?? null };
}

/** Puts the chosen folder in place. Records already there are put away first, and put back if the second step fails. */
export function useRecords({ store, dataDir, folder, now = new Date() }) {
  if (folder === dataDir) return;
  mkdirSync(store, { recursive: true });
  let aside = null;
  if (existsSync(dataDir)) {
    aside = path.join(store, "kept-" + now.toISOString().replace(/[:.]/g, "-"));
    renameSync(dataDir, aside);
  }
  if (!folder) return;
  try {
    renameSync(folder, dataDir);
  } catch (error) {
    if (aside) renameSync(aside, dataDir);
    throw error;
  }
}

/** Asks once for each first installation. Returns "cancel", or the backup folder to restore, or null. */
export async function askAboutPrevious({ dialog, install, dataDir, backups }) {
  const found = findPrevious({ install, dataDir, backups });
  if (!found) return null;
  const { installation, store, records, backup } = found;
  const date = (at) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  let folder = null;
  let restore = null;
  if (records.length || backup) {
    const uses = records.length === 1 ? ["Use these records"] : records.length ? records.map(({ at }) => "Use records from " + date(at)) : ["Restore this backup"];
    const buttons = [...uses, "Start empty", "Cancel"];
    const { response } = await dialog.showMessageBox({
      type: "question", title: "AssetFlow", noLink: true, defaultId: 0, cancelId: buttons.length - 1, buttons,
      message: records.length ? "Use your earlier records?" : "Use your earlier backup?",
      detail: (records.length ? `AssetFlow was on this computer before. Its records were last used on ${date(records[0].at)}.` : `A backup from ${date(backup.at)} is in your Documents folder.`)
        + "\n\nIf you start empty, nothing is deleted. The earlier copy stays on this computer.",
    });
    if (response === buttons.length - 1) return "cancel";
    if (response < uses.length) {
      if (records.length) folder = records[response].folder;
      else restore = backup.folder;
    }
    useRecords({ store, dataDir, folder });
  }
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, "answered.txt"), installation);
  return restore;
}
