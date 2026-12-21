import { route } from "@/lib/server/http";
import { listPeople } from "@/lib/server/sites/people";

/** GET /api/people?inactive=1&q= : the people in charge, by name; inactive ones only with inactive=1. */
export async function GET(request: Request) {
  return route(request, { permission: "people.view" }, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    return { people: await listPeople(db, actor, { inactive: query.get("inactive") === "1", q: query.get("q") ?? undefined }) };
  });
}
