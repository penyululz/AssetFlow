import { memberRoute } from "@/lib/server/http";
import { ticketOptions } from "@/lib/server/tickets";

/** GET /api/tickets/options : the categories, priorities, sites and (for support) people a ticket form offers. */
export async function GET(request: Request) {
  return memberRoute(request, async ({ db, actor }) => ticketOptions(db, actor));
}
