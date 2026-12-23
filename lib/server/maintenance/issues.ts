import { timeZone } from "@/lib/domain/zone";
import { sql, type SQL } from "drizzle-orm";
import { TERMINAL } from "@/lib/domain/work-status";
import { isDate, todayIn } from "@/lib/domain/weeks";
import { activeLabs, labIn, type LabScope } from "../sites/labs";
import type { Actor } from "../auth";
import { rows, type Db, type Tx } from "../db";
import { iso, uuids } from "../query-helpers";

export type Issue = {
  id: string;
  ref: string;
  itemId: string;
  tag: string;
  itemName: string;
  labId: string;
  summary: string;
  issueTypes: string[];
  affectedQuantity: number;
  resolvedQuantity: number;
  outstandingQuantity: number;
  status: "open" | "resolved";
  /** The day the problem was first identified. It never changes, so the issue's age is real. */
  firstIdentified: string;
  /** Days from first identified to the date asked about (today unless a report date is given). */
  ageDays: number;
  version: number;
  events: { kind: string; quantity: number | null; note: string | null; actor: string; at: string }[];
  /** Position of this row in the list order. Pass the last one back as `after` to get the next page. */
  cursor: string;
};

export type ServiceEntry = {
  kind: "start" | "pass" | "fail" | "return" | "cost"; note: string; actor: string; at: string;
  labourMinor: number; partsMinor: number; currency: string | null;
};

export type RepairTotal = { currency: string; labourMinor: number; partsMinor: number; totalMinor: number };

function serviceSummary(entries: ServiceEntry[], now: number) {
  const totals = new Map<string, RepairTotal>();
  let downtimeMs = 0;
  let since: number | null = null;
  for (const entry of entries) {
    if (entry.kind === "start") since = Date.parse(entry.at);
    if (entry.kind === "return" && since !== null) {
      downtimeMs += Math.max(0, Date.parse(entry.at) - since);
      since = null;
    }
    if (entry.currency) {
      const total = totals.get(entry.currency) ?? { currency: entry.currency, labourMinor: 0, partsMinor: 0, totalMinor: 0 };
      total.labourMinor += entry.labourMinor;
      total.partsMinor += entry.partsMinor;
      total.totalMinor = total.labourMinor + total.partsMinor;
      totals.set(entry.currency, total);
    }
  }
  if (since !== null) downtimeMs += Math.max(0, now - since);
  return { serviceEvents: entries, downtimeMs, repairTotals: [...totals.values()] };
}

async function serviceHistory(db: Tx, scope: SQL) {
  return rows<ServiceEntry & { orderId: string }>(await db.execute(sql`
    select e.work_order_id as "orderId", e.kind, e.note, e.currency, e.labour_minor::float8 as "labourMinor",
      e.parts_minor::float8 as "partsMinor", u.name as actor, ${iso("e.at")} as at
    from service_events e join users u on u.id = e.actor_id join work_orders w on w.id = e.work_order_id where ${scope} order by e.id`));
}

/** Downtime cannot overlap across orders for the same item. A single chronological
 * history therefore also gives the item's lifetime downtime and costs. */
export async function itemServiceSummary(db: Tx, itemId: string, labId?: string) {
  const scope = sql`w.item_id = ${itemId} ${labId ? sql`and exists (select 1 from items i where i.id = w.item_id and i.lab_id = ${labId})` : sql``}`;
  const entries = await serviceHistory(db, scope);
  return serviceSummary(entries, Date.now());
}

export type WorkOrder = {
  scheduleId: string | null;
  downtimeSince: string | null;
  testPassed: boolean | null;
  downtimeMs: number;
  repairTotals: RepairTotal[];
  serviceEvents: ServiceEntry[];
  id: string;
  ref: string;
  itemId: string;
  tag: string;
  itemName: string;
  labId: string;
  issueId: string | null;
  issueRef: string | null;
  title: string;
  description: string | null;
  actions: string[];
  priority: string;
  priorityId: string;
  status: string;
  /** Permanent key of the status, for the transition rules. */
  statusKey: string | null;
  owner: string | null;
  ownerId: string | null;
  dueDate: string | null;
  holdReason: string | null;
  requiresTest: boolean;
  testResult: string | null;
  outcome: string | null;
  completionNote: string | null;
  completedBy: string | null;
  completedAt: string | null;
  version: number;
  events: { from: string | null; to: string; note: string | null; actor: string; at: string }[];
  /** Position of this row in the list order. Pass the last one back as `after` to get the next page. */
  cursor: string;
};

