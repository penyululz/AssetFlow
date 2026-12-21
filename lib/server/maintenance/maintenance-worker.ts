import { randomUUID } from "node:crypto";
import os from "node:os";
import { sql } from "drizzle-orm";
import { getDb, rows, type Db } from "../db";
import { eligible, maintenanceToday } from "./maintenance";
import { executeMutation } from "../mutations";
import { edition } from "@/lib/edition/server";

/** One occurrence per schedule per pass. Backlogs drain oldest first, in bounded batches. */
export async function runDueMaintenance(db: Db) {
  const due = rows<{ id: string; itemId: string; due: string }>(await db.execute(sql`
    select s.id, s.item_id as "itemId", to_char(s.next_due, 'YYYY-MM-DD') as due
    from maintenance_schedules s join items i on i.id = s.item_id join labs l on l.id = i.lab_id
    where s.active and s.next_due <= ${maintenanceToday} and ${eligible}
    order by s.next_due, s.id limit 100`));
  if (!due.length) return 0;
  const principal = await edition.maintenance.principal(db);
  if (!principal) throw new Error("This shared workspace has no scheduled-work identity yet. Run the host set-up again.");
  let created = 0;
  const failures: unknown[] = [];
  for (const payload of due) {
    try {
      const result = await executeMutation(db, principal, { action: "maintenance.generate", requestId: randomUUID(), payload });
      if (result.workOrderId) created++;
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Some maintenance schedules could not run.");
  return created;
}

let timer: ReturnType<typeof setInterval> | undefined;
/** This process's name, for an edition where several processes share a database. */
const holder = `${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

export function startMaintenanceWorker() {
  if (timer) return;
  let running = false;
  const check = async () => {
    if (running) return;
    running = true;
    try {
      // One scheduler per database, however many server processes share it.
      if (!(await edition.maintenance.turn(getDb(), holder))) return;
      await runDueMaintenance(getDb());
    } catch {
      console.error("[maintenance] Could not process all due schedules. Retrying in one minute.");
    } finally {
      running = false;
    }
  };
  timer = setInterval(check, 60_000);
  timer.unref?.();
  void check();
}
