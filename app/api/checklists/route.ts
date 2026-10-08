import { sql } from "drizzle-orm";
import { rows } from "@/lib/server/db";
import { route } from "@/lib/server/http";

/** The checklist versions in use now (one per lab, plus the shared one). */
export async function GET(request: Request) {
  return route(request, async ({ db }) => ({
    templates: rows(
      await db.execute(sql`
        select t.id, t.name, t.lab_id as "labId", l.code || ' – ' || l.name as lab, t.version, t.items
        from checklist_templates t left join labs l on l.id = t.lab_id where t.active order by (t.lab_id is not null), l.number`),
    ),
  }));
}