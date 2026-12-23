import { sql } from "drizzle-orm";
import { rows } from "@/lib/server/db";
import { repairState } from "@/lib/server/maintenance/repair-state";
import { route } from "@/lib/server/http";
import { hostedIssue, hostedOrder, listIssues, listWorkOrders, page } from "@/lib/server/maintenance/issues";
import { edition } from "@/lib/edition/server";
import { repairCosts } from "@/lib/server/maintenance/repair-costs";
import { getSettings } from "@/lib/server/settings";

const PAGE = 100;
const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);
const ids = (value: string | null) => (value ? value.split(",").filter((entry) => /^[0-9a-f-]{36}$/i.test(entry)).slice(0, 20) : undefined);

/**
 * GET /api/workorders?lab=&item=&priority=&status=&open=1&after=   (100 at a time, most urgent first)
 * Priority and status filters apply to the same work order.
 */
export async function GET(request: Request) {
  return route(request, { permission: "repairs.work" }, async ({ db, actor, labs, principal }) => {
    const query = new URL(request.url).searchParams;
    const found = page(
      await listWorkOrders(db, actor, {
        labs: labs("repairs.work"),
        labId: id(query.get("lab")),
        itemId: id(query.get("item")),
        priorityIds: ids(query.get("priority")),
        statusIds: ids(query.get("status")),
        pendingReturn: query.get("pending") === "1",
        ids: query.has("id") ? [id(query.get("id"))].filter((v):v is string => !!v) : undefined,
        open: query.get("open") === "1",
        after: query.get("after") ?? undefined,
        limit: PAGE + 1,
      }),
      PAGE,
    );
    if (principal.kind === "local") return { workOrders: found.rows, nextCursor: found.nextCursor };
    const order = query.has("id") ? found.rows[0] : undefined;
    const linkedRequests=order?await edition.linkedRequests(db,principal,order.labId,order.id):undefined;
    const state = order ? await repairState(db,order.id,order.labId,actor.id) : null;
    // The problem behind this repair is closed separately, so the order says whether it still is open.
    const issue = order?.issueId ? (await listIssues(db, actor, { ids: [order.issueId] })).map(hostedIssue)[0] : undefined;
    // Labour and parts are shown and recorded only with finance access at the order's site.
    const costs = order ? repairCosts(principal, order) : null;
    const currency = costs?.canEdit ? (await getSettings(db)).defaultCurrency : null;
    const priorities = query.has("priorities") ? rows<{id:string; label:string}>(await db.execute(sql`
      select id,label from ref_options where seed_key like 'priority.%' and archived_at is null order by sort_order`)) : [];
    const issueTypes=query.has("intake")?rows<{id:string;label:string}>(await db.execute(sql`
      select id,label from ref_options where field='issue_types' and seed_key is distinct from 'issue_types.no_issue'
        and archived_at is null order by sort_order,label`)):undefined;
    return {
      state, issue, linkedRequests, priorities, issueTypes, costs, currency, workOrders: found.rows.map(hostedOrder),
      nextCursor: found.nextCursor,
    };
  });
}