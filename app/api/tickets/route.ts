import { memberRoute } from "@/lib/server/http";
import { listTickets, ticketCounts, TICKET_VIEWS, type TicketView } from "@/lib/server/tickets";

const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);
const idOrNone = (value: string | null) => (value === "none" ? "none" : id(value));

/**
 * GET /api/tickets?view=&q=&status=&category=&priority=&assignee=&lab=&item=&due=&cursor=
 * A page of the tickets the person may see, most recently active first, with how many match and how many are in each queue.
 */
export async function GET(request: Request) {
  return memberRoute(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const view = query.get("view");
    const due = query.get("due");
    const found = await listTickets(db, actor, {
      view: (TICKET_VIEWS as readonly string[]).includes(view ?? "") ? (view as TicketView) : undefined,
      q: query.get("q") ?? undefined,
      status: query.get("status") ?? undefined,
      categoryId: id(query.get("category")),
      priorityId: id(query.get("priority")),
      assigneeId: idOrNone(query.get("assignee")),
      labId: idOrNone(query.get("lab")),
      itemId: id(query.get("item")),
      dueBefore: due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : undefined,
      cursor: query.get("cursor") ?? undefined,
    });
    return { ...found, counts: await ticketCounts(db, actor) };
  });
}
