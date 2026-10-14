import { memberRoute, readJson } from "@/lib/server/http";
import { syncPull } from "@/lib/server/sync";

/**
 * POST /api/sync/pull { since, generation, held? } : what changed since the cursor, and which of the tickets the
 * device holds it must drop. A read: it is a POST only so the list of held IDs travels in the body.
 */
export async function POST(request: Request) {
  return memberRoute(request, async ({ db, actor }) => {
    const body = await readJson(request);
    return syncPull(db, actor, {
      since: typeof body.since === "number" ? body.since : -1,
      generation: typeof body.generation === "string" ? body.generation : "",
      held: Array.isArray(body.held) ? body.held.filter((id): id is string => typeof id === "string") : undefined,
    });
  });
}
