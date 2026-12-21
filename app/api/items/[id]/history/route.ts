import { route } from "@/lib/server/http";
import { assetHistory } from "@/lib/server/assets/asset-history";

export async function GET(request: Request, { params }: { params: Promise<{ id:string }> }) {
  return route(request, { permission: "inventory.view" }, async ({ db, labs }) =>
    assetHistory(db, (await params).id, labs("inventory.view"), labs("repairs.work"), new URL(request.url).searchParams.get("before")));
}
