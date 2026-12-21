import { sql } from "drizzle-orm";
import { z } from "zod";
import { nextMaintenanceDate, type RepeatUnit } from "@/lib/domain/maintenance";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation } from "../errors";
import { eligible, listSchedules, maintenanceToday } from "../maintenance/maintenance";
import { fieldIssues } from "./item-create";
import { runWorkOrderCreate } from "./issues";

const date = z.iso.date().refine(value => !value.startsWith("0000"), "Enter a valid calendar date.");
const schedule = z.object({
  id: z.uuid().optional(), expectedVersion: z.int().positive().optional(),
  itemId: z.uuid(), title: z.string().trim().min(1).max(160), description: z.string().trim().max(2000).nullish(),
  priorityId: z.uuid(), requiresTest: z.boolean().default(true), nextDue: date,
  repeatUnit: z.enum(["once", "day", "week", "month", "year"]), repeatEvery: z.int().min(1).max(365).default(1),
  remindDays: z.int().min(0).max(365).default(7), active: z.boolean().default(true),
}).refine(s => Boolean(s.id) === Boolean(s.expectedVersion), "To edit a schedule, send its ID and current version.");

export function parseSchedule(payload: unknown) {
  const result = schedule.safeParse(payload);
  if (!result.success) throw validation(fieldIssues(result.error));
  return result.data;
}

async function lockItem(tx: Tx, id: string) {
  const item = rows<{ labId: string; usable: boolean; tag: string }>(await tx.execute(sql`
    select i.lab_id as "labId", (${eligible}) as usable, i.tag from items i join labs l on l.id = i.lab_id
    where i.id = ${id} for update of i`))[0];
  if (!item) throw notFound("That item no longer exists.");
  return item;
}

async function record(tx: Tx, actor: Actor, action: string, id: string, labId: string, itemId: string, detail: object) {
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, ${action}, 'maintenance', ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);
  await tx.execute(sql`insert into changes (entity, entity_id, lab_id) values ('item', ${itemId}, ${labId})`);
}

export async function runSchedule(tx: Tx, actor: Actor, input: z.infer<typeof schedule>) {
  const item = await lockItem(tx, input.itemId);
  if (!item.usable && (input.active || !input.id)) throw conflict("NOT_ACTIVE", "Choose active equipment or a tool at an active site.");
  const priority = await tx.execute(sql`select id from ref_options where id = ${input.priorityId} and field = 'priority'
    and (archived_at is null or ${!input.active}) for share`);
  if (!priority.rows.length) throw validation([{ path: "priorityId", message: "Choose an available work priority." }]);
  let id = input.id;
  const anchor = Number(input.nextDue.slice(-2));
  if (id) {
    const current = rows<{ version: number }>(await tx.execute(sql`select version from maintenance_schedules
      where id = ${id} and item_id = ${input.itemId} for update`))[0];
    if (!current) throw notFound("That schedule does not belong to this item.");
    if (input.expectedVersion !== current.version) throw conflict("VERSION_CONFLICT", "The schedule changed. Reload it before saving.");
    if (input.active && (await tx.execute(sql`select 1 from work_orders where schedule_id = ${id} and due_date >= ${input.nextDue} limit 1`)).rows.length) {
      throw validation([{ path: "nextDue", message: "Choose a date after the last work order on this schedule." }]);
    }
    await tx.execute(sql`update maintenance_schedules set title = ${input.title}, description = ${input.description || null},
      priority_id = ${input.priorityId}, requires_test = ${input.requiresTest}, active = ${input.active},
      anchor_day = case when next_due = ${input.nextDue} and repeat_unit = ${input.repeatUnit} then anchor_day else ${anchor} end,
      next_due = ${input.nextDue}, repeat_unit = ${input.repeatUnit}, repeat_every = ${input.repeatEvery}, remind_days = ${input.remindDays}
      where id = ${id}`);
  } else {
    id = rows<{ id: string }>(await tx.execute(sql`insert into maintenance_schedules
      (item_id, title, description, priority_id, requires_test, next_due, anchor_day, repeat_unit, repeat_every, remind_days, active)
      values (${input.itemId}, ${input.title}, ${input.description || null}, ${input.priorityId}, ${input.requiresTest},
        ${input.nextDue}, ${anchor}, ${input.repeatUnit}, ${input.repeatEvery}, ${input.remindDays}, ${input.active}) returning id`))[0]!.id;
  }
  const saved = (await listSchedules(tx, { id }))[0]!;
  await record(tx, actor, "maintenance.save", id, item.labId, input.itemId, saved);
  return { schedule: saved };
}

const occurrence = z.object({ id: z.uuid(), itemId: z.uuid(), due: date });
export function parseOccurrence(payload: unknown) {
  const result = occurrence.safeParse(payload);
  if (!result.success) throw validation(fieldIssues(result.error));
  return result.data;
}

/** A second worker must see the new due date after waiting for the first transaction.
 * No caller can advance a schedule early or supply their own work order details. */
export async function runOccurrence(tx: Tx, actor: Actor, input: z.infer<typeof occurrence>) {
  const item = await lockItem(tx, input.itemId);
  if (!item.usable) return { workOrderId: null };
  const s = rows<{ title: string; description: string | null; priority_id: string; requires_test: boolean;
    repeat_unit: RepeatUnit; repeat_every: number; anchor_day: number }>(await tx.execute(sql`
    select * from maintenance_schedules where id = ${input.id} and item_id = ${input.itemId}
      and active and next_due = ${input.due} and next_due <= ${maintenanceToday} for update`))[0];
  if (!s) return { workOrderId: null };
  const { workOrder } = await runWorkOrderCreate(tx, actor, {
    itemId: input.itemId, title: s.title, description: s.description, priorityId: s.priority_id, requiresTest: s.requires_test,
    dueDate: input.due, actionIds: [], issueId: null, assessmentId: null,
  }, input.id);
  const next = nextMaintenanceDate(input.due, s.repeat_unit, s.repeat_every, s.anchor_day);
  await tx.execute(sql`update maintenance_schedules set active = ${next !== null}, next_due = ${next ?? input.due} where id = ${input.id}`);
  await tx.execute(sql`insert into notifications (user_id, kind, title, href, dedupe_key) values
    (${actor.id}, 'maintenance', ${item.tag + " · " + s.title + " due " + input.due}, '/actions', ${"maintenance:" + workOrder.id})`);
  await record(tx, actor, "maintenance.generate", input.id, item.labId, input.itemId, { workOrderId: workOrder.id, due: input.due, next });
  return { workOrderId: workOrder.id };
}
