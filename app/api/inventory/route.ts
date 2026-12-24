import {can} from "@/lib/domain/permissions";
import { route } from "@/lib/server/http";
import { equipmentGroups, equipmentStatus, hostedItem, listInventory } from "@/lib/server/assets/inventory";
import { inventoryQuery } from "@/lib/server/assets/inventory-query";

/**
 * GET /api/inventory?lab=&q=&kind=&pgroup=&pcat=&ptype=&cond=&phys=&issue=&action=&sort=&archived=&needs=&state=&cursor=
 * One page, scoped to the labs the user may see. cond, phys, issue and action all look at the item's latest assessment.
 */
export async function GET(request: Request) {
  return route(request, { permission: "inventory.view" }, async ({ db, actor, labs, principal }) => {
    const query = new URL(request.url).searchParams;
    const lab = query.get("lab") ?? "";
    if(query.get("summary")==="equipment"){
      const groups=await equipmentStatus(db,labs("inventory.view"),lab);
      return {counts:Object.fromEntries(equipmentGroups.map(key=>[key,groups[key].length]))};
    }
    const asked = inventoryQuery(query);
    const result = await listInventory(db, actor, {
      ...asked,
      publicSearch: principal.kind === "account",
      limit: principal.kind === "account" ? 20 : undefined,
      warranty: principal.kind === "account" && (!asked.labId || !can(principal.grants,"finance.view",asked.labId)) ? undefined : asked.warranty,
    }, labs("inventory.view"));
    if(principal.kind==="local")return result;
    const directory=query.get("showPerson")==="1"&&can(principal.grants,"people.view",null);
    return {...result,items:result.items.map(item=>directory?
      {...hostedItem(item),custodian:item.person?.name??null}:hostedItem(item))};
  });
}