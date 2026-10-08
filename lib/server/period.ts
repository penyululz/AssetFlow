/**
 * Report for a month or any other period.
 *
 * Two different things are kept apart on purpose:
 *  - the state at the cutoff (the last day of the period): what was open, how old, what was overdue;
 *  - the activity during the period: what was raised, reopened, resolved, created and finished.
 * Weekly figures come only from stored, submitted weekly reports. A week that was never submitted is
 * shown as a gap, never filled in with a guess.
 */
import { sql } from "drizzle-orm";
import { isDate, nextFriday, fridayOnOrAfter, weekLabel } from "@/lib/domain/weeks";
import { TERMINAL } from "@/lib/domain/work-status";
import type { LabRef } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { notFound, validation } from "./errors";
import { requireLabRead } from "./inventory";
import type { WeekReport } from "./reports";

const ZONE = "Asia/Kuala_Lumpur";
const DAY = 86_400_000;
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const round = (value: number) => Math.round(value * 10) / 10;

export type PeriodWeek = {
  weekEnding: string;
  ref: string;
  inspectionId: string | null;
  /** not_started: nobody opened the week. draft: opened but never submitted. The rest have a stored report. */
  status: "not_started" | "draft" | "submitted" | "returned" | "approved";
  revision: number | null;
  registeredUnits: number | null;
  checkedUnits: number | null;
  workingUnits: number | null;
  percent: number | null;
  coveragePercent: number | null;
};

export type PeriodReport = {
  lab: LabRef;
  from: string;
  to: string;
  timeZone: string;
  generatedAt: string;
  weeks: PeriodWeek[];
  coverage: { expectedWeeks: number; storedWeeks: number; approvedWeeks: number; waitingWeeks: number; returnedWeeks: number; missingWeeks: string[] };
  /** Mean of the weekly availability figures of the stored weeks. Null when no stored week has a figure. */
  availability: { meanPercent: number | null; weeksCounted: number; lowest: { weekEnding: string; percent: number } | null };
  equipment: {
    /** Different equipment and tool records that appear in the stored weekly reports of the period. */
    distinctRecords: number;
    /** Of those, records checked at least once in the period. */
    inspectedRecords: number;
    /** Units checked, added up over every week. One unit checked in four weeks counts four times here. */
    unitInspections: number;
    /** Registered units in the last stored week of the period, and which week that was. */
    registeredUnits: number | null;
    registeredAsOf: string | null;
    rows: { itemId: string; tag: string; name: string; units: number; weeksChecked: number; latestWeek: string | null; working: number; notWorking: number; missing: number; note: string | null }[];
  };
  issues: {
    opening: number; raised: number; reopened: number; resolved: number; closing: number; balanced: boolean;
    rows: { ref: string; tag: string; itemName: string; summary: string; firstIdentified: string; raisedInPeriod: boolean; reopened: number; resolved: number; openAtEnd: boolean; ageDays: number | null }[];
  };
  workOrders: {
    opening: number; created: number; reopened: number; completed: number; cancelled: number; closing: number; overdueAtEnd: number; balanced: boolean;
    rows: { ref: string; title: string; tag: string; itemName: string; priority: string; owner: string | null; createdOn: string; createdInPeriod: boolean; statusAtEnd: string; openAtEnd: boolean; dueDate: string | null; overdueAtEnd: boolean; finishedOn: string | null }[];
  };
};

export function parsePeriod(labId: unknown, from: unknown, to: unknown): { labId: string; from: string; to: string } {
  const issues = [];
  if (typeof labId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(labId)) issues.push({ path: "lab", message: "Choose a lab." });
  if (!isDate(from)) issues.push({ path: "from", message: "Enter the first day of the period." });
  if (!isDate(to)) issues.push({ path: "to", message: "Enter the last day of the period." });
  if (isDate(from) && isDate(to)) {
    if (to < from) issues.push({ path: "to", message: "The last day cannot be before the first day." });
    else if (days(from, to) > 366) issues.push({ path: "to", message: "Choose a period of one year or less." });
  }
  if (issues.length) throw validation(issues);
  return { labId: labId as string, from: from as string, to: to as string };
}

