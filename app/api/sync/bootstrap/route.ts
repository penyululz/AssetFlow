import { memberRoute } from "@/lib/server/http";
import { syncBootstrap } from "@/lib/server/sync";

/** GET /api/sync/bootstrap?cursor= : a page of everything the person may see, for a device's first copy. */
export async function GET(request: Request) {
  return memberRoute(request, async ({ db, actor }) => syncBootstrap(db, actor, new URL(request.url).searchParams.get("cursor") ?? undefined));
}
