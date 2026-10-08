import { getParts } from "@/lib/server/actions/parts";
import { route } from "@/lib/server/http";
import { seatsOnItem } from "@/lib/server/licences";

/** GET /api/items/{id}/parts : what the item is fitted in, what is fitted in it, and the licence seats installed on it. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, async ({ db, actor }) => {
    const raw = (await params).id;
    const id = /^[0-9a-f-]{36}$/i.test(raw) ? raw : "00000000-0000-0000-0000-000000000000";
    return { ...(await getParts(db, actor, id)), seats: await seatsOnItem(db, actor, id) };
  });
}