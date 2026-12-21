import { sql } from "drizzle-orm";
import { rows } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { listTransfers, transferScope } from "@/lib/server/movements/transfers";

/** Transfers the user may see, plus every active lab as a possible destination (code and name only). */
export async function GET(request: Request) {
  return route(request, "session", async ({ db, actor, principal }) => {
    const scope=transferScope(principal,new URL(request.url).searchParams.get("lab"));
    return {
    ...(await listTransfers(db, actor, Number(new URL(request.url).searchParams.get("before") ?? 0) || undefined,scope.where)),
    destinations: !scope.dispatch ? [] : rows<{ id: string; code: string; name: string }>(await db.execute(sql`select id, code, name from labs where archived_at is null order by number`)),
    };
  });
}