/** Cuts a list fetched with one extra row into a page and the cursor for the next one. */
export function page<T extends { cursor: string }>(list: T[], limit: number): { rows: T[]; nextCursor: string | null } {
  return list.length > limit ? { rows: list.slice(0, limit), nextCursor: list[limit - 1]!.cursor } : { rows: list, nextCursor: null };
}

/** Issues and work orders follow their item: whoever may see the item's lab may see them. */
async function labScope(db: Tx, actor: Actor, labId?: string): Promise<SQL | null> {
  if (!labId) return sql`true`;
  // A site's own list: only a site still in use has one.
  const labs = (await activeLabs(db)).map((lab) => lab.id);
  return labs.includes(labId) ? sql`i.lab_id in ${uuids([labId])}` : null;
}

/** Without `limit` every matching issue is returned. Screens pass a limit and page with `after`. */
export type IssueQuery = { labs?: LabScope; labId?: string; itemId?: string; status?: "open" | "resolved"; asOf?: string; ids?: string[]; after?: string; limit?: number };

export async function listIssues(db: Tx, actor: Actor, query: IssueQuery): Promise<Issue[]> {
  const scope = await labScope(db, actor, query.labId);
  if (!scope) return [];
  const asOf = isDate(query.asOf) ? query.asOf : todayIn();
  const filters: SQL[] = [scope];
  if (query.labs) filters.push(labIn(sql`i.lab_id`, query.labs));
  if (query.itemId) filters.push(sql`s.item_id = ${query.itemId}`);
  if (query.status) filters.push(sql`s.status = ${query.status}`);
  if (query.ids) filters.push(query.ids.length ? sql`s.id in ${uuids(query.ids)}` : sql`false`);
  if (isDate(query.asOf)) {
    // As of a report date: identified on or before it, and not yet resolved on it.
    filters.push(sql`s.first_identified <= ${asOf}::date and (s.resolved_at is null or (s.resolved_at at time zone ${timeZone()})::date > ${asOf}::date)`);
  }
  const after = /^(\d{4}-\d{2}-\d{2})\|(\d{1,9})$/.exec(query.after ?? "");
  if (after) filters.push(sql`(s.first_identified, s.number) > (${after[1]}::date, ${Number(after[2])})`);
  const limit = query.limit ? sql`limit ${Math.min(Math.max(query.limit, 1), 501)}` : sql``;
  const found = rows<Omit<Issue, "events" | "issueTypes" | "outstandingQuantity">>(
    await db.execute(sql`
      select s.id, 'ISS-' || lpad(s.number::text, greatest(5, length(s.number::text)), '0') as ref, s.item_id as "itemId", i.tag, n.name as "itemName", i.lab_id as "labId",
        to_char(s.first_identified, 'YYYY-MM-DD') || '|' || s.number as cursor,
        s.summary, s.affected_quantity as "affectedQuantity", s.resolved_quantity as "resolvedQuantity", s.status,
        to_char(s.first_identified, 'YYYY-MM-DD') as "firstIdentified", (${asOf}::date - s.first_identified) as "ageDays", s.version
      from issues s join items i on i.id = s.item_id join item_names n on n.id = i.name_id
      where ${sql.join(filters, sql` and `)} order by s.first_identified, s.number ${limit}`),
  );
  if (found.length === 0) return [];
  const ids = uuids(found.map((issue) => issue.id));
  const types = rows<{ issueId: string; label: string }>(
    await db.execute(sql`select l.issue_id as "issueId", o.label from issue_type_links l join ref_options o on o.id = l.option_id where l.issue_id in ${ids} order by o.sort_order`),
  );
  const events = rows<Issue["events"][number] & { issueId: string }>(
    await db.execute(sql`
      select e.issue_id as "issueId", e.kind, e.quantity, e.note, u.name as actor, ${iso("e.at")} as at
      from issue_events e join users u on u.id = e.actor_id where e.issue_id in ${ids} order by e.id`),
  );
  return found.map((issue) => ({
    ...issue,
    outstandingQuantity: issue.affectedQuantity - issue.resolvedQuantity,
    issueTypes: types.filter((entry) => entry.issueId === issue.id).map((entry) => entry.label),
    events: events.filter((entry) => entry.issueId === issue.id).map(({ issueId: _issueId, ...event }) => event),
  }));
}

