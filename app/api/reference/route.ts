import { route } from "@/lib/server/http";
import { listFields, listReference } from "@/lib/server/reference";

/** GET /api/reference?field=&archived=1 : choices for forms, filters and the administration screen. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const fields = (query.get("field") ?? "").split(",").filter(Boolean);
    const options = await listReference(db, actor, { includeArchived: query.get("archived") === "1" && actor.role === "administrator" });
    return { fields: await listFields(db), options: fields.length ? options.filter((option) => fields.includes(option.field)) : options };
  });
}