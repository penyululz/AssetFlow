import { route } from "@/lib/server/http";
import { listInventory } from "@/lib/server/inventory";

const UUID = /^[0-9a-f-]{36}$/i;

/** GET /api/inventory?lab=&q=&cursor= : one page, scoped to the labs the user may see. */
export async function GET(request: Request) {
  return route(request, ({ db, actor }) => {
    const url = new URL(request.url);
    const lab = url.searchParams.get("lab") ?? "";
    return listInventory(db, actor, {
      labId: UUID.test(lab) ? lab : undefined,
      q: url.searchParams.get("q") ?? undefined,
      cursor: url.searchParams.get("cursor") ?? undefined,
    });
  });
}
