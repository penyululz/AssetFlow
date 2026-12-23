import { sql } from "drizzle-orm";
import { requireEvidence } from "../maintenance/repair-state";
import { requiredChecks } from "@/lib/domain/repair";
import { z } from "zod";
import { COMPLETED, TERMINAL } from "@/lib/domain/work-status";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, validation } from "../errors";
import { listWorkOrders } from "../maintenance/issues";
import { fieldIssues } from "./item-create";
import { lockOrder, runTransition } from "./issues";

const base = z.object({ id: z.uuid(), expectedVersion: z.int().positive(), note: z.string().trim().min(1).max(990) });
const minor = z.int().nonnegative().max(999_999_999_999).default(0);
const service = z.discriminatedUnion("kind", [
  base.extend({ kind: z.enum(["start", "return"]) }).strict(),
  base.extend({ kind: z.literal("repair"), enterTesting:z.boolean().optional(), minutes: z.int().min(1).max(10080), part: z.string().trim().max(200).optional() }).strict(),
  base.extend({ kind: z.enum(["pass","fail"]), checks: z.array(z.enum(["safety","function","controls"])).max(3).optional(),
    condition: z.enum(["working","faulty"]).optional() }).strict(),
  base.extend({ kind: z.literal("cost"), currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
    labourMinor: minor, partsMinor: minor }).strict(),
]).refine(s => s.kind !== "cost" || s.labourMinor + s.partsMinor > 0, "Enter a labour or parts cost in minor currency units.");

export function parseService(payload: unknown) {
  const result = service.safeParse(payload);
  if (!result.success) throw validation(fieldIssues(result.error));
  return result.data;
}

/** Downtime covers this whole equipment record. Finishing or cancelling paperwork never clears it.
 * The service history is independent of the status timeline used to reconstruct earlier reports. */
