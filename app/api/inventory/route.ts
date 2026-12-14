import { KINDS, type Kind } from "@/lib/domain/tags";
import { route } from "@/lib/server/http";
import { listInventory, SORTS, type Sort } from "@/lib/server/inventory";

const UUID = /^[0-9a-f-]{36}$/i;
/** A comma-separated filter value: any of the listed IDs matches. */
const list = (value: string | null) => (value ? value.split(",").filter((entry) => entry === "none" || UUID.test(entry)).slice(0, 50) : undefined);

/**
 * GET /api/inventory?lab=&q=&kind=&pgroup=&pcat=&ptype=&cond=&phys=&issue=&action=&sort=&archived=&needs=&cursor=
 * One page, scoped to the labs the user may see. cond, phys, issue and action all look at the item's latest assessment.
 */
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
      needsMaintenance: query.get("needs") === "1",
      productGroups: list(query.get("pgroup")),
      productCategories: list(query.get("pcat")),
      productTypes: list(query.get("ptype")),
      placeId: UUID.test(query.get("place") ?? "") ? query.get("place")! : undefined,
      conditions: list(query.get("cond")),
      physicalConditions: list(query.get("phys")),
      issueTypes: list(query.get("issue")),
      actions: list(query.get("action")),
      cursor: query.get("cursor") ?? undefined,
    });
  });
}