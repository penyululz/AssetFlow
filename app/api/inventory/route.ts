import { KINDS, type Kind } from "@/lib/domain/tags";
import {can} from "@/lib/domain/permissions";
import { route } from "@/lib/server/http";
import { equipmentGroups, equipmentStatus, hostedItem, listInventory, SORTS, type Sort } from "@/lib/server/assets/inventory";

const UUID = /^[0-9a-f-]{36}$/i;
/** A comma-separated filter value: any of the listed IDs matches. */
const list = (value: string | null) => (value ? value.split(",").filter((entry) => entry === "none" || UUID.test(entry)).slice(0, 50) : undefined);

/**
 * GET /api/inventory?lab=&q=&kind=&pgroup=&pcat=&ptype=&cond=&phys=&issue=&action=&sort=&archived=&needs=&cursor=
 * One page, scoped to the labs the user may see. cond, phys, issue and action all look at the item's latest assessment.
 */
export async function GET(request: Request) {
  return route(request, { permission: "inventory.view" }, async ({ db, actor, labs, principal }) => {
    const query = new URL(request.url).searchParams;
    const lab = query.get("lab") ?? "";
    const kind = query.get("kind") as Kind;
    const sort = query.get("sort") as Sort;
    if(query.get("summary")==="equipment"){
      const groups=await equipmentStatus(db,labs("inventory.view"),lab);
      return {counts:Object.fromEntries(equipmentGroups.map(key=>[key,groups[key].length]))};
    }
    const result = await listInventory(db, actor, {
      bucket:equipmentGroups.find(key=>key===query.get("bucket")),
      publicSearch: principal.kind === "account",
      limit: principal.kind === "account" ? 20 : undefined,
      labId: UUID.test(lab) ? lab : undefined,
      q: query.get("q") ?? undefined,
      kind: KINDS.includes(kind) ? kind : undefined,
      sort: SORTS.includes(sort) ? sort : undefined,
      archived: query.get("archived") === "1",
      archivedOnly: query.get("archived") === "only",
      equipmentOnly: query.get("bucket") === "equipment",
      needsMaintenance: query.get("needs") === "1",
      productGroups: list(query.get("pgroup")),
      productCategories: list(query.get("pcat")),
      productTypes: list(query.get("ptype")),
      placeId: UUID.test(query.get("place") ?? "") ? query.get("place")! : undefined,
      personId: query.get("person") === "none" ? "none" : UUID.test(query.get("person") ?? "") ? query.get("person")! : undefined,
      warranty: principal.kind === "account" && (!UUID.test(lab) || !can(principal.grants,"finance.view",lab)) ? undefined : (["soon", "expired", "none"] as const).find(value => value === query.get("warranty")),
      verified: (["3m", "6m", "12m", "never"] as const).find((value) => value === query.get("verified")),
      conditions: list(query.get("cond")),
      physicalConditions: list(query.get("phys")),
      issueTypes: list(query.get("issue")),
      actions: list(query.get("action")),
      cursor: query.get("cursor") ?? undefined,
    }, labs("inventory.view"));
    if(principal.kind==="local")return result;
    const directory=query.get("showPerson")==="1"&&can(principal.grants,"people.view",null);
    return {...result,items:result.items.map(item=>directory?
      {...hostedItem(item),custodian:item.person?.name??null}:hostedItem(item))};
  });
}