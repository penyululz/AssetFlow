import { sql } from "drizzle-orm";
import { rows } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { listTransfers } from "@/lib/server/transfers";

/** Transfers the user may see, plus every active lab as a possible destination (code and name only). */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => ({
    ...(await listTransfers(db, actor, Number(new URL(request.url).searchParams.get("before") ?? 0) || undefined)),
    destinations: rows<{ id: string; code: string; name: string }>(await db.execute(sql`select id, code, name from labs where archived_at is null order by number`)),
  }));
}