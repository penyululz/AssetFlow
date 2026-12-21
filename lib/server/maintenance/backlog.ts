/**
 * Reconciles a lab's issues and work orders over a period.
 *
 * A record counts towards a lab while it is open AND its item is in that lab. That can start four ways
 * (raised here, reopened here, or moved in while open; for work: created, reopened, moved in) and end
 * three ways (resolved here, or moved out while open; for work: completed or cancelled here, moved out).
 * Every one of those is counted, each at the moment it happened, so
 *
 *   open at the start + raised + reopened + moved in - resolved - moved out = open at the end
 *
 * holds by construction, and a transfer to another lab can no longer carry a record's past into the
 * other lab's report. Where an item was at each moment comes from item_state_history.
 */
import { sql } from "drizzle-orm";
import { TERMINAL } from "@/lib/domain/work-status";
import { timeZone } from "@/lib/domain/zone";
import { rows, type Tx } from "../db";

const DAY = 86_400_000;
const ms = (column: string) => sql.raw(`(extract(epoch from ${column}) * 1000)::float8`);
const dateOf = (instant: number) => new Intl.DateTimeFormat("en-CA", { timeZone: timeZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(instant));

export type IssueLine = { ref: string; tag: string; itemName: string; summary: string; firstIdentified: string; raisedInPeriod: boolean; reopened: number; resolved: number; movedIn: number; movedOut: number; openAtEnd: boolean; ageDays: number | null };
export type OrderLine = { ref: string; title: string; tag: string; itemName: string; priority: string; owner: string | null; createdOn: string; createdInPeriod: boolean; movedIn: number; movedOut: number; statusAtEnd: string; openAtEnd: boolean; dueDate: string | null; overdueAtEnd: boolean; finishedOn: string | null };
export type Backlog = {
  issues: { opening: number; raised: number; reopened: number; resolved: number; transferredIn: number; transferredOut: number; closing: number; balanced: boolean; rows: IssueLine[] };
  workOrders: { opening: number; created: number; reopened: number; completed: number; cancelled: number; transferredIn: number; transferredOut: number; closing: number; overdueAtEnd: number; balanced: boolean; rows: OrderLine[] };
};

type Stay = { itemId: string; labId: string; from: number; to: number | null };

export async function reconcile(tx: Tx, labId: string, from: string, to: string): Promise<Backlog> {
  // The period is [start, end): from the first instant of the first day to the first instant after the last day.
  const bounds = rows<{ start: number; end: number }>(
    await tx.execute(sql`
      select (extract(epoch from (${from}::date::timestamp at time zone ${timeZone()})) * 1000)::float8 as start,
             (extract(epoch from ((${to}::date + 1)::timestamp at time zone ${timeZone()})) * 1000)::float8 as end`),
  )[0]!;
  const { start, end } = bounds;
  // Items that were in this lab at any time before the period ended. Only their records can matter.
  const everHere = sql`(select distinct h.item_id from item_state_history h where h.lab_id = ${labId} and (extract(epoch from h.valid_from) * 1000)::float8 < ${end})`;
  const stays = rows<Stay>(
    await tx.execute(sql`
      select h.item_id as "itemId", h.lab_id as "labId", ${ms("h.valid_from")} as "from", ${ms("h.valid_to")} as "to"
      from item_state_history h where h.item_id in ${everHere} order by h.item_id, h.valid_from, h.id`),
  );
  const staysOf = new Map<string, Stay[]>();
  for (const stay of stays) staysOf.set(stay.itemId, [...(staysOf.get(stay.itemId) ?? []), stay]);
  /** The lab an item was in at an instant; null before it existed. */
  const labAt = (itemId: string, instant: number) => (staysOf.get(itemId) ?? []).find((stay) => stay.from <= instant && (stay.to === null || instant < stay.to))?.labId ?? null;
  const here = (itemId: string, instant: number) => labAt(itemId, instant) === labId;
  /**
   * The lab an item was in just BEFORE an instant. Period boundaries ask "what was open just before": the lab
   * has to be asked the same way, or a move that happens exactly on a boundary is counted on both sides of it.
   */
  const hereBefore = (itemId: string, instant: number) => ((staysOf.get(itemId) ?? []).find((stay) => stay.from < instant && (stay.to === null || stay.to >= instant))?.labId ?? null) === labId;
  /** Instants within the period at which the item entered (+1) or left (-1) this lab. */
  const moves = (itemId: string) => {
    const list: { at: number; direction: 1 | -1 }[] = [];
    let before: string | null = null;
    for (const stay of staysOf.get(itemId) ?? []) {
      if (stay.labId !== before) {
        // The first row is the item coming into existence, not a move between labs.
        if (before !== null && stay.from >= start && stay.from < end) {
          if (stay.labId === labId) list.push({ at: stay.from, direction: 1 });
          else if (before === labId) list.push({ at: stay.from, direction: -1 });
        }
        before = stay.labId;
      }
    }
    return list;
  };

  // ---- issues ----
  const issueList = rows<{ id: string; itemId: string; ref: string; tag: string; itemName: string; summary: string; firstIdentified: string; exists: number }>(
    await tx.execute(sql`
      select s.id, s.item_id as "itemId", 'ISS-' || lpad(s.number::text, greatest(5, length(s.number::text)), '0') as ref, i.tag, n.name as "itemName", s.summary,
        to_char(s.first_identified, 'YYYY-MM-DD') as "firstIdentified",
        (extract(epoch from (s.first_identified::timestamp at time zone ${timeZone()})) * 1000)::float8 as exists
      from issues s join items i on i.id = s.item_id join item_names n on n.id = i.name_id
      where s.item_id in ${everHere} and s.first_identified <= ${to}::date order by s.first_identified, s.number`),
  );
  const issueEvents = rows<{ issueId: string; kind: "resolved" | "reopened"; at: number }>(
    await tx.execute(sql`
      select e.issue_id as "issueId", e.kind, ${ms("e.at")} as at from issue_events e join issues s on s.id = e.issue_id
      where s.item_id in ${everHere} and e.kind in ('resolved', 'reopened') and (extract(epoch from e.at) * 1000)::float8 < ${end} order by e.id`),
  );
  const issues: Backlog["issues"] = { opening: 0, raised: 0, reopened: 0, resolved: 0, transferredIn: 0, transferredOut: 0, closing: 0, balanced: true, rows: [] };
  for (const found of issueList) {
    // An issue can be dated to before its item was registered. It cannot belong to a lab before the item does,
    // so for counting it starts when the item's record starts.
    const issue = { ...found, exists: Math.max(found.exists, staysOf.get(found.itemId)?.[0]?.from ?? found.exists) };
    const events = issueEvents.filter((event) => event.issueId === issue.id);
    /** Open just before `instant`: it exists by then and its last full resolution, if any, was followed by a reopening. */
    const openBefore = (instant: number) => issue.exists < instant && events.filter((event) => event.at < instant).at(-1)?.kind !== "resolved";
    const line = { raised: false, reopened: 0, resolved: 0, movedIn: 0, movedOut: 0 };
    if (issue.exists >= start && here(issue.itemId, issue.exists)) line.raised = true;
    for (const event of events) {
      if (event.at < start || !here(issue.itemId, event.at)) continue;
      if (event.kind === "reopened") line.reopened += 1;
      else line.resolved += 1;
    }
    for (const move of moves(issue.itemId)) {
      const open = openBefore(move.at);
      if (!open) continue;
      if (move.direction === 1) line.movedIn += 1;
      else line.movedOut += 1;
    }
    const openAtStart = openBefore(start) && hereBefore(issue.itemId, start);
    const openAtEnd = openBefore(end) && hereBefore(issue.itemId, end);
    if (openAtStart) issues.opening += 1;
    if (line.raised) issues.raised += 1;
    issues.reopened += line.reopened;
    issues.resolved += line.resolved;
    issues.transferredIn += line.movedIn;
    issues.transferredOut += line.movedOut;
    if (openAtEnd) issues.closing += 1;
    if (openAtStart || openAtEnd || line.raised || line.reopened || line.resolved || line.movedIn || line.movedOut) {
      issues.rows.push({
        ref: issue.ref, tag: issue.tag, itemName: issue.itemName, summary: issue.summary, firstIdentified: issue.firstIdentified, raisedInPeriod: line.raised,
        reopened: line.reopened, resolved: line.resolved, movedIn: line.movedIn, movedOut: line.movedOut, openAtEnd,
        ageDays: openAtEnd ? Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${issue.firstIdentified}T00:00:00Z`)) / DAY) : null,
      });
    }
  }
  issues.balanced = issues.opening + issues.raised + issues.reopened + issues.transferredIn - issues.resolved - issues.transferredOut === issues.closing;

  // ---- work orders ----
  const orderList = rows<{ id: string; itemId: string; ref: string; title: string; tag: string; itemName: string; priority: string; owner: string | null; created: number; dueDate: string | null }>(
    await tx.execute(sql`
      select w.id, w.item_id as "itemId", 'WO-' || lpad(w.number::text, greatest(5, length(w.number::text)), '0') as ref, w.title, i.tag, n.name as "itemName",
        p.label as priority, u.name as owner, ${ms("w.created_at")} as created, to_char(w.due_date, 'YYYY-MM-DD') as "dueDate"
      from work_orders w join items i on i.id = w.item_id join item_names n on n.id = i.name_id
        join ref_options p on p.id = w.priority_id left join users u on u.id = w.owner_id
      where w.item_id in ${everHere} and (extract(epoch from w.created_at) * 1000)::float8 < ${end} order by w.number`),
  );
  const orderEvents = rows<{ orderId: string; fromKey: string | null; toKey: string | null; toLabel: string; at: number }>(
    await tx.execute(sql`
      select e.work_order_id as "orderId", f.seed_key as "fromKey", t.seed_key as "toKey", t.label as "toLabel", ${ms("e.at")} as at
      from work_order_events e join work_orders w on w.id = e.work_order_id
        join ref_options t on t.id = e.to_status_id left join ref_options f on f.id = e.from_status_id
      where w.item_id in ${everHere} and (extract(epoch from e.at) * 1000)::float8 < ${end} order by e.id`),
  );
  const finished = (key: string | null | undefined) => key != null && TERMINAL.includes(key);
  const workOrders: Backlog["workOrders"] = { opening: 0, created: 0, reopened: 0, completed: 0, cancelled: 0, transferredIn: 0, transferredOut: 0, closing: 0, overdueAtEnd: 0, balanced: true, rows: [] };
  for (const order of orderList) {
    const events = orderEvents.filter((event) => event.orderId === order.id);
    const openBefore = (instant: number) => order.created < instant && !finished(events.filter((event) => event.at < instant).at(-1)?.toKey);
    const line = { created: false, reopened: 0, completed: 0, cancelled: 0, movedIn: 0, movedOut: 0 };
    if (order.created >= start && here(order.itemId, order.created)) line.created = true;
    for (const event of events) {
      if (event.at < start || !here(order.itemId, event.at)) continue;
      if (finished(event.toKey) && !finished(event.fromKey)) event.toKey === TERMINAL[0] ? (line.completed += 1) : (line.cancelled += 1);
      if (finished(event.fromKey) && !finished(event.toKey)) line.reopened += 1;
    }
    for (const move of moves(order.itemId)) {
      const open = openBefore(move.at);
      if (!open) continue;
      if (move.direction === 1) line.movedIn += 1;
      else line.movedOut += 1;
    }
    const openAtStart = openBefore(start) && hereBefore(order.itemId, start);
    const openAtEnd = openBefore(end) && hereBefore(order.itemId, end);
    const overdueAtEnd = openAtEnd && order.dueDate !== null && order.dueDate < to;
    if (openAtStart) workOrders.opening += 1;
    if (line.created) workOrders.created += 1;
    workOrders.reopened += line.reopened;
    workOrders.completed += line.completed;
    workOrders.cancelled += line.cancelled;
    workOrders.transferredIn += line.movedIn;
    workOrders.transferredOut += line.movedOut;
    if (openAtEnd) workOrders.closing += 1;
    if (overdueAtEnd) workOrders.overdueAtEnd += 1;
    if (openAtStart || openAtEnd || line.created || line.reopened || line.completed || line.cancelled || line.movedIn || line.movedOut) {
      const inPeriod = events.filter((event) => event.at >= start);
      const lastFinish = [...inPeriod].reverse().find((event) => finished(event.toKey));
      const last = events.at(-1);
      workOrders.rows.push({
        ref: order.ref, title: order.title, tag: order.tag, itemName: order.itemName, priority: order.priority, owner: order.owner,
        createdOn: dateOf(order.created), createdInPeriod: line.created, movedIn: line.movedIn, movedOut: line.movedOut,
        statusAtEnd: last?.toLabel ?? "Pending", openAtEnd, dueDate: order.dueDate, overdueAtEnd,
        finishedOn: finished(last?.toKey) && lastFinish ? dateOf(lastFinish.at) : null,
      });
    }
  }
  workOrders.balanced =
    workOrders.opening + workOrders.created + workOrders.reopened + workOrders.transferredIn - workOrders.completed - workOrders.cancelled - workOrders.transferredOut === workOrders.closing;
  return { issues, workOrders };
}