/** An issue as staff of a shared workspace see it: the problem, how much of it is left, and what was done about it. */
export function hostedIssue({ id, ref, itemId, tag, itemName, labId, summary, issueTypes, affectedQuantity, resolvedQuantity, outstandingQuantity, status, firstIdentified, ageDays, version, events, cursor }: Issue) {
  return { id, ref, itemId, tag, itemName, labId, summary, issueTypes, affectedQuantity, resolvedQuantity, outstandingQuantity, status, firstIdentified, ageDays, version, events, cursor };
}

export function hostedOrder(order: WorkOrder) {
  const { id, ref, itemId, tag, itemName, labId, title, priority, status, statusKey, owner, dueDate,
    downtimeSince, testPassed, requiresTest, version, completedAt } = order;
  const service = (order.serviceEvents ?? (order as WorkOrder & { service?: ServiceEntry[] }).service ?? []).filter(s => ["start", "pass", "fail", "return"].includes(s.kind)).map(({ kind, actor, at }) => ({ kind, actor, at }));
  return { id, ref, itemId, tag, itemName, labId, title, priority, status, statusKey, owner, dueDate,
    downtimeSince, testPassed, requiresTest, version, completedAt, service };
}

export type WorkOrderQuery = {
  pendingReturn?: boolean;
  /** Only work orders at these sites. */
  labs?: LabScope;
  labId?: string;
  itemId?: string;
  issueId?: string;
  ownerId?: string;
  /** Any of these priorities AND any of these statuses, on the SAME work order. */
  priorityIds?: string[];
  statusIds?: string[];
  open?: boolean;
  ids?: string[];
  /** Without `limit` every matching work order is returned. Screens pass a limit and page with `after`. */
  after?: string;
  limit?: number;
};
const NO_DUE = "9999-12-31";

export async function listWorkOrders(db: Tx, actor: Actor, query: WorkOrderQuery): Promise<WorkOrder[]> {
  const scope = await labScope(db, actor, query.labId);
  if (!scope) return [];
  const filters: SQL[] = [scope];
  if (query.labs) filters.push(labIn(sql`i.lab_id`, query.labs));
  if (query.itemId) filters.push(sql`w.item_id = ${query.itemId}`);
  if (query.issueId) filters.push(sql`w.issue_id = ${query.issueId}`);
  if (query.ownerId) filters.push(sql`w.owner_id = ${query.ownerId}`);
  if (query.priorityIds?.length) filters.push(sql`w.priority_id in ${uuids(query.priorityIds)}`);
  if (query.statusIds?.length) filters.push(sql`w.status_id in ${uuids(query.statusIds)}`);
  if (query.pendingReturn) filters.push(sql`st.seed_key='work_status.completed' and w.downtime_since is not null`);
  else if (query.open) filters.push(sql`(st.seed_key is null or st.seed_key not in (${sql.join(TERMINAL.map((key) => sql`${key}`), sql`, `)}))`);
  if (query.ids) filters.push(query.ids.length ? sql`w.id in ${uuids(query.ids)}` : sql`false`);
  const after = /^(-?\d{1,9})\|(\d{4}-\d{2}-\d{2})\|(\d{1,9})$/.exec(query.after ?? "");
  if (after) filters.push(sql`(pr.sort_order, coalesce(w.due_date, ${NO_DUE}::date), w.number) > (${Number(after[1])}, ${after[2]}::date, ${Number(after[3])})`);
  const limit = query.limit ? sql`limit ${Math.min(Math.max(query.limit, 1), 501)}` : sql``;
  const found = rows<Omit<WorkOrder, "events" | "actions" | "serviceEvents" | "downtimeMs" | "repairTotals">>(
    await db.execute(sql`
      select w.id, 'WO-' || lpad(w.number::text, greatest(5, length(w.number::text)), '0') as ref, w.item_id as "itemId", i.tag, n.name as "itemName", i.lab_id as "labId",
        pr.sort_order || '|' || to_char(coalesce(w.due_date, ${NO_DUE}::date), 'YYYY-MM-DD') || '|' || w.number as cursor,
        w.schedule_id as "scheduleId", ${iso("w.downtime_since")} as "downtimeSince", w.test_passed as "testPassed",
        w.issue_id as "issueId", case when s.id is null then null else 'ISS-' || lpad(s.number::text, greatest(5, length(s.number::text)), '0') end as "issueRef",
        w.title, w.description, pr.label as priority, w.priority_id as "priorityId", st.label as status, st.seed_key as "statusKey",
        ow.name as owner, w.owner_id as "ownerId", to_char(w.due_date, 'YYYY-MM-DD') as "dueDate", w.hold_reason as "holdReason",
        w.requires_test as "requiresTest", w.test_result as "testResult", w.outcome, w.completion_note as "completionNote",
        cb.name as "completedBy", ${iso("w.completed_at")} as "completedAt", w.version
      from work_orders w join items i on i.id = w.item_id join item_names n on n.id = i.name_id
        join ref_options pr on pr.id = w.priority_id join ref_options st on st.id = w.status_id
        left join issues s on s.id = w.issue_id left join users ow on ow.id = w.owner_id left join users cb on cb.id = w.completed_by
      where ${sql.join(filters, sql` and `)} order by pr.sort_order, coalesce(w.due_date, ${NO_DUE}::date), w.number ${limit}`),
  );
  if (found.length === 0) return [];
  const ids = uuids(found.map((order) => order.id));
  const actions = rows<{ orderId: string; label: string }>(
    await db.execute(sql`select a.work_order_id as "orderId", o.label from work_order_actions a join ref_options o on o.id = a.option_id where a.work_order_id in ${ids} order by o.sort_order`),
  );
  const events = rows<WorkOrder["events"][number] & { orderId: string }>(
    await db.execute(sql`
      select e.work_order_id as "orderId", f.label as "from", t.label as "to", e.note, u.name as actor, ${iso("e.at")} as at
      from work_order_events e join ref_options t on t.id = e.to_status_id left join ref_options f on f.id = e.from_status_id join users u on u.id = e.actor_id
      where e.work_order_id in ${ids} order by e.id`),
  );
  const service = await serviceHistory(db, sql`e.work_order_id in ${ids}`);
  const byOrder = new Map<string, ServiceEntry[]>();
  for (const { orderId, ...entry } of service) {
    const entries = byOrder.get(orderId) ?? [];
    entries.push(entry);
    byOrder.set(orderId, entries);
  }
  const now = Date.now();
  return found.map((order) => ({
    ...order,
    ...serviceSummary(byOrder.get(order.id) ?? [], now),
    actions: actions.filter((entry) => entry.orderId === order.id).map((entry) => entry.label),
    events: events.filter((entry) => entry.orderId === order.id).map(({ orderId: _orderId, ...event }) => event),
  }));
}

