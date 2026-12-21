/**
 * Maintenance and incident facts for a report date, rebuilt from the append-only histories.
 *
 * A report for an earlier Friday must say what was true on that Friday, in that lab. The issue and
 * work-order rows only hold today's state, so nothing here reads their status, resolved quantity or
 * completion fields: the state is replayed from issue_events and work_order_events up to the end of the
 * report date (Malaysia time). Which lab a record belonged to is also taken for that date:
 *  - what was open at the end of the day belongs to the lab the item was in at the end of that day
 *    (from item_state_history);
 *  - something that happened belongs to the lab the item was in when it happened (stored on the event).
 * These queries are complete: they have no row limit, because a report that silently leaves records out is wrong.
 *
 * Not reconstructed, because no dated history of them is kept: a work order's owner, priority and due
 * date. Those are today's values.
 */
import { sql, type SQL } from "drizzle-orm";
import { NEEDS_REASON, TERMINAL, COMPLETED } from "@/lib/domain/work-status";
import { timeZone } from "@/lib/domain/zone";
import { rows, type Tx } from "../db";

const DAY = 86_400_000;
const localDate = (column: string) => sql`to_char((${sql.raw(column)} at time zone ${timeZone()})::date, 'YYYY-MM-DD')`;
const onOrBefore = (column: string, date: string) => sql`(${sql.raw(column)} at time zone ${timeZone()})::date <= ${date}::date`;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
export const addDays = (date: string, count: number) => new Date(Date.parse(`${date}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);
/** The instant a calendar day ends in the reporting time zone. */
export const endOfDay = (date: string) => sql`((${date}::date + 1)::timestamp at time zone ${timeZone()})`;
/** True when the item (an SQL expression for its id) was in the lab at the end of that day. */
export const inLabAtEndOf = (item: SQL, labId: string, date: string) => sql`exists (
  select 1 from item_state_history h where h.item_id = ${item} and h.lab_id = ${labId}
    and h.valid_from < ${endOfDay(date)} and (h.valid_to is null or h.valid_to >= ${endOfDay(date)}))`;
/** The lab an event happened in: stored on the event, or for events from before that was kept, the item's lab today. */
const eventLab = sql`coalesce(e.lab_id, i.lab_id)`;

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
const issueRef = sql`'ISS-' || lpad(s.number::text, greatest(5, length(s.number::text)), '0')`;
const orderRef = sql`'WO-' || lpad(w.number::text, greatest(5, length(w.number::text)), '0')`;

/** Units of an issue still outstanding after these events: resolutions count only since the latest reopening. */
export function outstandingAfter(affected: number, events: Pick<IssueEvent, "kind" | "quantity">[]): number {
  let outstanding = affected;
  for (const event of events) {
    if (event.kind === "reopened") outstanding = affected;
    else if (event.kind === "resolved") outstanding = 0;
    else if (event.kind === "partly_resolved") outstanding = Math.max(0, outstanding - (event.quantity ?? 0));
  }
  return outstanding;
}

/** Issues open at the end of `asOf` on items that were in the lab at the end of that day, with the quantities and age they had then. */
export async function issuesOpenAsOf(tx: Tx, labId: string, asOf: string): Promise<OpenIssue[]> {
  const list = rows<{ id: string; ref: string; tag: string; itemName: string; summary: string; firstIdentified: string; affected: number }>(
    await tx.execute(sql`
      select s.id, ${issueRef} as ref, i.tag, n.name as "itemName", s.summary,
        to_char(s.first_identified, 'YYYY-MM-DD') as "firstIdentified", s.affected_quantity as affected
      from issues s join items i on i.id = s.item_id join item_names n on n.id = i.name_id
      where s.first_identified <= ${asOf}::date and ${inLabAtEndOf(sql`s.item_id`, labId, asOf)} order by s.first_identified, s.number`),
  );
  if (list.length === 0) return [];
  const ids = sql`(${sql.join(list.map((issue) => sql`${issue.id}::uuid`), sql`, `)})`;
  // Every event of these issues up to the date counts towards their state, wherever the item was at the time.
  const events = rows<IssueEvent>(
    await tx.execute(sql`
      select e.issue_id as "issueId", e.kind, e.quantity, e.note, ${localDate("e.at")} as "on", u.name as by
      from issue_events e join users u on u.id = e.actor_id where e.issue_id in ${ids} and ${onOrBefore("e.at", asOf)} order by e.id`),
  );
  const open = list
    .map((issue) => ({ issue, outstanding: outstandingAfter(issue.affected, events.filter((event) => event.issueId === issue.id)) }))
    .filter((entry) => entry.outstanding > 0);
  if (open.length === 0) return [];
  const types = rows<{ issueId: string; label: string }>(
    await tx.execute(sql`select l.issue_id as "issueId", o.label from issue_type_links l join ref_options o on o.id = l.option_id where l.issue_id in ${ids} order by o.sort_order`),
  );
  return open.map(({ issue, outstanding }) => ({
    ref: issue.ref, tag: issue.tag, itemName: issue.itemName, summary: issue.summary,
    types: types.filter((entry) => entry.issueId === issue.id).map((entry) => entry.label),
    firstIdentified: issue.firstIdentified, ageDays: daysBetween(issue.firstIdentified, asOf), affected: issue.affected, outstanding,
  }));
}

const finished = (key: string | null | undefined) => key != null && TERMINAL.includes(key);

/** Work orders that existed and were not finished at the end of `asOf`, on items in the lab at the end of that day, with the status they had then. */
export async function workOrdersOpenAsOf(tx: Tx, labId: string, asOf: string): Promise<OpenOrder[]> {
  const list = rows<{ id: string; ref: string; title: string; tag: string; itemName: string; priority: string; owner: string | null; dueDate: string | null; holdReason: string | null; events: number }>(
    await tx.execute(sql`
      select w.id, ${orderRef} as ref, w.title, i.tag, n.name as "itemName", pr.label as priority, ow.name as owner,
        to_char(w.due_date, 'YYYY-MM-DD') as "dueDate", w.hold_reason as "holdReason",
        (select count(*)::int from work_order_events e where e.work_order_id = w.id) as events
      from work_orders w join items i on i.id = w.item_id join item_names n on n.id = i.name_id
        join ref_options pr on pr.id = w.priority_id left join users ow on ow.id = w.owner_id
      where ${onOrBefore("w.created_at", asOf)} and ${inLabAtEndOf(sql`w.item_id`, labId, asOf)}
      order by pr.sort_order, w.due_date nulls last, w.number`),
  );
  if (list.length === 0) return [];
  const events = rows<{ orderId: string; toKey: string | null; toLabel: string; note: string | null }>(
    await tx.execute(sql`
      select e.work_order_id as "orderId", t.seed_key as "toKey", t.label as "toLabel", e.note
      from work_order_events e join ref_options t on t.id = e.to_status_id
      where e.work_order_id in (${sql.join(list.map((order) => sql`${order.id}::uuid`), sql`, `)}) and ${onOrBefore("e.at", asOf)} order by e.id`),
  );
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

/**
 * What happened in a lab between two dates (inclusive): issues raised, resolved and reopened, and every
 * work-order step. An event belongs to the lab its item was in when it happened, so moving the item
 * later does not move its past with it.
 */
export async function activityBetween(tx: Tx, labId: string, from: string, to: string): Promise<ActivityLine[]> {
  const inRange = (column: string) => sql`(${sql.raw(column)} at time zone ${timeZone()})::date between ${from}::date and ${to}::date`;
  const issueEvents = rows<{ kind: string; quantity: number | null; note: string | null; on: string; by: string; at: string; ref: string; tag: string; itemName: string; summary: string; affected: number; firstIdentified: string }>(
    await tx.execute(sql`
      select e.kind, e.quantity, e.note, ${localDate("e.at")} as "on", u.name as by, to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as at,
        ${issueRef} as ref, i.tag, n.name as "itemName", s.summary, s.affected_quantity as affected, to_char(s.first_identified, 'YYYY-MM-DD') as "firstIdentified"
      from issue_events e join issues s on s.id = e.issue_id join items i on i.id = s.item_id join item_names n on n.id = i.name_id join users u on u.id = e.actor_id
      where ${eventLab} = ${labId}
        and ((e.kind <> 'raised' and ${inRange("e.at")}) or (e.kind = 'raised' and s.first_identified between ${from}::date and ${to}::date))
      order by e.id`),
  );
  const orderEvents = rows<{ fromKey: string | null; toKey: string | null; toLabel: string; note: string | null; on: string; by: string; at: string; ref: string; title: string; tag: string; itemName: string }>(
    await tx.execute(sql`
      select f.seed_key as "fromKey", t.seed_key as "toKey", t.label as "toLabel", e.note, ${localDate("e.at")} as "on", u.name as by,
        to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as at, ${orderRef} as ref, w.title, i.tag, n.name as "itemName"
      from work_order_events e join work_orders w on w.id = e.work_order_id join items i on i.id = w.item_id join item_names n on n.id = i.name_id
        join ref_options t on t.id = e.to_status_id left join ref_options f on f.id = e.from_status_id join users u on u.id = e.actor_id
      where ${eventLab} = ${labId} and ${inRange("e.at")} order by e.id`),
  );
  const lines: (ActivityLine & { at: string })[] = [];
  for (const event of issueEvents) {
    if (event.kind === "raised") {
      // An issue counts from the day it was first noticed, which can be earlier than the day it was typed in.
      lines.push({ at: `${event.firstIdentified}T00:00:00`, kind: "issue_raised", ref: event.ref, tag: event.tag, itemName: event.itemName, text: `${event.summary} (${event.affected} affected)`, on: event.firstIdentified, by: event.by });
      continue;
    }
    const kind = event.kind === "resolved" ? "issue_resolved" : event.kind === "partly_resolved" ? "issue_partly_resolved" : event.kind === "reopened" ? "issue_reopened" : null;
    if (!kind) continue;
    const count = kind === "issue_reopened" ? "" : ` (${event.quantity ?? event.affected} of ${event.affected})`;
    lines.push({ at: event.at, kind, ref: event.ref, tag: event.tag, itemName: event.itemName, text: `${event.summary}${count}${event.note ? `: ${event.note}` : ""}`, on: event.on, by: event.by });
  }
  for (const event of orderEvents) {
    const kind: ActivityLine["kind"] =
      event.fromKey === null ? "work_created"
      : finished(event.fromKey) ? "work_reopened"
      : event.toKey === COMPLETED ? "work_completed"
      : finished(event.toKey) ? "work_cancelled"
      : "work_progress";
    const note = kind === "work_created" ? "" : `${event.toLabel}${event.note ? `: ${event.note}` : ""}`;
    lines.push({ at: event.at, kind, ref: event.ref, tag: event.tag, itemName: event.itemName, text: note ? `${event.title}. ${note}` : event.title, on: event.on, by: event.by });
  }
  // Oldest first; ties keep issue events before work events, each in the order they were recorded.
  return lines
    .map((line, index) => ({ line, index }))
    .sort((a, b) => a.line.on.localeCompare(b.line.on) || a.line.at.localeCompare(b.line.at) || a.index - b.index)
    .map(({ line: { at: _at, ...line } }) => line);
}
