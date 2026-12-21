import { fieldsFor, listCustomFields } from "@/lib/server/assets/custom-fields";
import { route } from "@/lib/server/http";

/**
 * GET /api/custom-fields?type=<product type> : the fields to fill in for an item of that product type.
 * GET /api/custom-fields?all=1 : every field, archived ones included, for the screen where they are managed.
 */
export async function GET(request: Request) {
  return route(request, {permission:"reference.manage"}, async ({ db }) => {
    const query = new URL(request.url).searchParams;
    const type = query.get("type") ?? "";
    if (query.get("all")) return { fields: await listCustomFields(db, { includeArchived: true }) };
    return { fields: await fieldsFor(db, /^[0-9a-f-]{36}$/i.test(type) ? type : null) };
  });
}
