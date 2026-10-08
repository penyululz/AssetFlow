import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { reportHistoryPage, reviewQueue } from "@/lib/server/reports";

/**
 * GET /api/review?after= : weeks waiting for a decision, and submitted reports the person may see,
 * 100 at a time, newest first. Pass the returned nextCursor as `after` for the next page.
 */
export async function GET(request: Request) {
  return route(request, ({ db, actor }) =>
    snapshot(db, async (tx) => {
      const after = new URL(request.url).searchParams.get("after") ?? undefined;
      const page = await reportHistoryPage(tx, actor, after);
      return { queue: after ? [] : await reviewQueue(tx, actor), history: page.rows, nextCursor: page.nextCursor };
    }),
  );
}