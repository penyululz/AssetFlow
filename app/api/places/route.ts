import { route } from "@/lib/server/http";
import { listPlaces } from "@/lib/server/places";

/** GET /api/places?lab=&archived= : the places of the labs the person may see, each with its full path. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const lab = query.get("lab") ?? "";
    // archived=1 also lists archived places, for the Places screen's "Show archived places".
    return { places: await listPlaces(db, actor, { labId: /^[0-9a-f-]{36}$/i.test(lab) ? lab : undefined, archived: query.get("archived") === "1" }) };
  });
}