import { route } from "@/lib/server/http";
import { listPlaces } from "@/lib/server/places";

/** GET /api/places?lab= : the places of the labs the person may see, each with its full path. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const lab = new URL(request.url).searchParams.get("lab") ?? "";
    return { places: await listPlaces(db, actor, { labId: /^[0-9a-f-]{36}$/i.test(lab) ? lab : undefined }) };
  });
}