import { sql } from "drizzle-orm";
import { z } from "zod";
import { fingerprint } from "@/lib/domain/fingerprint";
import { getItemRow } from "./inventory";
import { runItemUpdate, runItemArchive, runItemRestore, type ItemIdInput } from "../actions/item-edit";
import { rows, type Tx } from "../db";
import { deletePlan } from "../delete";
import { conflict, forbidden, validation } from "../errors";
import { partsGuard } from "../guards";
import { requirePermission, type Principal } from "../principal";
import type { Actor } from "../auth";

const bulk=z.object({items:z.array(z.object({id:z.uuid(),expectedVersion:z.number().int()})).min(1).max(100),archived:z.boolean()});
type Bulk=z.infer<typeof bulk>;

export function parseBulkArchive(payload:unknown) {
  const value=bulk.safeParse(payload);
  if(!value.success || new Set(value.data.items.map(i=>i.id.toLowerCase())).size!==value.data.items.length)
    throw validation([{path:"items",message:"Select 1 to 100 different assets."}]);
  return value.data;
}

export async function lockArchive(tx:Tx,input:ItemIdInput) {
  await partsGuard(tx);
  return rows<{lab:string}>(await tx.execute(sql`select lab_id as lab from items where id=${input.id} for update`))[0]?.lab ?? null;
}

export async function lockDelete(tx:Tx,input:ItemIdInput) {
  const lab=await lockArchive(tx,input);
  // A successful delete no longer has an item row. The append-only audit keeps the original site for replay.
  return lab ?? rows<{lab:string}>(await tx.execute(sql`select lab_id as lab from audit_events
    where entity='item' and action='item.delete' and entity_id=${input.id} order by id desc limit 1`))[0]?.lab ?? null;
}

export async function lockBulk(tx:Tx,input:Pick<Bulk,"items">){
  await partsGuard(tx);
  const found=rows<{lab:string}>(await tx.execute(sql`select lab_id as lab from items
    where id in (${sql.join(input.items.map(i=>sql`${i.id}::uuid`),sql`,`)}) order by id for update`));
  if(found.length!==input.items.length || new Set(found.map(r=>r.lab)).size!==1)
    throw forbidden("Choose assets from a single permitted site.","NOT_ALLOWED");
  return found[0]!.lab;
}

export async function bulkArchive(tx:Tx,actor:Actor,input:Bulk) {
  const run=input.archived?runItemArchive:runItemRestore;
  const items=[];
  for(const item of input.items) items.push((await run(tx,actor,item)).item);
  return {items};
}

export async function siteForCreate(tx:Tx,input:{labId:string}){
  const found=await tx.execute(sql`select id from labs where id=${input.labId} and archived_at is null for share`);
  if(!found.rowCount) throw forbidden("Choose an active site.","NOT_ALLOWED");
  return input.labId;
}

export async function deletionReview(tx:Tx,p:Principal,id:string) {
  const item=rows<{version:number;lab:string}>(await tx.execute(sql`select version,lab_id as lab from items where id=${id} for share`))[0];
  if(!item) throw forbidden("Asset unavailable.");
  requirePermission(p,"inventory.delete",item.lab);
  requirePermission(p,"inventory.view",item.lab);
  const plan=await deletePlan(tx,p.actor,"item",id);
  return {plan,review:fingerprint("item.delete",{version:item.version,plan})};
}

export async function requireReviewedDeletion(tx:Tx,p:Principal,payload:unknown) {
  const data=payload as {id:string;review?:string};
  const {review}=await deletionReview(tx,p,data.id);
  if(data.review!==review) throw conflict("VERSION_CONFLICT","Review the current deletion preview first.");
}

export function parseBulkEdit(payload:unknown){
  const data=payload as {items?:unknown;location?:unknown};
  const {items}=parseBulkArchive({items:data?.items,archived:false});
  if(typeof data.location!=="string" || !data.location.trim() || data.location.length>120)
    throw validation([{path:"location",message:"Enter a location up to 120 characters."}]);
  return {items,location:data.location.trim()};
}

export async function bulkEdit(tx:Tx,actor:Actor,input:ReturnType<typeof parseBulkEdit>){
  const items=[];
  for(const ref of input.items){
    const row=await getItemRow(tx,ref.id);
    if(!row || row.archived || row.inTransit) throw conflict("NOT_AVAILABLE","Choose active assets at this site.");
    items.push((await runItemUpdate(tx,actor,{...ref,name:row.name,serial:row.serial??undefined,
      model:row.model??undefined,location:input.location},true)).item);
  }
  return {items};
}
