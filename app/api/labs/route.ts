import { route } from "@/lib/server/http";
import { listLabs } from "@/lib/server/labs";

export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => ({ labs: await listLabs(db, actor) }));
}