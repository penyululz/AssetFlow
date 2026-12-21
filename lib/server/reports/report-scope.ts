import {sql,type SQL} from "drizzle-orm";
import {can,type Grant} from "../../domain/permissions";
import {calculateDepreciation,type Replacement,type Valuation} from "../../domain/finance";
import {timeZone} from "../../domain/zone";
import type {Actor} from "../auth";
import {rows,type Tx} from "../db";
import {forbidden} from "../errors";
import {buildPeriodReport,parsePeriod} from "./period";

export type ReportRange={labId:string;from:string;to:string;finance:boolean};
export type Section={name:string;columns:string[];rows:(string|number)[][]};
export type Preview=Awaited<ReturnType<typeof buildPreview>>;

export function reportAllowed(grants:Grant[],lab:string,finance:boolean,download:boolean){
  return can(grants,"inventory.view",lab) && can(grants,"reports.view",lab) &&
    (!download || can(grants,"reports.export",lab)) &&
    (!finance || (can(grants,"finance.view",lab) && (!download || can(grants,"finance.export",lab))));
}

// A single allowlist of columns feeds the screen and both file formats. Never serialize raw query rows.
export async function buildPreview(tx:Tx,actor:Actor,range:ReportRange){
  const {labId,from,to}=parsePeriod(range.labId,range.from,range.to);
  if(!(await tx.execute(sql`select id from labs where id=${labId} and archived_at is null`)).rowCount)
    throw forbidden("Report unavailable.");
  const period=await buildPeriodReport(tx,actor,labId,from,to);
  const zone=timeZone();
  const sections:Section[]=[
    {name:"Weekly inspections",columns:["Week ending","Status","Revision","Checked units","Availability %"],
      rows:period.weeks.map(w=>[w.weekEnding,w.status.replaceAll("_"," "),w.revision??"—",w.checkedUnits??"—",w.percent??"—"])},
    {name:"Repair history",columns:["Work order","Asset","Title","Opened","Status at end","Overdue at end","Open at end"],
      rows:period.workOrders.rows.map(w=>[w.ref,w.tag,w.title,w.createdOn,w.statusAtEnd,w.overdueAtEnd?"Yes":"No",w.openAtEnd?"Yes":"No"])},
    {name:"Issues",columns:["Issue","Asset","Summary","Identified","Open at end"],
      rows:period.issues.rows.map(i=>[i.ref,i.tag,i.summary,i.firstIdentified,i.openAtEnd?"Yes":"No"])}
  ];
  async function table(name:string,columns:string[],query:SQL){
    sections.push({name,columns,rows:rows<{cells:(string|number)[]}>(await tx.execute(query)).map(r=>r.cells)});
  }
  await table("Loans",["Loan","Asset","Handed out","Units","Returned to date","Due","Status"],sql`
    select json_build_array(c.number,i.tag,(c.checked_out_at at time zone ${zone})::date,c.quantity,c.returned_quantity,coalesce(to_char(c.due_date,'YYYY-MM-DD'),'—'),c.status) cells
    from checkouts c join items i on i.id=c.item_id where i.lab_id=${labId}
    and (c.checked_out_at at time zone ${zone})::date between ${from} and ${to} order by c.number`);
  await table("Purchases",["Request","Description","Requested","Units","Current status"],sql`
    select json_build_array(number,description,(created_at at time zone ${zone})::date,quantity,status) cells
    from purchase_requests where lab_id=${labId} and (created_at at time zone ${zone})::date between ${from} and ${to} order by number`);
  await table("Warranties",["Asset","Name","Expires"],sql`
    select json_build_array(i.tag,n.name,i.warranty_end) cells from items i join item_names n on n.id=i.name_id
    where i.lab_id=${labId} and i.archived_at is null and i.warranty_end between ${from} and ${to} order by i.warranty_end,i.tag`);
  await table("Stock movements",["Asset","Effective date","Movement","Change","Balance after"],sql`
    select json_build_array(i.tag,m.effective_date,m.kind,m.delta,m.balance_after) cells
    from stock_movements m join items i on i.id=m.item_id where i.lab_id=${labId}
    and m.effective_date between ${from} and ${to} order by m.effective_date,m.created_at,m.id`);
  if(range.finance){
    const records=rows<{tag:string;retired:string|null;valuation:Valuation|null;plan:Replacement|null}>(await tx.execute(sql`
      select distinct on (i.tag) i.tag,(i.retired_at at time zone ${zone})::date::text retired,
        e.detail->'valuation' valuation,e.detail->'replacement' plan
      from items i join audit_events e on e.entity_id=i.id::text where i.lab_id=${labId}
      and e.entity='asset_finance' and e.action='finance.save' and e.detail->>'effectiveFrom'<=${to}
      order by i.tag,e.id desc`));
    sections.push({name:"Values at period end",columns:["Asset","Currency","Book value"],
      rows:records.flatMap(r=>r.valuation?[[r.tag,r.valuation.currency,(calculateDepreciation(r.valuation,to,r.retired??undefined).bookValueMinor/100).toFixed(2)]]:[])},
      {name:"Replacement budgets",columns:["Asset","Target","Currency","Budget"],
      rows:records.flatMap(({tag,plan})=>plan && plan.targetDate>=from && plan.targetDate<=to?
        [[tag,plan.targetDate,plan.budget?.currency??"—",plan.budget?(plan.budget.amountMinor/100).toFixed(2):"—"]]:[])});
  }
  return {lab:period.lab,from,to,zone,availability:period.availability,sections};
}
