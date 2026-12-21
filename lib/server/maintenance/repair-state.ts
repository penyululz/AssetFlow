import { sql } from "drizzle-orm";
import { rows, type Tx } from "../db";
import { conflict, forbidden } from "../errors";

/** The same decision is shown on the order and re-made under lock on confirmation. */
export async function repairState(tx: Tx, orderId:string, labId:string, actorId:string) {
  const state = rows<{cycle:number; kind:string; closer:string|null; passed:boolean; down:boolean; completed:boolean}>(await tx.execute(sql`
    select w.repair_cycle as cycle,i.kind,w.completed_by as closer,w.test_passed as passed,
      w.downtime_since is not null as down,st.seed_key='work_status.completed' as completed
    from work_orders w join items i on i.id=w.item_id join ref_options st on st.id=w.status_id
    where w.id=${orderId} and i.lab_id=${labId}`))[0];
  if (!state) throw conflict("ORDER_MOVED","The asset has moved. Open the order again.");
  const entries = rows<{
    actorId:string; actor:string; kind:"pass"|"fail"|"repair"; note:string; part:string|null;
    minutes:number|null; checks:string[]|null; condition:string|null; at:string;
  }>(await tx.execute(sql`
    select e.actor_id as "actorId",u.name as actor,e.kind,e.note,e.part,e.minutes,e.checks,e.condition,e.at
    from repair_evidence e join users u on u.id=e.actor_id
    left join service_events s on s.id=e.service_event_id and s.work_order_id=e.work_order_id and s.kind=e.kind and s.actor_id=e.actor_id
    where e.work_order_id=${orderId} and e.lab_id=${labId} and e.cycle=${state.cycle}
      and (e.kind='repair' or s.id is not null) order by e.id`));
  const work = entries.findLast(e => e.kind === "repair");
  const last = entries.at(-1);
  const valid = !!(state.passed && work && last?.kind === "pass" && last.condition === "working");
  const waiting = state.completed && state.down;
  const eligible = waiting && valid && !!state.closer && ![work?.actorId,last?.actorId,state.closer].includes(actorId);
  return { valid, eligible, waiting, recover: waiting && (!valid || !state.closer), itemKind:state.kind, cycle:state.cycle,
    evidence: entries.map(({actorId: _id,...rest}) => rest) };
}

export async function requireEvidence(tx:Tx,id:string,lab:string,actor:string,returning:boolean) {
  const state = await repairState(tx,id,lab,actor);
  if (!state.valid || state.recover) throw conflict("EVIDENCE_REQUIRED","Record work and pass a new test. Reopen the order first if completed.");
  if (returning && !state.eligible) throw forbidden("Another authorised person at this site must confirm the return.", "NOT_ALLOWED");
}
