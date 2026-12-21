import {sql} from "drizzle-orm";
import {z} from "zod";
import {parseAssessmentCreate,runAssessmentCreate,runAssessmentAttach} from "../actions/assessments";
import {runIssueCreate,parseIssueCreate} from "../actions/issues";
import {editable,touchInspection} from "../actions/inspections";
import {rows,type Tx} from "../db";
import {conflict,forbidden,validation} from "../errors";
import {requirePermission,type Principal} from "../principal";
import type {Actor} from "../auth";
import {getWeek} from "./inspections";

const shape=z.strictObject({itemId:z.uuid(),inspectionId:z.uuid(),expectedVersion:z.number().int(),
  functionalConditionId:z.uuid().optional(),physicalConditionId:z.uuid().optional(),recommendationId:z.uuid().optional(),
  quantity:z.number().int().positive(),notes:z.string().trim().min(1).max(300),issueTypeId:z.uuid(),raise:z.boolean(),fileId:z.uuid().optional()});
type Finding=z.infer<typeof shape>;
export function parseFinding(raw:unknown){
  const result=shape.safeParse(raw);
  if(!result.success) throw validation([{path:"finding",message:"Choose a finding and enter the affected quantity and a short description."}]);
  return result.data;
}

export async function checkFinding(tx:Tx,p:Principal,f:Finding){
  const item=rows<{lab:string}>(await tx.execute(sql`
    select i.lab_id as lab from items i join inspections w on w.lab_id=i.lab_id
    where w.id=${f.inspectionId} and i.id=${f.itemId} and i.archived_at is null for update of i`))[0];
  if(!item) throw forbidden("Finding unavailable.");
  requirePermission(p,"inventory.view",item.lab);
  if(f.raise) requirePermission(p,"repairs.work",item.lab);
  if(f.fileId && !(await tx.execute(sql`select id from files where id=${f.fileId} and lab_id=${item.lab}
    and created_by=${p.actor.id} and purpose='assessment'`)).rowCount) throw forbidden("File unavailable.");
}

export async function recordFinding(tx:Tx,actor:Actor,f:Finding){
  const inspection=await editable(tx,actor,f.inspectionId);
  const week=rows<{ending:string;version:number}>(await tx.execute(sql`
    select week_ending::text ending,version from inspections where id=${f.inspectionId}`))[0]!;
  if(week.version!==f.expectedVersion) throw conflict("VERSION_CONFLICT","The week changed. Refresh before recording this finding.");
  const view=await getWeek(tx,actor,inspection.lab_id,week.ending);
  const row=view.rows.find(r=>!r.departed && r.item.id===f.itemId);
  if(!row || f.quantity>row.item.quantity) throw forbidden("Choose a listed item and quantity.");
  const {assessment}=await runAssessmentCreate(tx,actor,parseAssessmentCreate({itemId:f.itemId,inspectionId:f.inspectionId,
    notes:f.notes,recommendationId:f.recommendationId,groups:[{quantity:f.quantity,functionalConditionId:f.functionalConditionId,physicalConditionId:f.physicalConditionId}],issueTypes:[{id:f.issueTypeId,evidence:"confirmed"}]}));
  if(f.fileId) await runAssessmentAttach(tx,actor,{assessmentId:assessment.id,fileId:f.fileId,caption:null});
  const issue=f.raise?await runIssueCreate(tx,actor,parseIssueCreate({itemId:f.itemId,summary:f.notes,affectedQuantity:f.quantity,issueTypeIds:[f.issueTypeId]})):null;
  await touchInspection(tx,f.inspectionId);
  return {ref:assessment.ref,issue:issue?.issue.ref??null};
}

export async function checkFindingFile(tx:Tx,p:Principal,id:string){
  const row=rows<{lab:string}>(await tx.execute(sql`
    select i.lab_id as lab from assessment_attachments x join assessments a on a.id=x.assessment_id
    join inspections w on w.id=a.inspection_id join items i on i.id=a.item_id and i.lab_id=w.lab_id
    where x.file_id=${id} and x.removed_at is null`))[0];
  if(!row) throw forbidden("File unavailable.");
  requirePermission(p,"inventory.view",row.lab);
  requirePermission(p,"inspections.perform",row.lab);
}
