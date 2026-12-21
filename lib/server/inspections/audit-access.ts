import { sql } from "drizzle-orm";
import { rows,type Tx } from "../db";
import { forbidden } from "../errors";
import { placesGuard } from "../guards";
import { requirePermission, type Principal } from "../principal";
import { getAuditRoom,type AuditRoomInput } from "./asset-audits";

function unavailable():never { throw forbidden("Audit unavailable.","NOT_ALLOWED"); }

export async function auditSite(tx:Tx,{auditId}:{auditId:string}) {
  const found=rows<{lab:string}>(await tx.execute(sql`select lab_id as lab from audits where id=${auditId} for update`))[0];
  return found?.lab ?? unavailable();
}

export async function lockAuditLine(tx:Tx,input:{auditId:string;lineId:string;version?:number}){
  if(input.version!==undefined) await placesGuard(tx);
  const lab=await auditSite(tx,input);
  const found=await tx.execute(sql`select i.id from audit_lines l join items i on i.id=l.item_id
    where l.audit_id=${input.auditId} and l.id=${input.lineId} and i.lab_id=${lab} for update of i`);
  if(!found.rowCount) unavailable();
  return lab;
}

export async function checkAuditMove(tx:Tx,p:Principal,input:{auditId:string}){
  requirePermission(p,"inventory.edit",await auditSite(tx,input));
}

// A replay may be much later, when a scanned item has changed site.
export async function auditReplay(tx:Tx,p:Principal,action:string,input:unknown,result:Record<string,unknown>){
  const ref=input as AuditRoomInput;
  if(action.startsWith("audit.room.")) return {room:await getAuditRoom(tx,p.actor,ref.auditId,ref.placeId,true)};
  const line=result.line as {itemId?:string}|undefined;
  if(line?.itemId){
    const found=await tx.execute(sql`select i.id from items i join audits a on a.lab_id=i.lab_id
      where a.id=${ref.auditId} and i.id=${line.itemId} for share of i`);
    if(!found.rowCount) unavailable();
  }
  return result;
}
