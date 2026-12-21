import { edition } from "@/lib/edition/server";
import { listNotifications } from "@/lib/server/reports/attention";
import { route } from "@/lib/server/http";

/** GET /api/notifications?after= : the person's own notifications, newest first, 50 at a time. */
export async function GET(request: Request) {
  return route(request, "session", async (context) =>
    (await edition.read("notifications", context)) ??
      listNotifications(context.db, context.actor, new URL(request.url).searchParams.get("after") ?? undefined));
}