import {sql} from "drizzle-orm";
import {rows,snapshot} from "@/lib/server/db";
import {can} from "@/lib/domain/permissions";
import {requireWeekReader} from "@/lib/server/inspections/inspection-access";
import {forbidden} from "@/lib/server/errors";
import {isUuid} from "@/lib/server/query-helpers";
import { listAssessments } from "@/lib/server/maintenance/assessments";
import { route } from "@/lib/server/http";

/** GET /api/items/{id}/assessments?history=1 : the item's assessments, latest first. With history, superseded revisions too. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, "session", async ({ db, actor,principal }) => {
    const id = (await params).id;
    const itemId = /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000";
    if(principal.kind==="account") return snapshot(db,async tx=>{
      const week=new URL(request.url).searchParams.get("inspection");
      if(!isUuid(week)) throw forbidden("Choose an inspection.");
      const row=rows<{lab:string}>(await tx.execute(sql`
        select i.lab_id as lab from items i join inspections w on w.lab_id=i.lab_id where i.id=${itemId} and w.id=${week}`))[0];
      if(!row) throw forbidden("Finding unavailable.");
      requireWeekReader(principal,row.lab,true);
      const options=rows<{id:string;label:string;field:string}>(await tx.execute(sql`
        select id,label,field from ref_options where field in ('issue_types','functional_condition','physical_condition','recommendation') and archived_at is null order by sort_order,label`));
      const assessments=(await listAssessments(tx,actor,itemId)).filter(a=>a.inspectionId===week)
        .map(a=>({ref:a.ref,notes:a.notes,conditions:[...a.groups.flatMap(g=>[g.functional,g.physical]),a.recommendation].filter(Boolean).join(" · "),attachments:a.attachments.map(({fileId,name})=>({fileId,name}))}));
      return {options,assessments,raise:can(principal.grants,"repairs.work",row.lab)};
    });
    return { assessments: await listAssessments(db, actor, itemId, { history: new URL(request.url).searchParams.get("history") === "1" }) };
  });
}