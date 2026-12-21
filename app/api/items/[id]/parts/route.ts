import { getItemRow } from "@/lib/server/assets/inventory";
import { inScope } from "@/lib/server/sites/labs";
import { notFound } from "@/lib/server/errors";
import { getParts } from "@/lib/server/actions/parts";
import { route } from "@/lib/server/http";
import { seatsOnItem } from "@/lib/server/purchasing/licences";

/** GET /api/items/{id}/parts : what the item is fitted in, what is fitted in it, and the licence seats installed on it. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, {permission:"inventory.view"}, async ({ db, actor, labs,principal }) => {
    const raw = (await params).id;
    const id = /^[0-9a-f-]{36}$/i.test(raw) ? raw : "00000000-0000-0000-0000-000000000000";
    if(principal.kind==="account") return db.transaction(async tx=>{
      const item=await getItemRow(tx,id);
      if(!item || !inScope(labs("inventory.view"),item.labId)) throw notFound("Asset unavailable.");
      return getParts(tx,actor,id);
    },{isolationLevel:"repeatable read"});
    return { ...(await getParts(db, actor, id)), seats: await seatsOnItem(db, actor, id) };
  });
}