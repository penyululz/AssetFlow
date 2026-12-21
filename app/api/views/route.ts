import { route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/principal";
import { listViews, viewSite } from "@/lib/server/assets/views";

/** GET /api/views?screen=inventory : the saved views of a screen. */
export async function GET(request: Request) {
  return route(request,{permission:"inventory.view"},async({db,actor,principal})=>{
    const query=new URL(request.url).searchParams;
    if(principal.kind==="local") return {views:await listViews(db,actor,query.get("screen") ?? "")};
    const id=viewSite(query.toString());
    requirePermission(principal,"inventory.view",id);
    return {views:await listViews(db,actor,"inventory:"+id)};
  });
}