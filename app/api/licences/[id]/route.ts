import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { getLicence } from "@/lib/server/licences";

/** GET /api/licences/{id} : one licence with every seat it has had. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, async ({ db, actor }) => {
    const id = (await params).id;
    return snapshot(db, (tx) => getLicence(tx, actor, /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000"));
  });
}