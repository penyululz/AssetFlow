import { edition } from "@/lib/edition/server";
import { changesSince } from "@/lib/server/changes";
import { route } from "@/lib/server/http";

/** GET /api/changes?since= : the small poll. IDs only, never records. */
export async function GET(request: Request) {
  return route(request,"session",async (context) =>
    (await edition.read("changes", context)) ??
      changesSince(context.db, context.actor, Number(new URL(request.url).searchParams.get("since") ?? 0), context.labs("inventory.view")));
}
