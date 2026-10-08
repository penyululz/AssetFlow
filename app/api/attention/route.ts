import { attention, unreadCount } from "@/lib/server/attention";
import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";

/** GET /api/attention : what needs someone's attention in the person's labs, and how many unread notifications they have. */
export async function GET(request: Request) {
  return route(request, ({ db, actor }) => snapshot(db, async (tx) => ({ lines: await attention(tx, actor), unread: await unreadCount(tx, actor) })));
}