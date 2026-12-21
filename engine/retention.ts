import {existsSync,lstatSync,rmSync} from "node:fs";
import path from "node:path";
import {changeJournal,readJournal,inspectCopy,destinationOf,type Copy} from "./backup-journal";
import {retentionCandidates} from "../lib/server/backup/backup-management";
import {trashUpload,verifyUpload,type Fetch,type GoogleLink} from "../lib/server/backup/google-drive";

export function cleanupWarning(){
  changeJournal(j=>{const warning="A previous copy could not be removed. Review backup storage.";
    if(!j.warnings.includes(warning)) j.warnings.push(warning);});
}

export async function trimLocal(dir:string){
  const j=readJournal();
  const {local}=retentionCandidates(j,j.policy.localKeep,j.policy.driveKeep,null);
  for(const c of local){
    try {
      if(path.dirname(c.folder)!==dir || !lstatSync(dir).isDirectory() || !existsSync(c.folder)) throw Error();
      const newer=j.copies.find(x=>x.owned && x.automatic && !x.localRemoved && x.destination===c.destination &&
        x.folderId===c.folderId && x.madeAt>c.madeAt && ["verified","local"].includes(x.state) && !local.includes(x));
      if(!newer || (await inspectCopy(newer.folder)).digest!==newer.digest) throw Error();
      const current=await inspectCopy(c.folder);
      if(!current.automatic || current.digest!==c.digest || readJournal().policy.revision!==j.policy.revision) throw Error();
      rmSync(c.folder,{recursive:true});
      changeJournal(state=>{state.copies.find(x=>x.id===c.id)!.localRemoved=true;});
    }catch{cleanupWarning();}
  }
}

export async function trimRemote(fetcher:Fetch,token:string,link:GoogleLink){
  const j=readJournal();
  const {remote}=retentionCandidates(j,j.policy.localKeep,j.policy.driveKeep,link);
  if(!remote.length || !link.folderId) return;
  const newest=j.copies.filter(c=>c.owned && c.automatic && c.state==="verified" && c.remoteId && !c.remoteRemoved &&
    c.folderId===link.folderId && c.destination===destinationOf(link)).sort((a,b)=>b.madeAt.localeCompare(a.madeAt))[0];
  const verify=(c:Copy)=>verifyUpload(fetcher,token,link.folderId!,c.remoteId!,c.encryptedBytes!,c.encryptedDigest!);
  try{
    if(!newest || remote.includes(newest)) throw Error();
    await verify(newest);
    for(const c of remote){
      await verify(c);
      if(readJournal().policy.revision!==j.policy.revision) return;
      await trashUpload(fetcher,token,c.remoteId!);
      changeJournal(state=>{state.copies.find(x=>x.id===c.id)!.remoteRemoved=true;});
    }
  }catch{cleanupWarning();}
}