export async function runService(tx: Tx, actor: Actor, input: z.infer<typeof service>, hosted = false) {
  const order = await lockOrder(tx, actor, input.id, input.expectedVersion);
  const { kind, note } = input;
  if (kind === "repair") {
    if (!order.down || order.status_key !== "work_status.in_progress") throw conflict("NOT_IN_PROGRESS", "Take the item out of service and start work before recording repairs.");
    await tx.execute(sql`insert into repair_evidence (work_order_id,cycle,lab_id,actor_id,kind,note,part,minutes)
      values (${order.id},${order.repair_cycle},${order.lab_id},${actor.id},'repair',${note},${input.part || null},${input.minutes})`);
    const [updated]=rows<{version:number}>(await tx.execute(sql`
      update work_orders set test_passed=null,test_result=null where id=${order.id} returning version`));
    await tx.execute(sql`insert into audit_events(actor_id,action,entity,entity_id,lab_id,detail)
      values (${actor.id},'workorder.service','workorder',${order.id},${order.lab_id},${JSON.stringify({kind, cycle:order.repair_cycle})}::jsonb)`);
    await tx.execute(sql`insert into changes(entity,entity_id,lab_id) values ('item',${order.item_id},${order.lab_id})`);
    // Use the normal transition and its audit event in this transaction. A refusal
    // rolls back the evidence too. A test and return confirmation are still required.
    if(input.enterTesting){
      return runTransition(tx,actor,{id:order.id,expectedVersion:updated!.version,to:"work_status.under_testing",
        note:null,outcome:null,testResult:null},hosted);
    }
    return { workOrder:(await listWorkOrders(tx,actor,{ids:[order.id]}))[0]! };
  }
  const cost = kind === "cost" ? input : null;
  const finished = TERMINAL.includes(order.status_key ?? "");
  if (kind === "start") {
    if (finished) throw conflict("ORDER_FINISHED", "Reopen the work order before starting another repair.");
    const item = rows<{ usable: boolean; away: boolean; down: boolean }>(await tx.execute(sql`
      select i.archived_at is null and i.lifecycle = 'active' and i.kind <> 'supply' as usable,
        i.transit_order_id is not null or exists (select 1 from checkouts where item_id = i.id and status = 'active') as away,
        exists (select 1 from work_orders where item_id = i.id and downtime_since is not null) as down
      from items i where i.id = ${order.item_id}`))[0]!;
    if (!item.usable || item.away) throw conflict("NOT_AVAILABLE", "Only active equipment on site can be taken out of service.");
    if (item.down) throw conflict("ALREADY_DOWN", "This item is already out of service for another repair.");
  }
  if (kind === "pass" || kind === "fail") {
    if (!order.down || finished) throw conflict("NOT_IN_SERVICE_TEST", "Take the item out of service on an open order before recording a test.");
  }
  if ((kind === "pass" || kind === "fail") && (hosted || input.condition || input.checks)) {
    const latest = rows<{ kind:string }>(await tx.execute(sql`
      select kind from repair_evidence where work_order_id=${order.id} and cycle=${order.repair_cycle} and lab_id=${order.lab_id} order by id desc limit 1`))[0];
    if (order.status_key !== "work_status.under_testing" || latest?.kind !== "repair") {
      throw conflict("WORK_REQUIRED","Record the work and enter testing first. For a finished order, reopen it and retest.");
    }
    if (!input.checks || !requiredChecks(order.item_kind).every(key => input.checks!.includes(key))) {
      throw validation([{ path:"checks", message:"Complete each check for this asset." }]);
    }
    if (input.condition !== (kind === "pass" ? "working" : "faulty")) {
      throw validation([{ path:"condition", message:"The tested condition must match the result." }]);
    }
  }
  if (kind === "return") {
    if (!order.down) throw conflict("NOT_DOWN", "This work order has not taken the item out of service.");
    if (order.status_key !== COMPLETED || order.test_passed !== true) {
      throw conflict("NOT_CLEARED", "Record a passing service test and complete the work order before returning this item.");
    }
    if (hosted) await requireEvidence(tx,order.id,order.lab_id,actor.id,true);
  }
  const event = rows<{ id: string }>(await tx.execute(sql`
    insert into service_events (work_order_id, kind, note, labour_minor, parts_minor, currency, actor_id)
    values (${order.id}, ${kind}, ${note}, ${cost?.labourMinor ?? 0}, ${cost?.partsMinor ?? 0}, ${cost?.currency ?? null}, ${actor.id})
    returning id`))[0]!;
  if ((kind === "pass" || kind === "fail") && input.condition && input.checks) {
    await tx.execute(sql`insert into repair_evidence(work_order_id,cycle,lab_id,actor_id,kind,note,checks,condition,service_event_id)
      values (${order.id},${order.repair_cycle},${order.lab_id},${actor.id},${kind},${note},
        array[${sql.join(input.checks.map(key => sql`${key}`),sql`,`)}]::text[],${input.condition},${event.id})`);
  }
  // Even a late invoice advances the version. The exact server timestamp is shared with the start event.
  const update = kind === "start" ? sql`downtime_since = (select at from service_events where id = ${event.id}), test_passed = null, test_result = null`
    : kind === "return" ? sql`downtime_since = null`
    : kind === "cost" ? sql`updated_at = now()`
    : sql`test_passed = ${kind === "pass"}, test_result = ${(kind === "pass" ? "Passed: " : "Failed: ") + note}`;
  await tx.execute(sql`update work_orders set ${update} where id = ${order.id}`);
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'workorder.service', 'workorder', ${order.id}, ${order.lab_id}, ${JSON.stringify({ ...input, eventId: event.id })}::jsonb)`);
  await tx.execute(sql`insert into changes (entity, entity_id, lab_id) values ('item', ${order.item_id}, ${order.lab_id})`);
  return { workOrder: (await listWorkOrders(tx, actor, { ids: [order.id] }))[0]! };
}
