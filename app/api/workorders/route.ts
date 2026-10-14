import { sql } from "drizzle-orm";
import { rows } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { listWorkOrders, page } from "@/lib/server/issues";
import { ticketsForWork } from "@/lib/server/tickets";

const PAGE = 100;
const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);
const ids = (value: string | null) => (value ? value.split(",").filter((entry) => /^[0-9a-f-]{36}$/i.test(entry)).slice(0, 20) : undefined);

/**
 * GET /api/workorders?lab=&item=&priority=&status=&open=1&after=   (100 at a time, most urgent first)
 * Priority and status filters apply to the same work order. Also returns the people who can own work.
 */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const found = page(
      await listWorkOrders(db, actor, {
        labId: id(query.get("lab")),
        itemId: id(query.get("item")),
        priorityIds: ids(query.get("priority")),
        statusIds: ids(query.get("status")),
        open: query.get("open") === "1",
        after: query.get("after") ?? undefined,
        limit: PAGE + 1,
      }),
      PAGE,
    );
    return {
      // The tickets each work order is linked to, for the link back. References only, and only tickets the person may open.
      tickets: await ticketsForWork(db, actor, { workOrderIds: found.rows.map((order) => order.id) }),
      workOrders: found.rows,
      nextCursor: found.nextCursor,
      owners: rows<{ id: string; name: string }>(await db.execute(sql`select id, name from users where active and role in ('technician', 'administrator') order by name`)),
    };
  });
}