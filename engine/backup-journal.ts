import {randomUUID} from "node:crypto";
import {existsSync,readdirSync} from "node:fs";
import path from "node:path";
import {readLink,readStatus,type GoogleLink} from "../lib/server/backup/google-drive";
import {verifyBackup,sha256} from "./backup";
import {changeJournal,readJournal,destinationOf,type Copy,type Journal} from "./backup-state";
export * from "./backup-state";

export async function inspectCopy(folder:string) {
  const m = await verifyBackup(folder);
  return {digest:await sha256(path.join(folder,"manifest.json")),bytes:m.dump.bytes+m.files.bytes,
    madeAt:m.madeAt, automatic:m.automatic === true};
}

export async function finishCopy(folder:string) {
  const checked = await inspectCopy(folder);
  return changeJournal(j=>{
    const pending = j.creating;
    if (!pending || pending.folder!==folder) throw Error("The backup operation changed. Check history.");
    const record:Copy = {id:randomUUID(), ...checked, ...pending, owned:true, attempts:0,
      state:pending.destination ? "pending":"local"};
    j.copies.push(record);
    if (pending.occurrence) j.lastOccurrence=pending.occurrence;
    delete j.creating;
    return record;
  });
}

/** Import once. A legacy pending pointer is useful evidence, never permission to upload to a new account. */
export async function openJournal(backupsDir:string) {
  const current = readJournal();
  if (current.migrated) return;
  const automatic = path.resolve(backupsDir,"Automatic");
  const status = readStatus();
  const link = readLink();
  const copies:Copy[] = [];
  const warnings:string[] = [];
  const entries = existsSync(automatic) ? readdirSync(automatic,{withFileTypes:true}) : [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^Asset Management backup \d{4}(-\d{2}){5}$/.test(entry.name)) continue;
    const folder = path.join(automatic,entry.name);
    try {
      const checked = await inspectCopy(folder);
      const pending = status.uploadPending===folder && checked.automatic && !!link &&
        (!status.lastUploadEmail || status.lastUploadEmail===link.email) &&
        Date.parse(link.linkedAt)<=Date.parse(checked.madeAt);
      copies.push({id:randomUUID(),folder,...checked,destination:pending?destinationOf(link):null,
        folderId:pending?link?.folderId:undefined, owned:false, attempts:0, state:pending?"pending":"held"});
    } catch { warnings.push("An earlier backup could not be verified. Review the original folder."); }
  }
  if(status.uploadPending && !copies.some(c=>c.folder===status.uploadPending && c.state==="pending"))
    warnings.push("Review the previous pending copy and its destination.");
  changeJournal(j=>{
    if(j.migrated) return;
    j.copies.push(...copies);
    j.warnings.push(...new Set(warnings));
    j.migrated=true;
  });
}

export function waitingCopy(j:Journal, link:GoogleLink|null, now:Date) {
  const destination = destinationOf(link);
  if(!destination || !link) return;
  return j.copies.find(c=>c.destination===destination && (!c.folderId || c.folderId===link.folderId) &&
    (c.state==="pending" || c.state==="checking") && (!c.retryAt || Date.parse(c.retryAt)<=now.getTime()));
}
