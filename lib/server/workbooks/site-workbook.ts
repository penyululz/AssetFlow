import {sql} from "drizzle-orm";
import {createHash} from "node:crypto";
import {fridayOnOrAfter,todayIn} from "../../domain/weeks";
import {parseOpen,parseObserve,runOpen,runObserve,type ObserveInput} from "../actions/inspections";
import type {Actor} from "../auth";
import {rows,type Tx,type Db} from "../db";
import {conflict,forbidden} from "../errors";
import {fileRow,fileBytes} from "../files";
import {getWeek} from "../inspections/inspections";
import {isUuid} from "../query-helpers";
import type {Workbook,Problem} from "./workbook";
import {groupOf} from "./workbook-import";

export type SiteRead={fileId:string;labId:string;week:string};
export type Confirmation=SiteRead & {reviewId:string;digest:string};
type Change={itemId:string;name:string;tag:string;revision:number;groups:ObserveInput["groups"]};
export type SiteReview=SiteRead & {digest:string;room:string;site:string;sheet:string;changes:Change[];problems:Problem[];version:number|null};

const stale=()=>conflict("IMPORT_REVIEW_REQUIRED","The file, mapping or site records changed. Review the workbook again.");
export async function siteUpload(tx:Tx,actor:Actor,payload:unknown){
  const p=(payload??{}) as Record<string,unknown>;
  const {labId,weekEnding:week}=parseOpen({labId:p.labId,weekEnding:p.week});
  if(!isUuid(p.fileId) || week>fridayOnOrAfter(todayIn())) throw stale();
  const file=await fileRow(tx,p.fileId);
  if(file.purpose!=="import" || file.createdBy!==actor.id || file.labId!==labId) throw forbidden("Workbook unavailable.");
  return {labId,week,fileId:file.id};
}

// Bind the plan to the uploader, exact file, site, draft version and current asset versions.
async function stamp(tx:Tx,actor:Actor,p:SiteRead){
  const file=await fileRow(tx,p.fileId);
  const state=rows<{id:string;version:number}>(await tx.execute(sql`
    select id,version from items where lab_id=${p.labId} and archived_at is null order by id`));
  const inspection=rows<{version:number;id:string}>(await tx.execute(sql`
    select id,version from inspections where lab_id=${p.labId} and week_ending=${p.week}`))[0];
  return createHash("sha256").update(JSON.stringify([actor.id,p.fileId,file.sha256,p.labId,p.week,state,inspection])).digest("hex");
}

export async function reviewSite(tx:Tx,actor:Actor,p:SiteRead,book:Workbook,name:string):Promise<SiteReview>{
  const view=await getWeek(tx,actor,p.labId,p.week);
  const problems=[...book.problems];
  const changes=new Map<string,Change>();
  const sheet=book.weeks[0];
  const problem=(message:string,row:number|null=null)=>problems.push({sheet:sheet?.sheet??"",row,message});
  if(!sheet || book.weeks.length!==1 || sheet.weekEnding!==p.week) problem("Use one weekly tab ending on the selected Friday.");
  if(view.inspection && !["draft","returned"].includes(view.inspection.status)) problem("This week is already submitted.");
  if(!sheet?.rows.length) problem("No completed rows to import.");
  const room=sheet?.rows[0]?.room??"";
  if(sheet) for(const row of sheet.rows){
    if(row.room!==room || ![view.lab.code,view.lab.name].some(v=>v.toLowerCase()===row.room.toLowerCase())){
      problem("Room must match this site's name or code.",row.row); continue;
    }
    const matches=view.rows.filter(r=>!r.departed && r.item.name.toLowerCase()===row.item.toLowerCase() &&
      (!row.assetId || r.item.tag.toLowerCase()===row.assetId.toLowerCase()));
    const match=matches[0];
    if(!match || matches.length!==1){problem("Match one listed asset by name and ID.",row.row);continue;}
    if(match.current){problem("This result already exists. No results will be overwritten.",row.row);continue;}
    const {id:itemId,name:itemName,tag,quantity}=match.item;
    const change:Change=changes.get(itemId)??{itemId,name:itemName,tag,revision:match.revision,groups:[]};
    change.groups.push(groupOf(row,name,sheet.sheet,sheet.preparedBy));
    if(change.groups.length>20 || change.groups.reduce((n,g)=>n+g.quantity,0)>quantity)
      problem("These rows exceed the record's quantity or group limit.",row.row);
    changes.set(itemId,change);
  }
  return {...p,room,site:view.lab.name,sheet:sheet?.sheet??"",changes:[...changes.values()],problems,
    version:view.inspection?.version??null,digest:await stamp(tx,actor,p)};
}

async function reviewed(tx:Tx,actor:Actor,p:Confirmation){
  if(!isUuid(p.reviewId)) throw stale();
  const result=rows<{result:SiteReview}>(await tx.execute(sql`
    select result from jobs where id=${p.reviewId} and created_by=${actor.id} and lab_id=${p.labId}
      and kind='workbook.read' and status='done' for update`))[0]?.result;
  if(!result || !result.changes.length || result.problems.length || result.fileId!==p.fileId ||
     result.week!==p.week || result.digest!==p.digest || await stamp(tx,actor,p)!==p.digest) throw stale();
  return result;
}

export async function confirmSite(tx:Tx,actor:Actor,payload:unknown){
  const read=await siteUpload(tx,actor,payload);
  const {reviewId,digest}=payload as Confirmation;
  const confirmation={...read,reviewId,digest};
  await reviewed(tx,actor,confirmation);
  if((await tx.execute(sql`select id from jobs where kind='workbook.import' and payload->>'reviewId'=${reviewId}
    and status in ('running','queued','done')`)).rowCount) throw stale();
  return confirmation;
}

// One transaction records every reviewed result and a restart receipt, or none of them.
export async function applySite(db:Db,id:string,p:Confirmation,guard:(tx:Tx)=>Promise<Actor>){
  await fileBytes(await fileRow(db,p.fileId));
  return db.transaction(async tx=>{
    const actor=await guard(tx);
    const receipt=rows<{result:{recorded:number}|null}>(await tx.execute(sql`select result from jobs where id=${id}`))[0]?.result;
    if(receipt) return {result:receipt,message:"Saved to the draft."};
    await siteUpload(tx,actor,p);
    const review=await reviewed(tx,actor,p);
    const {inspection}=await runOpen(tx,actor,{labId:p.labId,weekEnding:p.week});
    if(review.version!==null && inspection.version!==review.version) throw stale();
    for(const change of review.changes){
      const {itemId,groups,revision}=change;
      if(!(await tx.execute(sql`select id from items where id=${itemId} and lab_id=${p.labId} and archived_at is null for update`)).rowCount) throw stale();
      await runObserve(tx,actor,parseObserve({inspectionId:inspection.id,itemId,groups,expectedRevision:revision}));
    }
    await guard(tx);
    const result={recorded:review.changes.length,week:p.week,labId:p.labId};
    await tx.execute(sql`update jobs set result=${JSON.stringify(result)}::jsonb,done=${result.recorded},total=${result.recorded} where id=${id}`);
    return {result,message:"Saved to the draft."};
  },{isolationLevel:"repeatable read"});
}
