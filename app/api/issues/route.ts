import { route } from "@/lib/server/http";
import { issueSummary, listIssues, page } from "@/lib/server/issues";
import { ticketsForWork } from "@/lib/server/tickets";

const PAGE = 100;
const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

/** GET /api/issues?lab=&item=&status=&after= : issues the user may see, oldest first, with their history, 100 at a time. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const scope = { labId: id(query.get("lab")), itemId: id(query.get("item")) };
    const status = query.get("status");
    // A page at a time, in a fixed order; `after` continues from the last row already shown. The summary is counted separately over everything.
    const found = page(await listIssues(db, actor, { ...scope, status: status === "open" || status === "resolved" ? status : undefined, after: query.get("after") ?? undefined, limit: PAGE + 1 }), PAGE);
    return { issues: found.rows, nextCursor: found.nextCursor, summary: await issueSummary(db, actor, scope), tickets: await ticketsForWork(db, actor, { issueIds: found.rows.map((issue) => issue.id) }) };
  });
}