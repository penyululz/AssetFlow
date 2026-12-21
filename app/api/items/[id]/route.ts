import { route } from "@/lib/server/http";
import { profile } from "@/lib/server/assets/asset-evidence";
import { getItemDetail } from "@/lib/server/assets/inventory";

/** Full details and history of one item, for its page and for editing. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, { permission: "inventory.view" }, async ({ db, actor, labs, principal }) => {
    const id = (await params).id;
    const includeRemoved = new URL(request.url).searchParams.get("removed") === "1";
    return db.transaction(async tx=>{
    const detail = await getItemDetail(tx, actor, /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000", { includeRemoved: principal.kind === "local" && includeRemoved }, labs("inventory.view"));
    if (principal.kind === "local") return detail;
    return profile(detail,principal);
    },{isolationLevel:"repeatable read"});
  });
}