import { route } from "@/lib/server/http";
import { listViews } from "@/lib/server/views";

/** GET /api/views?screen=inventory : the signed-in person's saved views of a screen. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => ({ views: await listViews(db, actor, new URL(request.url).searchParams.get("screen") ?? "") }));
}