export type IssueSummary = {
  /** Number of open issues. Two issues on one item count as two. */
  openIssues: number;
  /** Number of different items that have at least one open issue. */
  distinctItems: number;
  openWorkOrders: number;
  highestOpenPriority: string | null;
  overdueWorkOrders: number;
};

/** Counts for a lab or an item. Issue counts and item counts are different measures and are reported separately. */
export async function issueSummary(db: Db, actor: Actor, query: { labId?: string; itemId?: string; asOf?: string }): Promise<IssueSummary> {
  const asOf = isDate(query.asOf) ? query.asOf : todayIn();
  const scope = await labScope(db, actor, query.labId);
  if (!scope) return { openIssues: 0, distinctItems: 0, openWorkOrders: 0, highestOpenPriority: null, overdueWorkOrders: 0 };
  // Counted by the database over everything in scope, never from a page of a list.
  const issues = rows<{ openIssues: number; distinctItems: number }>(
    await db.execute(sql`
      select count(*)::int as "openIssues", count(distinct s.item_id)::int as "distinctItems"
      from issues s join items i on i.id = s.item_id
      where ${scope} and s.status = 'open' ${query.itemId ? sql`and s.item_id = ${query.itemId}` : sql``}`),
  )[0]!;
  const orders = rows<{ openWorkOrders: number; overdueWorkOrders: number; highestOpenPriority: string | null }>(
    await db.execute(sql`
      select count(*)::int as "openWorkOrders", (count(*) filter (where w.due_date < ${asOf}::date))::int as "overdueWorkOrders",
        (array_agg(pr.label order by pr.sort_order))[1] as "highestOpenPriority"
      from work_orders w join items i on i.id = w.item_id join ref_options pr on pr.id = w.priority_id join ref_options st on st.id = w.status_id
      where ${scope} and (st.seed_key is null or st.seed_key not in (${sql.join(TERMINAL.map((key) => sql`${key}`), sql`, `)}))
        ${query.itemId ? sql`and w.item_id = ${query.itemId}` : sql``}`),
  )[0]!;
  return { ...issues, ...orders };
}