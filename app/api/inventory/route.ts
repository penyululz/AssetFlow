import { KINDS, type Kind } from "@/lib/domain/tags";
import { route } from "@/lib/server/http";
import { listInventory, SORTS, type Sort } from "@/lib/server/inventory";

const UUID = /^[0-9a-f-]{36}$/i;

/** GET /api/inventory?lab=&q=&kind=&sort=&archived=&cursor= : one page, scoped to the labs the user may see. */
export async function GET(request: Request) {
  return route(request, ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const lab = query.get("lab") ?? "";
    const kind = query.get("kind") as Kind;
    const sort = query.get("sort") as Sort;
    return listInventory(db, actor, {
      labId: UUID.test(lab) ? lab : undefined,
      q: query.get("q") ?? undefined,
      kind: KINDS.includes(kind) ? kind : undefined,
      sort: SORTS.includes(sort) ? sort : undefined,
      archived: query.get("archived") === "1",
      cursor: query.get("cursor") ?? undefined,
    });
  });
}