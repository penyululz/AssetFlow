import { route } from "@/lib/server/http";
import { validation } from "@/lib/server/errors";
import { isUuid } from "@/lib/server/query-helpers";
import { requestCatalogue } from "@/lib/server/movements/reservations";

/**
 * GET /api/catalogue?lab=&from=&until=&q= : what can be borrowed at one site, with how many units could still be
 * promised for those dates. Tag, name and counts only. For people who may ask to borrow or hand out at that site.
 */
export async function GET(request: Request) {
  return route(request, "session", async ({ db, principal }) => {
    const query = new URL(request.url).searchParams;
    const labId = query.get("lab");
    if (!isUuid(labId)) throw validation([{ path: "lab", message: "Choose a site." }]);
    return requestCatalogue(db, principal, { labId, from: query.get("from") ?? "", until: query.get("until") ?? "", q: query.get("q") ?? undefined });
  });
}
