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
import type { LabRef } from "./access";
import type { Actor } from "./auth";
import { reconcile, type Backlog } from "./backlog";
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
  /** Reconciled against the lab each item was in at each moment: see lib/server/backlog.ts. */
  issues: Backlog["issues"];
  workOrders: Backlog["workOrders"];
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

  // ---- issues and work orders: reconciled against where each item was at each moment ----
  const { issues, workOrders } = await reconcile(tx, labId, from, to);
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