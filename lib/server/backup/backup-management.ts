import {createHash} from "node:crypto";
import {z} from "zod";
import {changeJournal,destinationOf,readJournal,type Copy,type Journal} from "../../../engine/backup-state";
import {schedule} from "../../../engine/backup-schedule";
import {isTimeZone} from "../../domain/zone";
import {conflict,validation} from "../errors";
import {readLink,seal,usableLink,writeLink,type GoogleLink} from "./google-drive";

export const scheduleInput=z.object({
  zone:z.string().refine(isTimeZone),time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  weekdays:z.array(z.number().int().min(0).max(6)).min(1).max(7),
}).strict();
const target=z.number().int().min(1).max(365);
const settings=scheduleInput.extend({localKeep:target,driveKeep:target,revision:z.number().int()});
const stale=()=>conflict("BACKUP_CHANGED","Backup settings or copies changed. Review them again.");
const accountKey=(link:GoogleLink)=>link.subject?createHash("sha256").update(link.subject).digest("hex"):undefined;

export function retentionCandidates(j:Journal,localKeep:number,driveKeep:number,link:GoogleLink|null){
  const eligible=j.copies.filter(c=>c.owned && c.automatic && (c.state==="verified" || c.state==="local"))
    .sort((a,b)=>b.madeAt.localeCompare(a.madeAt));
  const local:Copy[]=[];
  const seen=new Map<string,number>();
  const pinned=new Set<string>();
  for(const c of eligible){
    if(c.localRemoved) continue;
    const key=JSON.stringify([c.destination,c.folderId]);
    const count=seen.get(key)??0;
    seen.set(key,count+1);
    if(c.state==="verified" && !pinned.has(key)){pinned.add(key);continue;}
    if(count>=Math.max(1,localKeep)) local.push(c);
  }
  const remote=link?.folderId ? eligible.filter(c=>c.state==="verified" && !c.remoteRemoved && c.remoteId &&
    c.encryptedDigest && c.encryptedBytes && c.destination===destinationOf(link) && c.folderId===link.folderId)
    .slice(Math.max(1,driveKeep)) : [];
  return {local,remote};
}

export function history(j=readJournal()){
  return {policy:j.policy,missed:j.missed,nextRun:j.nextRun,warnings:j.warnings,lastTest:j.lastTest?.at,
    copies:j.copies.slice().reverse().map(c=>({
      id:c.id,at:c.madeAt,state:c.state,automatic:c.automatic,bytes:c.bytes,problem:c.problem,retryAt:c.retryAt,
      testedAt:j.lastTest && j.lastTest.digest===c.digest ? j.lastTest.at : undefined,
      localRemoved:c.localRemoved,remoteRemoved:c.remoteRemoved,uploadedAt:c.uploadedAt,
      working:j.lease?.copyId===c.id && j.lease.expires>Date.now() && (c.state==="pending"||c.state==="checking"),
      transferBytes:c.encryptedBytes,sentBytes:c.acknowledged,
      progress:c.encryptedBytes?Math.floor(100*(c.acknowledged??0)/c.encryptedBytes):0,
    }))};
}

export function holdUploads(j:Journal,link:GoogleLink){
  for(const c of j.copies) if(c.destination===destinationOf(link) && ["pending","failed","checking"].includes(c.state)){
    c.state="held";c.accountKey=accountKey(link);delete c.session;
    c.problem="Reconnect the original account or keep this copy locally.";
  }
}

export function manageBackup(body:Record<string,unknown>){
  const {action}=body;
  const link=readLink();
  return changeJournal(j=>{
    if(action==="preview" || action==="save"){
      const {action:_,proof:expected,...input}=body;
      const parsed=settings.safeParse(input);
      if(!parsed.success) throw validation([{path:"policy",message:"Choose a valid schedule and keep between 1 and 365 copies."}]);
      const policy=parsed.data;
      if(policy.revision!==j.policy.revision) throw stale();
      const {local,remote}=retentionCandidates(j,policy.localKeep,policy.driveKeep,link);
      const proof=createHash("sha256").update(JSON.stringify([policy,local.map(c=>c.id),remote.map(c=>c.id),destinationOf(link)])).digest("hex");
      if(action==="preview") return {proof,local:local.length,remote:remote.length};
      if(expected!==proof) throw stale();
      Object.assign(j.policy,policy);
      j.nextRun=schedule(j.policy,new Date(),j.lastOccurrence).next;
    }else if(action==="pause"){
      if(!["hour","day","forever"].includes(String(body.duration))) throw stale();
      j.policy.pauseUntil=body.duration==="forever"?"forever":new Date(Date.now()+(body.duration==="day"?86400:3600)*1000).toISOString();
    }else if(action==="resume"){
      delete j.policy.pauseUntil;
    }else if(action==="rotate"){
      if(!link || !usableLink() || typeof body.password!=="string" || body.password.trim().length<10 ||
        body.password.length>1024 || body.password!==body.confirm || body.saved!==true)
        throw validation([{path:"password",message:"Enter the same new password twice and confirm safe storage."}]);
      if(j.copies.some(c=>c.destination===destinationOf(link) && !c.encryptedDigest && ["pending","failed"].includes(c.state)))
        throw conflict("WAIT","Finish the waiting backups before changing the password.");
      writeLink({...link,password:seal(body.password)});
    }else if(action==="hold"){
      if(link)holdUploads(j,link);
    }else if(action==="retry" || action==="keep"){
      const c=j.copies.find(row=>row.id===body.id);
      if(!c || !["pending","failed","held","checking"].includes(c.state) || c.localRemoved) throw stale();
      if(j.lease && j.lease.expires>Date.now()) throw conflict("BUSY","A backup is running. Try again when it finishes.");
      if(action==="keep"){
        c.state="local";c.automatic=false;c.destination=null;
        delete c.session;
      }else{
        if(!link || !c.destination || (c.destination!==destinationOf(link) && !(c.accountKey && c.accountKey===accountKey(link))) ||
          (c.folderId && link.folderId && c.folderId!==link.folderId)) throw stale();
        if(c.folderId && !link.folderId) writeLink({...link,folderId:c.folderId});
        c.destination=destinationOf(link);
        c.state=c.remoteId?"checking":"pending";
      }
      delete c.problem;delete c.retryAt;
    }else throw stale();
    j.policy.revision++;
  });
}
