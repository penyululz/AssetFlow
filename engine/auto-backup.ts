/**
 * Automatic backups (owner, 14 Dec 2026): once a day while AssetFlow is open, the same backup File → Back up the
 * records… makes, into Documents\Asset Management backups\Automatic, keeping the newest 14. When this computer
 * is linked to a Google account, the backup is also locked with the backup password and put in that account's
 * Drive, where the newest 14 are kept too.
 *
 * The journal keeps a separate pending entry for every copy. Local retention skips unresolved copies.
 */
import { sha256 } from "./backup";
import { statSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { backupProblems } from "../lib/domain/backup-problems";
import { googleDir,DriveActionNeeded,RetryDrive } from "../lib/server/backup/google-drive";
import { changeJournal, destinationOf, finishCopy, inspectCopy, openJournal, readJournal, waitingCopy, withWorker } from "./backup-journal";
import path from "node:path";
import { BACKUP_FILE_EXTENSION, packBackup } from "../lib/server/backup/backup-pack";
import {
  accessToken, backupFolder, backupNowAsked, clearBackupNow, GoogleLinkLost, readClient, readLink, usableLink, readStatus,
  verifyUpload, unseal, uploadFile, writeLink, writeStatus, type Fetch,
} from "../lib/server/backup/google-drive";

import {trimLocal,trimRemote,cleanupWarning} from "./retention";
import { schedule } from "./backup-schedule";
import { randomUUID } from "node:crypto";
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
const ago = (now: Date, iso: string | undefined) => {
  const elapsed = now.getTime() - Date.parse(iso ?? "");
  return elapsed >= 0 ? elapsed : Number.POSITIVE_INFINITY;
};

/** Recover a completed snapshot before scheduling another. Each copy keeps its original destination. */
export async function autoBackupTick(deps: AutoBackupDeps): Promise<{ made?: string; uploaded?: string; error?: string }> {
  return (await withWorker(deps.now ?? (()=>new Date()),()=>runTick(deps))) ?? {};
}

async function runTick(deps:AutoBackupDeps) {
  const now = deps.now?.() ?? new Date();
  const provider = deps.fetcher ?? fetch;
  const result: { made?: string; uploaded?: string; error?: string } = {};
  const automaticDir = path.resolve(deps.backupsDir,"Automatic");
  await openJournal(deps.backupsDir);
  const link = usableLink();
  const destination = destinationOf(link);
  const unfinished = readJournal().creating;
  if (unfinished && existsSync(path.join(unfinished.folder,"manifest.json"))) {
    const copy = await finishCopy(unfinished.folder);
    writeStatus({lastLocalAt:copy.madeAt,lastLocalFolder:copy.folder});
  }
  else if(unfinished) changeJournal(j=>{delete j.creating;});
  const asked = backupNowAsked();
  const status = readStatus();
  const missing = !status.lastLocalFolder || !existsSync(path.join(status.lastLocalFolder,"manifest.json")) || !existsSync(path.join(status.lastLocalFolder,"database.dump"));
  const journal=readJournal();
  const previous=status.lastLocalAt && Number.isFinite(Date.parse(status.lastLocalAt))
    ? schedule(journal.policy,new Date(status.lastLocalAt)).due : undefined;
  const preview=schedule(journal.policy,now,journal.lastOccurrence ?? previous);
  changeJournal(j=>{ j.nextRun=preview.next; });
  const due = asked || ((!!preview.due || (missing && !!status.lastLocalFolder)) && ago(now,status.lastAttemptAt)>=HOUR);
  if (due) {
    const base=path.join(automaticDir,AUTOMATIC_PREFIX+stamp(now));
    const folder=asked ? base+"-manual-"+randomUUID() : existsSync(base) ? base+"-"+randomUUID() : base;
    const claimed = changeJournal(j=>{
      if (j.creating) return false;
      j.creating={folder,madeAt:now.toISOString(),destination,folderId:link?.folderId,automatic:!asked,occurrence:preview.due};
      j.missed=[...new Set([...j.missed,...preview.missed])];
      return true;
    });
    if (!claimed) return result;
    clearBackupNow();
    writeStatus({lastAttemptAt:now.toISOString()});
    try {
      mkdirSync(automaticDir,{recursive:true});
      await deps.makeBackup(folder);
      await finishCopy(folder);
      changeJournal(j=>{ j.nextRun=schedule(j.policy,now,j.lastOccurrence).next; });
      writeStatus({lastLocalAt:now.toISOString(),lastLocalFolder:folder,lastError:undefined,lastErrorAt:undefined});
      result.made=folder;
    } catch (cause) {
      changeJournal(j=>{ if(j.creating?.folder===folder && !existsSync(path.join(folder,"manifest.json"))) delete j.creating; });
      const error = backupProblems.local;
      writeStatus({lastError:error,lastErrorAt:now.toISOString()});
      return {error:cause instanceof Error ? cause.message : error};
    }
    await trimLocal(automaticDir);
  }

  const pause=readJournal().policy.pauseUntil;
  if(pause==="forever" || (pause && Date.parse(pause)>now.getTime())) return result;
  const client = readClient();
  const pending = waitingCopy(readJournal(),link,now);
  if(!pending || !link || !client) return result;
  changeJournal(j=>{j.lease!.copyId=pending.id;});
  const queue=path.join(googleDir(),"queue");
  const locked=path.join(queue,pending.id+BACKUP_FILE_EXTENSION);
  const fetcher:Fetch=(url,init)=>{
    const current=readJournal();
    const until=current.policy.pauseUntil;
    const active=readLink();
    if(!active || destinationOf(active)!==destination || (link.folderId && link.folderId!==active.folderId) ||
      until==="forever" || (until && Date.parse(until)>now.getTime())) throw Error("Transfer paused.");
    return provider(url,{...init,redirect:"error",signal:AbortSignal.timeout(60000)});
  };
  try {
    const checked = await inspectCopy(pending.folder);
    if(checked.digest!==pending.digest) throw new DriveActionNeeded("Review the changed local copy.");
    if(!pending.remoteId){
      mkdirSync(queue,{recursive:true,mode:0o700});
      if(!pending.encryptedDigest){
        // No transfer can start until the exact artifact is journalled.
        rmSync(locked+".partial",{force:true});
        rmSync(locked,{force:true});
        await packBackup(pending.folder,locked,unseal(link.password));
        pending.encryptedDigest=await sha256(locked);
        pending.encryptedBytes=statSync(locked).size;
        changeJournal(j=>{
          const copy=j.copies.find(c=>c.id===pending.id)!;
          copy.encryptedDigest=pending.encryptedDigest;
          copy.encryptedBytes=pending.encryptedBytes;
        });
      }else if(!existsSync(locked) || statSync(locked).size!==pending.encryptedBytes || await sha256(locked)!==pending.encryptedDigest){
        throw new DriveActionNeeded("Review the changed encrypted file.");
      }
    }
    const token = await accessToken(fetcher,client,link);
    const folderId = await backupFolder(fetcher,token,link.folderId);
    if(destinationOf(readLink())!==destination) throw Error("Destination changed");
    if(folderId!==link.folderId) writeLink({...link,folderId});
    changeJournal(j=>{
      for(const c of j.copies) if(c.destination===destination && !c.folderId) c.folderId=folderId;
    });
    const name = "AssetFlow backup "+path.basename(pending.folder).slice(AUTOMATIC_PREFIX.length)+BACKUP_FILE_EXTENSION;
    const encryptedDigest = pending.encryptedDigest!;
    const encryptedBytes = pending.encryptedBytes!;
    const {installation,workspace}=readJournal();
    const remoteId = pending.remoteId ?? await uploadFile(fetcher,token,folderId,locked,name,pending,
      progress=>changeJournal(j=>{Object.assign(j.copies.find(c=>c.id===pending.id)!,progress);}),
      {installation,workspace,copy:pending.id,digest:encryptedDigest});
    changeJournal(j=>{
      const c=j.copies.find(row=>row.id===pending.id)!;
      if(c.state==="held" || destinationOf(readLink())!==destination) throw Error("Destination changed.");
      c.remoteId=remoteId;
      c.acknowledged=encryptedBytes;
      delete c.session;
      c.encryptedDigest=encryptedDigest;
      c.encryptedBytes=encryptedBytes;
      c.state="checking";
      c.uploadedAt=now.toISOString();
      delete c.problem;
      delete c.retryAt;
    });
    await verifyUpload(fetcher,token,folderId,remoteId,encryptedBytes,encryptedDigest);
    changeJournal(j=>{
      const c=j.copies.find(c=>c.id===pending.id)!;
      if(c.state!=="checking" || destinationOf(readLink())!==destination) throw Error("Destination changed.");
      c.state="verified";
    });
    result.uploaded=name;
    try{
      rmSync(locked,{force:true});
      await trimLocal(automaticDir);
      await trimRemote(fetcher,token,{...link,folderId});
    }catch{cleanupWarning();}
    writeStatus({lastUploadAt:now.toISOString(),lastUploadName:name,lastUploadEmail:link.email,
      uploadPending:readJournal().copies.find(c=>c.state==="pending")?.folder,lastError:undefined,lastErrorAt:undefined});
  } catch (e) {
    const error = e instanceof GoogleLinkLost ? backupProblems.reconnect : e instanceof DriveActionNeeded ? e.message : "The copy did not reach Google Drive. Check the connection and retry.";
    changeJournal(j=>{
      const c=j.copies.find(row=>row.id===pending.id)!;
      if(c.state==="held") return;
      c.attempts++;
      c.problem=error;
      if(e instanceof DriveActionNeeded){
        c.state="failed";
        delete c.retryAt;
      }else{
        const base=Math.min(6*HOUR,2**Math.min(c.attempts-1,8)*5*60000);
        const delay=Math.max(e instanceof RetryDrive?e.afterMs:0,Math.round(base*(0.8+Math.random()*0.2)));
        c.retryAt=new Date(now.getTime()+Math.min(delay,86400000)).toISOString();
      }
    });
    writeStatus({uploadPending:pending.folder,lastError:error,lastErrorAt:now.toISOString()});
    result.error=error;
  }
  return result;
}

/** Run once on startup, then every minute. Drain outstanding work before stopping the database. */
export function startAutoBackups(deps:AutoBackupDeps) {
  let running:Promise<void>|undefined;
  const look=()=>{
    if(running) return;
    running=autoBackupTick(deps).then(result=>{
      if(result.error) console.error("[backup] Check backup history for the latest failure.");
    }).catch(()=>console.error("[backup] The automatic backup stopped."))
      .finally(()=>{ running=undefined; });
  };
  const timer=setInterval(look,60000);
  timer.unref();
  look();
  return async ()=>{clearInterval(timer); await running;};
}
