import { notFound } from "@/lib/server/errors";
import { memberRoute } from "@/lib/server/http";
import { getTicket, linkableWork, ticketConversation, ticketDetail } from "@/lib/server/tickets";

/**
 * GET /api/tickets/:id : the ticket, its files, its linked work, its history and the first page of its conversation.
 * GET /api/tickets/:id?after=N : the next page of the conversation only.
 * Internal notes, their files and internal events are left out unless the person handles the ticket.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return memberRoute(request, async ({ db, actor }) => {
    const { id } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("That ticket does not exist, or it is not one you can open.");
    const after = new URL(request.url).searchParams.get("after");
    if (after) return ticketConversation(db, actor, await getTicket(db, actor, id), after);
    const detail = await ticketDetail(db, actor, id);
    // What could be linked: the open problems and work of the ticket's own asset. Offered to support only.
    const linkable = detail.ticket.canSupport && detail.ticket.itemId ? await linkableWork(db, detail.ticket.itemId) : [];
    return { ...detail, linkable };
  });
}
