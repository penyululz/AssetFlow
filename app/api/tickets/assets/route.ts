import { memberRoute } from "@/lib/server/http";
import { ticketAssets } from "@/lib/server/tickets";

/**
 * GET /api/tickets/assets?q=&lab= : up to twenty assets the person may raise a ticket against, by tag or name.
 * It gives the tag, the name and the site only. It is not a way into the inventory.
 */
export async function GET(request: Request) {
  return memberRoute(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const lab = query.get("lab");
    return { assets: await ticketAssets(db, actor, { q: query.get("q") ?? undefined, labId: lab && /^[0-9a-f-]{36}$/i.test(lab) ? lab : undefined }) };
  });
}
