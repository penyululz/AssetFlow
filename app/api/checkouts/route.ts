import { sql } from "drizzle-orm";
import { listCheckouts, listRequests } from "@/lib/server/checkouts";
import { rows } from "@/lib/server/db";
import { route } from "@/lib/server/http";

const PAGE = 100;
const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

/**
 * GET /api/checkouts?item=&lab=&active=1&after=
 * Checkouts the person may see (100 at a time, those still out first), the requests in the same scope,
 * the handovers waiting for this person to confirm, and the staff who can be chosen as a recipient.
 */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const scope = { labId: id(query.get("lab")), itemId: id(query.get("item")) };
    const found = await listCheckouts(db, actor, { ...scope, status: query.get("active") === "1" ? "active" : undefined, after: query.get("after") ?? undefined, limit: PAGE + 1 });
    const more = found.length > PAGE;
    const checkouts = more ? found.slice(0, PAGE) : found;
    return {
      checkouts,
      nextCursor: more ? checkouts[PAGE - 1]!.cursor : null,
      requests: await listRequests(db, actor, scope),
      awaitingMe: scope.itemId ? [] : await listCheckouts(db, actor, { awaitingMe: true }),
      people: rows<{ id: string; name: string }>(await db.execute(sql`select id, name from users where active order by name`)),
    };
  });
}
