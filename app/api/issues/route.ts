import { route } from "@/lib/server/http";
import { hostedIssue, hostedOrder, issueSummary, listIssues, listWorkOrders, page } from "@/lib/server/maintenance/issues";

const PAGE = 100;
const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

/**
 * GET /api/issues?id=&lab=&item=&status=&after= : issues the user may see, oldest first, with their history, 100 at a time.
 * In a shared workspace they belong to the people who repair equipment there; one issue comes with its work orders.
 */
export async function GET(request: Request) {
  return route(request, { permission: "repairs.work" }, async ({ db, actor, labs, principal }) => {
    const query = new URL(request.url).searchParams;
    const scope = { labId: id(query.get("lab")), itemId: id(query.get("item")) };
    const status = query.get("status");
    const permitted = labs("repairs.work");
    const ids = query.has("id") ? [id(query.get("id"))].filter((value): value is string => !!value) : undefined;
    // A page at a time, in a fixed order; `after` continues from the last row already shown. The summary is counted separately over everything.
    const found = page(await listIssues(db, actor, { ...scope, labs: permitted, ids, status: status === "open" || status === "resolved" ? status : undefined, after: query.get("after") ?? undefined, limit: PAGE + 1 }), PAGE);
    if (principal.kind === "local") return { issues: found.rows, nextCursor: found.nextCursor, summary: await issueSummary(db, actor, scope) };
    const one = ids && found.rows[0];
    return {
      issues: found.rows.map(hostedIssue), nextCursor: found.nextCursor,
      orders: one ? (await listWorkOrders(db, actor, { labs: permitted, issueId: one.id })).map(hostedOrder) : undefined,
    };
  });
}
