/**
 * Maintenance and incident facts for a report date, rebuilt from the append-only histories.
 *
 * A report for an earlier Friday must say what was true on that Friday. The issue and work-order rows
 * only hold today's state, so nothing here reads their status, resolved quantity or completion fields:
 * the state is replayed from issue_events and work_order_events up to the end of the report date
 * (Malaysia time). These queries are complete: they have no row limit, because a report that silently
 * leaves records out is wrong.
 *
 * Not reconstructed, because no dated history of them is kept: a work order's owner, priority and due
 * date, and the lab an item was in. Those are today's values.
 */
import { sql } from "drizzle-orm";
import { NEEDS_REASON, TERMINAL, COMPLETED } from "@/lib/domain/work-status";
import { rows, type Tx } from "./db";

const ZONE = "Asia/Kuala_Lumpur";
const DAY = 86_400_000;
const localDate = (column: string) => sql.raw(`to_char((${column} at time zone '${ZONE}')::date, 'YYYY-MM-DD')`);
const onOrBefore = (column: string, date: string) => sql`(${sql.raw(column)} at time zone ${ZONE})::date <= ${date}::date`;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
export const addDays = (date: string, count: number) => new Date(Date.parse(`${date}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);

export type OpenIssue = { ref: string; tag: string; itemName: string; summary: string; types: string[]; firstIdentified: string; ageDays: number; affected: number; outstanding: number };
export type OpenOrder = { ref: string; title: string; tag: string; itemName: string; priority: string; status: string; owner: string | null; dueDate: string | null; overdue: boolean; holdReason: string | null };
export type ActivityLine = {
  kind: "issue_raised" | "issue_partly_resolved" | "issue_resolved" | "issue_reopened" | "work_created" | "work_progress" | "work_completed" | "work_cancelled" | "work_reopened";
  ref: string;
  tag: string;
  itemName: string;
  text: string;
  on: string;
  by: string;
};

type IssueEvent = { issueId: string; kind: string; quantity: number | null; note: string | null; on: string; by: string };

async function issueHistory(tx: Tx, labId: string, asOf: string) {
  const list = rows<{ id: string; ref: string; tag: string; itemName: string; summary: string; firstIdentified: string; affected: number }>(
    await tx.execute(sql`
      select s.id, 'ISS-' || lpad(s.number::text, 5, '0') as ref, i.tag, n.name as "itemName", s.summary,
        to_char(s.first_identified, 'YYYY-MM-DD') as "firstIdentified", s.affected_quantity as affected
      from issues s join items i on i.id = s.item_id join item_names n on n.id = i.name_id
      where i.lab_id = ${labId} and s.first_identified <= ${asOf}::date order by s.first_identified, s.number`),
  );
  const events = rows<IssueEvent>(
    await tx.execute(sql`
      select e.issue_id as "issueId", e.kind, e.quantity, e.note, ${localDate("e.at")} as "on", u.name as by
      from issue_events e join issues s on s.id = e.issue_id join items i on i.id = s.item_id join users u on u.id = e.actor_id
      where i.lab_id = ${labId} and ${onOrBefore("e.at", asOf)} order by e.id`),
  );
  return { list, events };
}

/** Units of an issue still outstanding after these events: resolutions count only since the latest reopening. */
function outstandingAfter(affected: number, events: IssueEvent[]): number {
  let outstanding = affected;
  for (const event of events) {
    if (event.kind === "reopened") outstanding = affected;
    else if (event.kind === "resolved") outstanding = 0;
    else if (event.kind === "partly_resolved") outstanding = Math.max(0, outstanding - (event.quantity ?? 0));
  }
  return outstanding;
}

/** Issues open at the end of `asOf`, with the quantities and age they had on that day. */
export async function issuesOpenAsOf(tx: Tx, labId: string, asOf: string): Promise<OpenIssue[]> {
  const { list, events } = await issueHistory(tx, labId, asOf);
  const open = list
    .map((issue) => ({ issue, outstanding: outstandingAfter(issue.affected, events.filter((event) => event.issueId === issue.id)) }))
    .filter((entry) => entry.outstanding > 0);
  if (open.length === 0) return [];
  const types = rows<{ issueId: string; label: string }>(
    await tx.execute(sql`
      select l.issue_id as "issueId", o.label from issue_type_links l join ref_options o on o.id = l.option_id
      join issues s on s.id = l.issue_id join items i on i.id = s.item_id where i.lab_id = ${labId} order by o.sort_order`),
  );
  return open.map(({ issue, outstanding }) => ({
    ref: issue.ref, tag: issue.tag, itemName: issue.itemName, summary: issue.summary,
    types: types.filter((entry) => entry.issueId === issue.id).map((entry) => entry.label),
    firstIdentified: issue.firstIdentified, ageDays: daysBetween(issue.firstIdentified, asOf), affected: issue.affected, outstanding,
  }));
}

type OrderEvent = { orderId: string; fromKey: string | null; toKey: string | null; toLabel: string; note: string | null; on: string; by: string };

async function orderHistory(tx: Tx, labId: string, asOf: string) {
  const list = rows<{ id: string; ref: string; title: string; tag: string; itemName: string; priority: string; owner: string | null; dueDate: string | null; holdReason: string | null; events: number }>(
    await tx.execute(sql`
      select w.id, 'WO-' || lpad(w.number::text, 5, '0') as ref, w.title, i.tag, n.name as "itemName", pr.label as priority, ow.name as owner,
        to_char(w.due_date, 'YYYY-MM-DD') as "dueDate", w.hold_reason as "holdReason",
        (select count(*)::int from work_order_events e where e.work_order_id = w.id) as events
      from work_orders w join items i on i.id = w.item_id join item_names n on n.id = i.name_id
        join ref_options pr on pr.id = w.priority_id left join users ow on ow.id = w.owner_id
      where i.lab_id = ${labId} and ${onOrBefore("w.created_at", asOf)} order by pr.sort_order, w.due_date nulls last, w.number`),
  );
  const events = rows<OrderEvent>(
    await tx.execute(sql`
      select e.work_order_id as "orderId", f.seed_key as "fromKey", t.seed_key as "toKey", t.label as "toLabel", e.note, ${localDate("e.at")} as "on", u.name as by
      from work_order_events e join work_orders w on w.id = e.work_order_id join items i on i.id = w.item_id
        join ref_options t on t.id = e.to_status_id left join ref_options f on f.id = e.from_status_id join users u on u.id = e.actor_id
      where i.lab_id = ${labId} and ${onOrBefore("e.at", asOf)} order by e.id`),
  );
  return { list, events };
}

const finished = (key: string | null | undefined) => key != null && TERMINAL.includes(key);

/** Work orders that existed and were not finished at the end of `asOf`, with the status they had then. */
export async function workOrdersOpenAsOf(tx: Tx, labId: string, asOf: string): Promise<OpenOrder[]> {
  const { list, events } = await orderHistory(tx, labId, asOf);
  const open: OpenOrder[] = [];
  for (const order of list) {
    const history = events.filter((event) => event.orderId === order.id);
    const last = history.at(-1);
    if (finished(last?.toKey)) continue;
    // The waiting reason on the row belongs to today's status. It applies only if nothing has happened since the report date.
    const unchangedSince = history.length === order.events;
    const holdReason = unchangedSince ? order.holdReason : last?.toKey && NEEDS_REASON.includes(last.toKey) ? last.note : null;
    open.push({
      ref: order.ref, title: order.title, tag: order.tag, itemName: order.itemName, priority: order.priority, status: last?.toLabel ?? "Pending",
      owner: order.owner, dueDate: order.dueDate, overdue: order.dueDate !== null && order.dueDate < asOf, holdReason,
    });
  }
  return open;
}

/** What happened between two dates (inclusive): issues raised, resolved and reopened, and every work-order step. */
export async function activityBetween(tx: Tx, labId: string, from: string, to: string): Promise<ActivityLine[]> {
  const issues = await issueHistory(tx, labId, to);
  const orders = await orderHistory(tx, labId, to);
  const lines: (ActivityLine & { order: number })[] = [];
  let order = 0;
  for (const issue of issues.list) {
    const raised = issues.events.find((event) => event.issueId === issue.id && event.kind === "raised");
    if (issue.firstIdentified >= from) {
      lines.push({ order: order++, kind: "issue_raised", ref: issue.ref, tag: issue.tag, itemName: issue.itemName, text: `${issue.summary} (${issue.affected} affected)`, on: issue.firstIdentified, by: raised?.by ?? "" });
    }
    for (const event of issues.events) {
      if (event.issueId !== issue.id || event.on < from || event.kind === "raised") continue;
      const kind = event.kind === "resolved" ? "issue_resolved" : event.kind === "partly_resolved" ? "issue_partly_resolved" : event.kind === "reopened" ? "issue_reopened" : null;
      if (!kind) continue;
      const count = kind === "issue_reopened" ? "" : ` (${event.quantity ?? issue.affected} of ${issue.affected})`;
      lines.push({ order: order++, kind, ref: issue.ref, tag: issue.tag, itemName: issue.itemName, text: `${issue.summary}${count}${event.note ? `: ${event.note}` : ""}`, on: event.on, by: event.by });
    }
  }
  for (const work of orders.list) {
    for (const event of orders.events) {
      if (event.orderId !== work.id || event.on < from) continue;
      const kind: ActivityLine["kind"] =
        event.fromKey === null ? "work_created"
        : finished(event.fromKey) ? "work_reopened"
        : event.toKey === COMPLETED ? "work_completed"
        : finished(event.toKey) ? "work_cancelled"
        : "work_progress";
      const note = kind === "work_created" ? "" : `${event.toLabel}${event.note ? `: ${event.note}` : ""}`;
      lines.push({ order: order++, kind, ref: work.ref, tag: work.tag, itemName: work.itemName, text: note ? `${work.title}. ${note}` : work.title, on: event.on, by: event.by });
    }
  }
  return lines.sort((a, b) => a.on.localeCompare(b.on) || a.order - b.order).map(({ order: _order, ...line }) => line);
}