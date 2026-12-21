import { sql } from "drizzle-orm";
import { can } from "@/lib/domain/permissions";
import { rows,type Tx } from "../db";
import { forbidden } from "../errors";
import { hostedItem,type ItemDetail } from "./inventory";
import { requirePermission,type Principal } from "../principal";
import type { AttachmentAddInput } from "./item-attachments";

export function profile(d:ItemDetail,p:Principal) {
  const hasMoney=can(p.grants,"finance.view",d.labId);
  const edit=can(p.grants,"inventory.edit",d.labId);
  const {mainPhotoFileId,person,place,productType,createdBy,customValues,specs}=d;
  return {
    ...hostedItem(d),stockWrite:d.tracking==="stock" && can(p.grants,"stock.adjust",d.labId),mainPhotoFileId,person,place,productType,createdBy,customValues,specs,edit,
    attachments:d.attachments.filter(a=>!a.removedAt && (a.kind!=="document" || a.documentType==="manual" || hasMoney))
      .map(({id,fileId,kind,documentType,name,caption,mime})=>({id,fileId,kind,documentType,name,caption,mime})),
    acquisition:hasMoney?{purchase:d.purchase,date:d.purchaseDate,warranty:d.warranty,edit:edit && can(p.grants,"finance.edit",d.labId)}:null
  };
}
export type SharedProfile=ReturnType<typeof profile>;

export async function attachmentSite(tx:Tx,{id}:{id:string}) {
  return rows<{lab:string}>(await tx.execute(sql`select i.lab_id as lab from items i join item_attachments a on a.item_id=i.id
    where a.id=${id} for update of i`))[0]?.lab ?? null;
}

export async function checkUpload(tx:Tx,p:Principal,input:AttachmentAddInput) {
  const row=rows<{lab:string}>(await tx.execute(sql`select i.lab_id as lab from items i join files f on f.lab_id=i.lab_id
    where i.id=${input.itemId} and f.id=${input.fileId} and f.created_by=${p.actor.id} and f.purpose='item'`))[0];
  if(!row) throw forbidden("Choose your own upload for this site.","NOT_ALLOWED");
  if(input.kind==="document" && input.documentType!=="manual") requireMoney(p,row.lab);
}

function requireMoney(p:Principal,lab:string) {
  requirePermission(p,"finance.view",lab);
  requirePermission(p,"finance.edit",lab);
}

export async function checkAttachment(tx:Tx,p:Principal,{id}:{id:string}) {
  const row=rows<{lab:string;restricted:boolean}>(await tx.execute(sql`select i.lab_id as lab,
    a.kind='document' and a.document_type is distinct from 'manual' as restricted from items i
    join item_attachments a on a.item_id=i.id where a.id=${id}`))[0];
  if(row?.restricted) requireMoney(p,row.lab);
}

export async function checkAcquisition(tx:Tx,p:Principal,{id}:{id:string}) {
  const row=rows<{lab:string}>(await tx.execute(sql`select lab_id as lab from items where id=${id}`))[0]!;
  requireMoney(p,row.lab);
}

export async function checkDirectory(_tx:Tx,p:Principal) {
  requirePermission(p,"people.view",null);
}
