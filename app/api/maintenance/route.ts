import { sql } from "drizzle-orm";
import { can } from "@/lib/domain/permissions";
import { rows, snapshot } from "@/lib/server/db";
import { itemServiceSummary } from "@/lib/server/maintenance/issues";
import { route } from "@/lib/server/http";
import { forbidden, validation } from "@/lib/server/errors";
import { listSchedules } from "@/lib/server/maintenance/maintenance";
import { requirePermission } from "@/lib/server/principal";
import { isUuid } from "@/lib/server/query-helpers";

/**
 * GET /api/maintenance?lab=&item=&reminders=1 : maintenance schedules, soonest first.
 * Hosted: one site, for its repair workers and schedule managers, without the cost history.
 */
export async function GET(request: Request) {
  return route(request, "session", async ({ db, principal }) => {
    const query = new URL(request.url).searchParams;
    const filter = (key: string) => {
      const value = query.get(key);
      if (value === null) return undefined;
      if (!isUuid(value)) throw validation([{ path: key, message: "Choose a valid site or item." }]);
      return value;
    };
    const labId = filter("lab");
    const itemId = filter("item");
    if (principal.kind !== "account") {
      return snapshot(db, async tx => ({
        schedules: await listSchedules(tx, { labId, itemId, reminders: query.get("reminders") === "1" }),
        service: itemId ? await itemServiceSummary(tx, itemId, labId) : undefined,
      }));
    }
    const refuse = () => forbidden("Schedules unavailable.", "NOT_ALLOWED");
    if (!labId) throw refuse();
    const canSchedule = can(principal.grants, "maintenance.schedule", labId);
    if (!canSchedule && !can(principal.grants, "repairs.work", labId)) throw refuse();
    requirePermission(principal, "inventory.view", labId);
    return snapshot(db, async tx => {
      const item = itemId ? rows<{ tag: string }>(await tx.execute(sql`select tag from items where id=${itemId} and lab_id=${labId}`))[0] : undefined;
      if (itemId && !item) throw refuse();
      const priorities = canSchedule ? rows<{ id: string; label: string }>(await tx.execute(sql`
        select id,label from ref_options where seed_key like 'priority.%' and archived_at is null order by sort_order`)) : [];
      return { schedules: await listSchedules(tx, { labId, itemId, reminders: query.get("reminders") === "1" }), canSchedule, priorities, tag: item?.tag ?? null };
    });
  });
}
