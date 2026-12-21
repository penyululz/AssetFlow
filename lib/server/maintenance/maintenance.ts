import { sql } from "drizzle-orm";
import type { RepeatUnit } from "@/lib/domain/maintenance";
import { rows, type Tx } from "../db";

export type MaintenanceSchedule = {
  id: string; itemId: string; labId: string; tag: string; title: string; description: string | null;
  priorityId: string; requiresTest: boolean; nextDue: string; repeatUnit: RepeatUnit; repeatEvery: number;
  remindDays: number; active: boolean; version: number; reminder: boolean;
};

// Also used before the first web request, when the process may not yet have loaded the reporting zone.
export const maintenanceToday = sql`(current_timestamp at time zone (select lr_time_zone()))::date`;
export const eligible = sql`i.archived_at is null and i.lifecycle = 'active' and i.kind <> 'supply' and l.archived_at is null`;
export const reminder = sql`s.active and ${eligible} and s.next_due <= ${maintenanceToday} + s.remind_days`;

export async function listSchedules(tx: Tx, query: { id?: string; itemId?: string; labId?: string; reminders?: boolean }) {
  return rows<MaintenanceSchedule>(await tx.execute(sql`
    select s.id, s.item_id as "itemId", i.tag, i.lab_id as "labId", s.title, s.description,
      s.priority_id as "priorityId", s.requires_test as "requiresTest", to_char(s.next_due,'YYYY-MM-DD') as "nextDue",
      s.repeat_unit as "repeatUnit", s.repeat_every as "repeatEvery", s.remind_days as "remindDays",
      s.active, s.version, (${reminder}) as reminder
    from maintenance_schedules s join items i on i.id = s.item_id join labs l on l.id = i.lab_id
    where true ${query.id ? sql`and s.id = ${query.id}` : sql``}
      ${query.labId ? sql`and i.lab_id = ${query.labId}` : sql``}
      ${query.itemId ? sql`and i.id = ${query.itemId}` : sql``}
      ${query.reminders ? sql`and ${reminder}` : sql``}
    order by s.next_due, s.id`));
}
