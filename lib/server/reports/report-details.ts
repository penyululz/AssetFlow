/**
 * The fuller record a weekly report keeps for its Excel file, gathered once, when the week is submitted:
 *  - every listed item's details (product type, serial number, specifications, custom fields and so on)
 *    as they were recorded at that moment;
 *  - every issue and every work order that was open at some point during the week, with its whole history
 *    up to the end of the week-ending date.
 *
 * It is stored with the report and never rebuilt, so a later edit to a record does not change a report that
 * has already been submitted. Reports submitted before this was kept have none; their Excel file says so
 * instead of filling the gap from today's records (the owner's choice, 23 Oct 2026).
 *
 * Owners, priorities and due dates have no dated history, so they are the values recorded at submission.
 * Completion details (outcome, test result, completion note) are kept only for work finished by the end of the week.
 */
import { WHOLE_SITE_LABEL } from "@/lib/domain/whole-site";
import { sql } from "drizzle-orm";
import { TERMINAL } from "@/lib/domain/work-status";
import { fieldsFor, type CustomField, type FieldKind } from "../assets/custom-fields";
import { rows, type Tx } from "../db";
import { addDays, endOfDay, issuesOpenAsOf, outstandingAfter, workOrdersOpenAsOf } from "./asof";
import { timeZone } from "@/lib/domain/zone";
import type { WeekReport } from "./reports";
import { iso } from "../query-helpers";

export type ItemRecord = {
  itemId: string;
  tag: string;
  productType: string | null;
  /** Brand, asset number and person in charge; absent from reports submitted before they were kept. */
  brand?: string | null;
  assetNumber?: string | null;
  person?: string | null;
  model: string | null;
  serial: string | null;
  location: string | null;
  /** The place it is kept, from the outermost place inwards. */
  place: string | null;
  inLabSince: string | null;
  purchaseDate: string | null;
  cpu: string | null;
  ram: string | null;
  storage: string | null;
  os: string | null;
  gpu: string | null;
  screen: string | null;
  network: string | null;
  otherSpecs: string | null;
  ipAddress: string | null;
  anydeskId: string | null;
  teachingUse: string | null;
  coreRole: string | null;
  lifecycle: string;
  notes: string | null;
  /** Answers to the custom fields that apply to its product type, keyed by the field's label as it was then. */
  custom: { label: string; kind: FieldKind; value: string }[];
};

export type IssueStep = { at: string; kind: string; quantity: number | null; note: string | null; by: string; inWeek: boolean };
export type IssueRecord = {
  ref: string;
  tag: string;
  itemName: string;
  summary: string;
  types: string[];
  firstIdentified: string;
  reportedBy: string;
  recordedAt: string;
  affected: number;
  /** Units still affected at the end of the week. 0 means resolved by then. */
  outstanding: number;
  ageDays: number;
  /** Work orders raised for it by the end of the week. */
  workOrders: string[];
  history: IssueStep[];
};

export type WorkOrderStep = { at: string; from: string | null; to: string; note: string | null; by: string; inWeek: boolean };
export type WorkOrderRecord = {
  ref: string;
  title: string;
  description: string | null;
  tag: string;
  itemName: string;
  issue: string | null;
  actions: string[];
  priority: string;
  /** The status it had at the end of the week. */
  status: string;
  openAtEnd: boolean;
  holdReason: string | null;
  owner: string | null;
  dueDate: string | null;
  overdue: boolean;
  createdAt: string;
  createdBy: string;
  requiresTest: boolean;
  testResult: string | null;
  outcome: string | null;
  completionNote: string | null;
  completedBy: string | null;
  completedAt: string | null;
  history: WorkOrderStep[];
};

export type ReportDetails = { items: ItemRecord[]; issues: IssueRecord[]; workOrders: WorkOrderRecord[] };

