import { changesSince } from "@/lib/server/changes";
import { route } from "@/lib/server/http";

/** GET /api/changes?since= : the small poll. IDs only, never records. */
export async function GET(request: Request) {
  return route(request, ({ db, actor }) =>
    changesSince(db, actor, Number(new URL(request.url).searchParams.get("since") ?? 0)),
  );
}
