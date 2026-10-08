import { route } from "@/lib/server/http";
import { getItemDetail } from "@/lib/server/inventory";

/** Full details and history of one item, for its page and for editing. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, async ({ db, actor }) => {
    const id = (await params).id;
    return getItemDetail(db, actor, /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000");
  });
}