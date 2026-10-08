import { listNotifications } from "@/lib/server/attention";
import { route } from "@/lib/server/http";

/** GET /api/notifications?after= : the person's own notifications, newest first, 50 at a time. */
export async function GET(request: Request) {
  return route(request, ({ db, actor }) => listNotifications(db, actor, new URL(request.url).searchParams.get("after") ?? undefined));
}