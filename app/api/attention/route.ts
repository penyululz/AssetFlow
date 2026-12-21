import "@/lib/server/job-kinds";
import { attention, unreadCount } from "@/lib/server/reports/attention";
import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { kick } from "@/lib/server/jobs";

/** GET /api/attention : what needs someone's attention in the person's labs, and how many unread notifications they have. */
export async function GET(request: Request) {
  return route(request, "unmapped", ({ db, actor }) => {
    // Every open page asks this regularly, so background work left waiting by a restart of the host is picked up
    // as soon as any page is open, without their having to open the Background work page.
    kick(db).catch((error: unknown) => console.error("[jobs] the worker stopped", error));
    return snapshot(db, async (tx) => ({ lines: await attention(tx, actor), unread: await unreadCount(tx, actor) }));
  });
}
