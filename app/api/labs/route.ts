import { route } from "@/lib/server/http";
import { listLabs } from "@/lib/server/sites/labs";

export async function GET(request: Request) {
  return route(request, { permission: "inventory.view" }, async ({ db, labs }) => ({ labs: await listLabs(db, labs("inventory.view")) }));
}