import {sql} from "drizzle-orm";
import {timeZone} from "../../domain/zone";
import {todayIn} from "../../domain/weeks";
import {can,type Permission} from "../../domain/permissions";
import type {Principal} from "../principal";
import {rows,snapshot,type Db} from "../db";
import {buildPeriodReport,parsePeriod} from "./period";
import {forbidden} from "../errors";

export async function dashboard(db:Db,p:Principal,lab:string,from?:string,to?:string){
  const today=todayIn(),zone=timeZone();
  const dates=parsePeriod(lab,from??today.slice(0,7)+"-01",to??today);
  if(p.kind!=="account" || !p.grants.some(g=>!g.labId || g.labId===lab)) throw forbidden("Choose an authorised site.");
  const has=(key:Permission)=>can(p.grants,key,lab);
  const inventoryAccess=has("inventory.view"),repairs=has("repairs.work");
  return snapshot(db,async tx=>{
    if(!(await tx.execute(sql`select id from labs where id=${lab} and archived_at is null`)).rowCount) throw forbidden("Choose an active site.");
    const inventory=inventoryAccess?rows<{id:string;tag:string;name:string;quantity:number}>(await tx.execute(sql`
      select i.id,i.tag,n.name,i.quantity from items i join item_names n on n.id=i.name_id
      where i.lab_id=${lab} and i.tracking<>'stock' and i.lifecycle='active' and i.archived_at is null order by i.tag`)):null;
    const downtime=repairs?rows<{id:string;title:string;tag:string}>(await tx.execute(sql`
      select w.id,w.title,i.tag from work_orders w join items i on i.id=w.item_id
      where i.lab_id=${lab} and w.downtime_since is not null order by w.downtime_since`)):null;
    const period=inventoryAccess && (has("reports.view")||repairs)?await buildPeriodReport(tx,p.actor,lab,dates.from,dates.to):null;
    const weekly=has("reports.view")?period:null;
    const requests=has("loans.request")?rows<{ref:string;status:string}>(await tx.execute(sql`
      select 'RQ-'||r.number as ref,r.status from checkout_requests r join items i on i.id=r.item_id
      where i.lab_id=${lab} and r.requester_id=${p.actor.id} and (r.created_at at time zone ${zone})::date between ${dates.from} and ${dates.to}
      order by r.number desc`)):null;
    const purchases=has("purchasing.approve")?rows<{ref:string;id:string}>(await tx.execute(sql`
      select 'PR-'||number as ref,id from purchase_requests where lab_id=${lab} and status='requested'
      and requester_id<>${p.actor.id} order by number`)):null;
    return {today,zone,from:dates.from,to:dates.to,inventory,units:inventory?.reduce((n,r)=>n+r.quantity,0)??null,
      downtime,overdue:repairs && period?period.workOrders.rows.filter(o=>o.overdueAtEnd).map(o=>({ref:o.ref,title:o.title,dueDate:o.dueDate})):null,
      weeks:weekly?.weeks??null,availability:weekly?.availability??null,requests,purchases};
  });
}
