import { sql } from "drizzle-orm";
import { rows } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { listPurchases } from "@/lib/server/purchases";

const PAGE = 100;
const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

/**
 * GET /api/purchases?lab=&open=1&after= : purchase requests the person may see, open ones first, 100 at a time,
 * and the supplies of the chosen lab that a request can name.
 */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const labId = id(query.get("lab"));
    const found = await listPurchases(db, actor, { labId, open: query.get("open") === "1", after: query.get("after") ?? undefined, limit: PAGE + 1 });
    const more = found.length > PAGE;
    const purchases = more ? found.slice(0, PAGE) : found;
    return {
      purchases,
      nextCursor: more ? purchases[PAGE - 1]!.cursor : null,
      people: rows<{ id: string; name: string }>(await db.execute(sql`select id, name from users where active order by name`)),
    };
  });
}