const onOrBefore = (column: string, date: string) => sql`(${sql.raw(column)} at time zone ${timeZone()})::date <= ${date}::date`;
const localDay = (value: string) => new Intl.DateTimeFormat("en-CA", { timeZone: timeZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const uuids = (ids: string[]) => sql`(${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`;
const numbers = (refs: Iterable<string>, prefix: string) => [...new Set([...refs].map((ref) => new RegExp(`^${prefix}-(\\d+)$`).exec(ref)?.[1]).filter((value): value is string => Boolean(value)).map(Number))];
const textOf = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);

async function itemRecords(tx: Tx, report: WeekReport): Promise<ItemRecord[]> {
  const ids = report.rows.map((row) => row.item.id);
  if (ids.length === 0) return [];
  const found = rows<Omit<ItemRecord, "custom" | "cpu" | "ram" | "storage" | "os" | "gpu" | "screen" | "network" | "otherSpecs"> & { specs: Record<string, unknown> | null; custom: Record<string, string> | null; productTypeId: string | null }>(
    await tx.execute(sql`
      select i.id as "itemId", i.tag, pt.label as "productType", i.product_type_id as "productTypeId", i.brand, i.asset_number as "assetNumber", (select pe.name from people pe where pe.id = i.person_id) as person, i.model, i.serial, i.location,
        -- "Anywhere in the site" is written as such; a place never recorded stays empty.
        case when i.place_id is null then (case when i.whole_site then ${WHOLE_SITE_LABEL} end) else (
          with recursive up as (
            select id, name, parent_id, 1 as depth from places where id = i.place_id
            union all select p.id, p.name, p.parent_id, up.depth + 1 from places p join up on p.id = up.parent_id where up.depth < 32)
          select string_agg(up.name, ' › ' order by up.depth desc) from up) end as place,
        to_char(i.in_lab_since, 'YYYY-MM-DD') as "inLabSince", to_char(i.purchase_date, 'YYYY-MM-DD') as "purchaseDate",
        i.specs, i.ip_address as "ipAddress", i.anydesk_id as "anydeskId", i.teaching_use as "teachingUse", i.core_role as "coreRole",
        i.lifecycle, i.notes, i.custom
      from items i left join ref_options pt on pt.id = i.product_type_id where i.id in ${uuids(ids)}`),
  );
  // The custom fields that apply to each product type, read once per type.
  const fields = new Map<string, CustomField[]>();
  for (const typeId of new Set(found.map((item) => item.productTypeId).filter((id): id is string => Boolean(id)))) fields.set(typeId, await fieldsFor(tx, typeId));
  const byId = new Map(found.map((item) => [item.itemId, item]));
  return ids.flatMap((id) => {
    const item = byId.get(id);
    if (!item) return [];
    const { specs, custom, productTypeId, ...rest } = item;
    const answers = (productTypeId ? (fields.get(productTypeId) ?? []) : []).filter((field) => custom?.[field.id] !== undefined).map((field) => ({ label: field.label, kind: field.kind, value: custom![field.id]! }));
    return [{
      ...rest, cpu: textOf(specs?.cpu), ram: textOf(specs?.ram), storage: textOf(specs?.storage), os: textOf(specs?.os),
      gpu: textOf(specs?.gpu), screen: textOf(specs?.screen), network: textOf(specs?.network), otherSpecs: textOf(specs?.other), custom: answers,
    }];
  });
}

async function issueRecords(tx: Tx, report: WeekReport, open: Set<string>): Promise<IssueRecord[]> {
  const wanted = numbers(open, "ISS");
  if (wanted.length === 0) return [];
  const list = rows<{ id: string; ref: string; tag: string; itemName: string; summary: string; firstIdentified: string; affected: number; reportedBy: string; recordedAt: string }>(
    await tx.execute(sql`
      select s.id, 'ISS-' || lpad(s.number::text, greatest(5, length(s.number::text)), '0') as ref, i.tag, n.name as "itemName", s.summary,
        to_char(s.first_identified, 'YYYY-MM-DD') as "firstIdentified", s.affected_quantity as affected, u.name as "reportedBy", ${iso("s.created_at")} as "recordedAt"
      from issues s join items i on i.id = s.item_id join item_names n on n.id = i.name_id join users u on u.id = s.created_by
      where s.number in (${sql.join(wanted.map((number) => sql`${number}`), sql`, `)}) order by s.first_identified, s.number`),
  );
  if (list.length === 0) return [];
  const ids = uuids(list.map((issue) => issue.id));
  const events = rows<{ issueId: string; kind: string; quantity: number | null; note: string | null; at: string; by: string }>(
    await tx.execute(sql`
      select e.issue_id as "issueId", e.kind, e.quantity, e.note, ${iso("e.at")} as at, u.name as by
      from issue_events e join users u on u.id = e.actor_id where e.issue_id in ${ids} and ${onOrBefore("e.at", report.weekEnding)} order by e.id`),
  );
  const types = rows<{ issueId: string; label: string }>(
    await tx.execute(sql`select l.issue_id as "issueId", o.label from issue_type_links l join ref_options o on o.id = l.option_id where l.issue_id in ${ids} order by o.sort_order`),
  );
  const orders = rows<{ issueId: string; ref: string }>(
    await tx.execute(sql`
      select w.issue_id as "issueId", 'WO-' || lpad(w.number::text, greatest(5, length(w.number::text)), '0') as ref
      from work_orders w where w.issue_id in ${ids} and w.created_at < ${endOfDay(report.weekEnding)} order by w.number`),
  );
  const weekStart = addDays(report.weekEnding, -6);
  return list.map((issue) => {
    const history = events.filter((event) => event.issueId === issue.id);
    return {
      ref: issue.ref, tag: issue.tag, itemName: issue.itemName, summary: issue.summary,
      types: types.filter((entry) => entry.issueId === issue.id).map((entry) => entry.label),
      firstIdentified: issue.firstIdentified, reportedBy: issue.reportedBy, recordedAt: issue.recordedAt, affected: issue.affected,
      outstanding: outstandingAfter(issue.affected, history), ageDays: days(issue.firstIdentified, report.weekEnding),
      workOrders: orders.filter((entry) => entry.issueId === issue.id).map((entry) => entry.ref),
      history: history.map((event) => ({ at: event.at, kind: event.kind, quantity: event.quantity, note: event.note, by: event.by, inWeek: localDay(event.at) >= weekStart })),
    };
  });
}

async function workOrderRecords(tx: Tx, report: WeekReport, wanted: number[]): Promise<WorkOrderRecord[]> {
  if (wanted.length === 0) return [];
  const end = endOfDay(report.weekEnding);
  const list = rows<Omit<WorkOrderRecord, "actions" | "status" | "openAtEnd" | "holdReason" | "overdue" | "history"> & { id: string }>(
    await tx.execute(sql`
      select w.id, 'WO-' || lpad(w.number::text, greatest(5, length(w.number::text)), '0') as ref, w.title, w.description, i.tag, n.name as "itemName",
        case when s.id is null then null else 'ISS-' || lpad(s.number::text, greatest(5, length(s.number::text)), '0') end as issue,
        pr.label as priority, ow.name as owner, to_char(w.due_date, 'YYYY-MM-DD') as "dueDate", ${iso("w.created_at")} as "createdAt", cu.name as "createdBy",
        w.requires_test as "requiresTest",
        case when w.completed_at < ${end} then w.test_result end as "testResult",
        case when w.completed_at < ${end} then w.outcome end as outcome,
        case when w.completed_at < ${end} then w.completion_note end as "completionNote",
        case when w.completed_at < ${end} then cb.name end as "completedBy",
        case when w.completed_at < ${end} then ${iso("w.completed_at")} end as "completedAt"
      from work_orders w join items i on i.id = w.item_id join item_names n on n.id = i.name_id join ref_options pr on pr.id = w.priority_id
        join users cu on cu.id = w.created_by left join users ow on ow.id = w.owner_id left join users cb on cb.id = w.completed_by left join issues s on s.id = w.issue_id
      where w.number in (${sql.join(wanted.map((number) => sql`${number}`), sql`, `)}) and w.created_at < ${end}
      order by pr.sort_order, w.number`),
  );
  if (list.length === 0) return [];
  const ids = uuids(list.map((order) => order.id));
  const actions = rows<{ orderId: string; label: string }>(
    await tx.execute(sql`select a.work_order_id as "orderId", o.label from work_order_actions a join ref_options o on o.id = a.option_id where a.work_order_id in ${ids} order by o.sort_order`),
  );
  const events = rows<{ orderId: string; from: string | null; to: string; toKey: string | null; note: string | null; at: string; by: string }>(
    await tx.execute(sql`
      select e.work_order_id as "orderId", f.label as "from", t.label as "to", t.seed_key as "toKey", e.note, ${iso("e.at")} as at, u.name as by
      from work_order_events e join ref_options t on t.id = e.to_status_id left join ref_options f on f.id = e.from_status_id join users u on u.id = e.actor_id
      where e.work_order_id in ${ids} and ${onOrBefore("e.at", report.weekEnding)} order by e.id`),
  );
  const weekStart = addDays(report.weekEnding, -6);
  return list.map(({ id, ...order }) => {
    const history = events.filter((event) => event.orderId === id);
    const last = history.at(-1);
    const openAtEnd = !(last?.toKey && TERMINAL.includes(last.toKey));
    // The waiting reason as at the end of the week was worked out for the report itself; it is used as it is.
    const asReported = report.workOrders.find((entry) => entry.ref === order.ref);
    return {
      ...order,
      actions: actions.filter((entry) => entry.orderId === id).map((entry) => entry.label),
      status: last?.to ?? "Pending", openAtEnd, holdReason: openAtEnd ? (asReported?.holdReason ?? null) : null,
      overdue: openAtEnd && order.dueDate !== null && order.dueDate < report.weekEnding,
      history: history.map((event) => ({ at: event.at, from: event.from, to: event.to, note: event.note, by: event.by, inWeek: localDay(event.at) >= weekStart })),
    };
  });
}

/** Everything above for a report that is being submitted. `report` is the report exactly as it will be stored. */
export async function buildReportDetails(tx: Tx, labId: string, report: WeekReport): Promise<ReportDetails> {
  // Open at some point in the week: open at the end of the Friday before, anything that happened during the week, and open at its end.
  const before = addDays(report.weekEnding, -7);
  const activity = report.activity ?? [];
  const issueRefs = new Set([
    ...(await issuesOpenAsOf(tx, labId, before)).map((issue) => issue.ref),
    ...activity.filter((line) => line.kind.startsWith("issue_")).map((line) => line.ref),
    ...report.issues.map((issue) => issue.ref),
  ]);
  const orderRefs = [
    ...(await workOrdersOpenAsOf(tx, labId, before)).map((order) => order.ref),
    ...activity.filter((line) => line.kind.startsWith("work_")).map((line) => line.ref),
    ...report.workOrders.map((order) => order.ref),
  ];
  return {
    items: await itemRecords(tx, report),
    issues: await issueRecords(tx, report, issueRefs),
    workOrders: await workOrderRecords(tx, report, numbers(orderRefs, "WO")),
  };
}