export async function buildPeriodReport(tx: Tx, actor: Actor, labId: string, from: string, to: string): Promise<PeriodReport> {
  parsePeriod(labId, from, to);
  const lab = rows<LabRef>(await tx.execute(sql`select id, code, name from labs where id = ${labId}`))[0];
  if (!lab) throw notFound("That lab no longer exists.");
  await requireLabRead(tx, actor, labId);
  const localDate = (column: string) => sql.raw(`to_char((${column} at time zone '${ZONE}')::date, 'YYYY-MM-DD')`);

  // ---- weeks: one line per Friday in the period, figures only from stored reports ----
  const stored = rows<{ id: string; weekEnding: string; status: PeriodWeek["status"]; revision: number | null; snapshot: WeekReport | null }>(
    await tx.execute(sql`
      select ins.id, to_char(ins.week_ending, 'YYYY-MM-DD') as "weekEnding", ins.status, r.revision, r.snapshot
      from inspections ins
      left join lateral (select revision, snapshot from report_revisions where inspection_id = ins.id order by revision desc limit 1) r on true
      where ins.lab_id = ${labId} and ins.week_ending between ${from}::date and ${to}::date order by ins.week_ending`),
  );
  const weeks: PeriodWeek[] = [];
  for (let friday = fridayOnOrAfter(from); friday <= to; friday = nextFriday(friday)) {
    const found = stored.find((entry) => entry.weekEnding === friday);
    const a = found?.snapshot?.availability;
    weeks.push({
      weekEnding: friday,
      ref: weekLabel(lab.code, friday),
      inspectionId: found?.id ?? null,
      status: found ? (found.snapshot ? found.status : "draft") : "not_started",
      revision: found?.snapshot ? found.revision : null,
      registeredUnits: a?.eligibleUnits ?? null,
      checkedUnits: a?.checkedUnits ?? null,
      workingUnits: a?.workingUnits ?? null,
      percent: a?.percent ?? null,
      coveragePercent: a?.coveragePercent ?? null,
    });
  }
  const withReport = weeks.filter((week) => week.revision !== null);
  const figures = withReport.filter((week) => week.percent !== null);
  const lowest = figures.reduce<PeriodWeek | null>((low, week) => (low === null || week.percent! < low.percent! ? week : low), null);

  // ---- equipment: distinct records, kept apart from repeated weekly checks ----
  const records = new Map<string, PeriodReport["equipment"]["rows"][number]>();
  let unitInspections = 0;
  for (const entry of stored) {
    if (!entry.snapshot) continue;
    unitInspections += entry.snapshot.availability.checkedUnits;
    for (const row of entry.snapshot.rows) {
      const record = records.get(row.item.id) ?? { itemId: row.item.id, tag: row.item.tag, name: row.item.name, units: row.item.quantity, weeksChecked: 0, latestWeek: null, working: 0, notWorking: 0, missing: 0, note: null };
      record.tag = row.item.tag;
      record.name = row.item.name;
      record.units = row.item.quantity;
      if (row.current) {
        // weeks arrive oldest first, so the last one seen is the latest finding
        const groups = row.current.groups;
        const count = (test: (group: (typeof groups)[number]) => boolean) => groups.filter(test).reduce((sum, group) => sum + group.quantity, 0);
        record.weeksChecked += 1;
        record.latestWeek = entry.weekEnding;
        record.working = count((group) => group.presence === "present" && group.condition === "working");
        record.missing = count((group) => group.presence === "missing");
        record.notWorking = count((group) => group.presence !== "missing" && group.condition !== "working");
        record.note = groups.map((group) => group.note).filter(Boolean).join("; ") || null;
      }
      records.set(row.item.id, record);
    }
  }
  const last = [...stored].reverse().find((entry) => entry.snapshot);
  const equipmentRows = [...records.values()].sort((a, b) => a.tag.localeCompare(b.tag, "en", { numeric: true }));

  // ---- issues: backlog at the start + raised + reopened - resolved = backlog at the end ----
  const issueList = rows<{ id: string; ref: string; tag: string; itemName: string; summary: string; firstIdentified: string }>(
    await tx.execute(sql`
      select s.id, 'ISS-' || lpad(s.number::text, 5, '0') as ref, i.tag, n.name as "itemName", s.summary, to_char(s.first_identified, 'YYYY-MM-DD') as "firstIdentified"
      from issues s join items i on i.id = s.item_id join item_names n on n.id = i.name_id
      where i.lab_id = ${labId} and s.first_identified <= ${to}::date order by s.first_identified, s.number`),
  );
  const issueEvents = rows<{ issueId: string; kind: "resolved" | "reopened"; on: string }>(
    await tx.execute(sql`
      select e.issue_id as "issueId", e.kind, ${localDate("e.at")} as "on"
      from issue_events e join issues s on s.id = e.issue_id join items i on i.id = s.item_id
      where i.lab_id = ${labId} and e.kind in ('resolved', 'reopened') and (e.at at time zone ${ZONE})::date <= ${to}::date order by e.id`),
  );
  const issues = { opening: 0, raised: 0, reopened: 0, resolved: 0, closing: 0, balanced: true, rows: [] as PeriodReport["issues"]["rows"] };
  for (const issue of issueList) {
    const events = issueEvents.filter((event) => event.issueId === issue.id);
    const before = events.filter((event) => event.on < from);
    const during = events.filter((event) => event.on >= from);
    const raisedInPeriod = issue.firstIdentified >= from;
    const openAtStart = !raisedInPeriod && before.at(-1)?.kind !== "resolved";
    const openAtEnd = events.at(-1)?.kind !== "resolved";
    const reopened = during.filter((event) => event.kind === "reopened").length;
    const resolved = during.filter((event) => event.kind === "resolved").length;
    if (openAtStart) issues.opening += 1;
    if (raisedInPeriod) issues.raised += 1;
    issues.reopened += reopened;
    issues.resolved += resolved;
    if (openAtEnd) issues.closing += 1;
    if (openAtEnd || raisedInPeriod || during.length > 0) {
      issues.rows.push({ ref: issue.ref, tag: issue.tag, itemName: issue.itemName, summary: issue.summary, firstIdentified: issue.firstIdentified, raisedInPeriod, reopened, resolved, openAtEnd, ageDays: openAtEnd ? days(issue.firstIdentified, to) : null });
    }
  }
  issues.balanced = issues.opening + issues.raised + issues.reopened - issues.resolved === issues.closing;

  // ---- work orders: the same reconciliation, with completed and cancelled kept apart ----
  const orderList = rows<{ id: string; ref: string; title: string; tag: string; itemName: string; priority: string; owner: string | null; createdOn: string; dueDate: string | null }>(
    await tx.execute(sql`
      select w.id, 'WO-' || lpad(w.number::text, 5, '0') as ref, w.title, i.tag, n.name as "itemName", p.label as priority, u.name as owner,
        ${localDate("w.created_at")} as "createdOn", to_char(w.due_date, 'YYYY-MM-DD') as "dueDate"
      from work_orders w join items i on i.id = w.item_id join item_names n on n.id = i.name_id
      join ref_options p on p.id = w.priority_id left join users u on u.id = w.owner_id
      where i.lab_id = ${labId} and (w.created_at at time zone ${ZONE})::date <= ${to}::date order by w.number`),
  );
  const orderEvents = rows<{ orderId: string; fromKey: string | null; toKey: string | null; toLabel: string; on: string }>(
    await tx.execute(sql`
      select e.work_order_id as "orderId", f.seed_key as "fromKey", t.seed_key as "toKey", t.label as "toLabel", ${localDate("e.at")} as "on"
      from work_order_events e join work_orders w on w.id = e.work_order_id join items i on i.id = w.item_id
      join ref_options t on t.id = e.to_status_id left join ref_options f on f.id = e.from_status_id
      where i.lab_id = ${labId} and (e.at at time zone ${ZONE})::date <= ${to}::date order by e.id`),
  );
  const finished = (key: string | null | undefined) => key != null && TERMINAL.includes(key);
  const workOrders = { opening: 0, created: 0, reopened: 0, completed: 0, cancelled: 0, closing: 0, overdueAtEnd: 0, balanced: true, rows: [] as PeriodReport["workOrders"]["rows"] };
  for (const order of orderList) {
    const events = orderEvents.filter((event) => event.orderId === order.id);
    const before = events.filter((event) => event.on < from);
    const during = events.filter((event) => event.on >= from);
    const createdInPeriod = order.createdOn >= from;
    const openAtStart = !createdInPeriod && !finished(before.at(-1)?.toKey);
    const openAtEnd = !finished(events.at(-1)?.toKey);
    const overdueAtEnd = openAtEnd && order.dueDate !== null && order.dueDate < to;
    if (openAtStart) workOrders.opening += 1;
    if (createdInPeriod) workOrders.created += 1;
    for (const event of during) {
      if (finished(event.toKey) && !finished(event.fromKey)) event.toKey === TERMINAL[0] ? (workOrders.completed += 1) : (workOrders.cancelled += 1);
      if (finished(event.fromKey) && !finished(event.toKey)) workOrders.reopened += 1;
    }
    if (openAtEnd) workOrders.closing += 1;
    if (overdueAtEnd) workOrders.overdueAtEnd += 1;
    if (openAtEnd || createdInPeriod || during.length > 0) {
      const lastFinish = [...during].reverse().find((event) => finished(event.toKey));
      workOrders.rows.push({
        ref: order.ref, title: order.title, tag: order.tag, itemName: order.itemName, priority: order.priority, owner: order.owner, createdOn: order.createdOn, createdInPeriod,
        statusAtEnd: events.at(-1)?.toLabel ?? "Pending", openAtEnd, dueDate: order.dueDate, overdueAtEnd, finishedOn: !openAtEnd && lastFinish ? lastFinish.on : null,
      });
    }
  }
  workOrders.balanced = workOrders.opening + workOrders.created + workOrders.reopened - workOrders.completed - workOrders.cancelled === workOrders.closing;

  return {
    lab,
    from,
    to,
    timeZone: ZONE,
    generatedAt: new Date().toISOString(),
    weeks,
    coverage: {
      expectedWeeks: weeks.length,
      storedWeeks: withReport.length,
      approvedWeeks: weeks.filter((week) => week.status === "approved").length,
      waitingWeeks: weeks.filter((week) => week.status === "submitted").length,
      returnedWeeks: weeks.filter((week) => week.status === "returned").length,
      missingWeeks: weeks.filter((week) => week.revision === null).map((week) => week.weekEnding),
    },
    availability: {
      meanPercent: figures.length ? round(figures.reduce((sum, week) => sum + week.percent!, 0) / figures.length) : null,
      weeksCounted: figures.length,
      lowest: lowest ? { weekEnding: lowest.weekEnding, percent: lowest.percent! } : null,
    },
    equipment: {
      distinctRecords: equipmentRows.length,
      inspectedRecords: equipmentRows.filter((record) => record.weeksChecked > 0).length,
      unitInspections,
      registeredUnits: last?.snapshot?.availability.eligibleUnits ?? null,
      registeredAsOf: last?.weekEnding ?? null,
      rows: equipmentRows,
    },
    issues,
    workOrders,
  };
}