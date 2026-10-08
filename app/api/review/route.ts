import { route } from "@/lib/server/http";
import { reportHistory, reviewQueue } from "@/lib/server/reports";

/** Weeks waiting for a decision, and every submitted revision the person may see. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => ({ queue: await reviewQueue(db, actor), history: await reportHistory(db, actor) }));
}