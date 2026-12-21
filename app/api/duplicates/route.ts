import { route } from "@/lib/server/http";
import { findDuplicates } from "@/lib/server/assets/inventory";

/** Hints only: which item already uses this serial, IP address or AnyDesk ID. */
export async function GET(request: Request) {
  return route(request, "unmapped", async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    return {
      duplicates: await findDuplicates(db, actor, {
        serial: query.get("serial") ?? undefined,
        ipAddress: query.get("ip") ?? undefined,
        anydeskId: query.get("anydesk") ?? undefined,
        excludeId: query.get("exclude") ?? undefined,
      }),
    };
  });
}