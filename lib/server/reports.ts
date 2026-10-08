import { sql } from "drizzle-orm";
import { weekLabel } from "@/lib/domain/weeks";
import type { LabRef } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { notFound } from "./errors";
import { getWeek, type WeekView } from "./inspections";
import { requireLabRead } from "./inventory";
import { listIssues, listWorkOrders } from "./issues";

export type ChecklistItem = { key: string; text: string; required: boolean };
export type ChecklistAnswer = ChecklistItem & { result: "pass" | "fail" | "na" | null; note: string | null; checkedBy: string | null; checkedAt: string | null };

export type Gap = { step: 1 | 2 | 3; message: string; itemId?: string; key?: string };

/** Everything a week's report says. Preview, submission, review and the stored report all use this one shape. */
export type WeekReport = {
  lab: LabRef;
  weekEnding: string;
  ref: string;
  inspection: { id: string; status: string; version: number; revision: number } | null;
  generatedAt: string;
  rows: WeekView["rows"];
  progress: WeekView["progress"];
  totals: WeekView["totals"];
  /**
   * Availability = units checked this week and found present and working, divided by all registered
   * equipment and tool units in the lab. Supplies are not counted. Unchecked units are not assumed to work.
   */
  availability: { workingUnits: number; eligibleUnits: number; percent: number | null; checkedUnits: number; coveragePercent: number | null; unknownUnits: number };
  /** Issues open on the week-ending date, with their age on that date. */
  issues: { ref: string; tag: string; itemName: string; summary: string; types: string[]; firstIdentified: string; ageDays: number; affected: number; outstanding: number }[];
  /** Work orders that are not finished. `overdue` is judged on the week-ending date. */
  workOrders: { ref: string; title: string; tag: string; itemName: string; priority: string; status: string; owner: string | null; dueDate: string | null; overdue: boolean; holdReason: string | null }[];
  noIncidentsDeclared: boolean;
  checklist: { templateId: string; name: string; version: number; items: ChecklistAnswer[] } | null;
  summary: { status: "GOOD" | "WATCH" | "CRITICAL" | "UNAVAILABLE"; headline: string; attention: string[] };
  /** Things that must be completed before the week can be submitted. */
  blockers: Gap[];
  /** Things worth a look that do not stop submission: an honest report may contain open problems. */
  warnings: Gap[];
};

const round = (value: number) => Math.round(value * 10) / 10;

/** The checklist version a lab uses now: its own if it has one, otherwise the shared one. */
export async function activeTemplate(tx: Tx, labId: string): Promise<{ id: string; name: string; version: number; items: ChecklistItem[] } | null> {
  return (
    rows<{ id: string; name: string; version: number; items: ChecklistItem[] }>(
      await tx.execute(sql`
        select id, name, version, items from checklist_templates
        where active and (lab_id = ${labId} or lab_id is null) order by (lab_id is null), version desc limit 1`),
    )[0] ?? null
  );
}

export async function buildWeekReport(tx: Tx, actor: Actor, labId: string, weekEnding: string): Promise<WeekReport> {
  // getWeek checks the date and that the person may see this lab.
  const week = await getWeek(tx as never, actor, labId, weekEnding);
  const state = week.inspection
    ? rows<{ revision: number; no_incidents_declared: boolean; checklist_template_id: string | null }>(
        await tx.execute(sql`select revision, no_incidents_declared, checklist_template_id from inspections where id = ${week.inspection.id}`),
      )[0]!
    : { revision: 0, no_incidents_declared: false, checklist_template_id: null };

  const openIssues = await listIssues(tx, actor, { labId, asOf: weekEnding });
  const orders = await listWorkOrders(tx, actor, { labId, open: true });

  // Checklist: the version pinned to this week if there is one, otherwise the lab's current version.
  const template = state.checklist_template_id
    ? (rows<{ id: string; name: string; version: number; items: ChecklistItem[] }>(await tx.execute(sql`select id, name, version, items from checklist_templates where id = ${state.checklist_template_id}`))[0] ?? null)
    : await activeTemplate(tx, labId);
  const responses =
    week.inspection && template
      ? rows<{ itemKey: string; result: "pass" | "fail" | "na"; note: string | null; checkedBy: string; checkedAt: string }>(
          await tx.execute(sql`
            select r.item_key as "itemKey", r.result, r.note, u.name as "checkedBy", to_char(r.checked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "checkedAt"
            from checklist_responses r join users u on u.id = r.checked_by where r.inspection_id = ${week.inspection.id} and r.template_id = ${template.id}`),
        )
      : [];
  const checklist = template
    ? {
        templateId: template.id,
        name: template.name,
        version: template.version,
        items: template.items.map((item): ChecklistAnswer => {
          const answer = responses.find((entry) => entry.itemKey === item.key);
          return { ...item, result: answer?.result ?? null, note: answer?.note ?? null, checkedBy: answer?.checkedBy ?? null, checkedAt: answer?.checkedAt ?? null };
        }),
      }
    : null;

  // Availability counts only what was actually checked this week and found present and working.
  let workingUnits = 0;
  for (const row of week.rows) for (const group of row.current?.groups ?? []) if (group.presence === "present" && group.condition === "working") workingUnits += group.quantity;
  const eligible = week.progress.units;
  const checked = week.progress.checkedUnits;
  const percent = eligible > 0 && checked > 0 ? round((workingUnits / eligible) * 100) : null;
  const availability = { workingUnits, eligibleUnits: eligible, percent, checkedUnits: checked, coveragePercent: eligible > 0 ? round((checked / eligible) * 100) : null, unknownUnits: eligible - checked };

  const blockers: Gap[] = [];
  const warnings: Gap[] = [];
  for (const row of week.rows) {
    if (row.uncheckedQuantity > 0) {
      blockers.push({ step: 1, itemId: row.item.id, message: `${row.item.tag} ${row.item.name}: ${row.uncheckedQuantity === row.item.quantity ? "not checked this week" : `${row.uncheckedQuantity} of ${row.item.quantity} units not checked`}.` });
    }
    const missing = (row.current?.groups ?? []).filter((group) => group.presence === "missing").reduce((sum, group) => sum + group.quantity, 0);
    if (missing > 0) warnings.push({ step: 1, itemId: row.item.id, message: `${row.item.tag} ${row.item.name}: ${missing} missing. This is reported as a discrepancy to follow up, not as a loss.` });
  }
  if (!state.no_incidents_declared && openIssues.length === 0 && orders.length === 0) {
    blockers.push({ step: 2, message: "Record this week's maintenance or incidents, or confirm that there were none." });
  }
  for (const item of checklist?.items ?? []) {
    if (item.required && item.result === null) blockers.push({ step: 3, key: item.key, message: `Checklist: “${item.text}” has no answer.` });
    if ((item.result === "fail" || item.result === "na") && !item.note) blockers.push({ step: 3, key: item.key, message: `Checklist: “${item.text}” needs a note explaining the answer.` });
    if (item.result === "fail") warnings.push({ step: 3, key: item.key, message: `Checklist failed: ${item.text}. ${item.note ?? ""}`.trim() });
  }
  const workOrders = orders.map((order) => ({
    ref: order.ref, title: order.title, tag: order.tag, itemName: order.itemName, priority: order.priority, status: order.status,
    owner: order.owner, dueDate: order.dueDate, overdue: order.dueDate !== null && order.dueDate < weekEnding, holdReason: order.holdReason,
  }));
  for (const order of workOrders) {
    if (order.overdue) warnings.push({ step: 2, message: `${order.ref} ${order.title} was due ${order.dueDate} and is ${order.status.toLowerCase()}.` });
    if (!order.owner) warnings.push({ step: 2, message: `${order.ref} ${order.title} has no owner.` });
  }

  // Supervisor summary: fixed rules applied to the figures above.
  const urgent = workOrders.filter((order) => order.priority === "Critical" || order.priority === "High");
  const status = percent === null ? "UNAVAILABLE" : percent < 75 ? "CRITICAL" : percent < 90 || urgent.length > 0 ? "WATCH" : "GOOD";
  const headline =
    percent === null
      ? "Availability cannot be stated: nothing has been checked this week."
      : `${workingUnits} of ${eligible} units checked and working (${percent}%). ${availability.unknownUnits > 0 ? `${availability.unknownUnits} not checked.` : "Every unit was checked."}`;
  const attention = [
    ...urgent.slice(0, 4).map((order) => `${order.tag} ${order.itemName}: ${order.title} (${order.priority}, ${order.status}${order.dueDate ? `, due ${order.dueDate}` : ", no due date"}).`),
    ...openIssues.filter((issue) => issue.ageDays >= 14).slice(0, 3).map((issue) => `${issue.tag} ${issue.itemName}: ${issue.summary}, open ${issue.ageDays} days.`),
  ];

  return {
    lab: week.lab,
    weekEnding,
    ref: weekLabel(week.lab.code, weekEnding),
    inspection: week.inspection ? { ...week.inspection, revision: state.revision } : null,
    generatedAt: new Date().toISOString(),
    rows: week.rows,
    progress: week.progress,
    totals: week.totals,
    availability,
    issues: openIssues.map((issue) => ({
      ref: issue.ref, tag: issue.tag, itemName: issue.itemName, summary: issue.summary, types: issue.issueTypes,
      firstIdentified: issue.firstIdentified, ageDays: issue.ageDays, affected: issue.affectedQuantity, outstanding: issue.outstandingQuantity,
    })),
    workOrders,
    noIncidentsDeclared: state.no_incidents_declared,
    checklist,
    summary: { status, headline, attention },
    blockers,
    warnings,
  };
}

export type RevisionMeta = {
  inspectionId: string;
  labId: string;
  lab: string;
  weekEnding: string;
  ref: string;
  revision: number;
  submittedBy: string;
  submittedById: string;
  submittedAt: string;
  decision: "approved" | "returned" | null;
  reviewer: string | null;
  reviewedAt: string | null;
  comment: string | null;
  inspectionVersion: number;
  inspectionStatus: string;
};

const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);
const metaColumns = sql`
  r.inspection_id as "inspectionId", ins.lab_id as "labId", l.code || ' – ' || l.name as lab, to_char(ins.week_ending, 'YYYY-MM-DD') as "weekEnding",
  l.code as "labCode", r.revision, su.name as "submittedBy", r.submitted_by as "submittedById", ${iso("r.submitted_at")} as "submittedAt",
  r.decision, rv.name as reviewer, ${iso("r.reviewed_at")} as "reviewedAt", r.comment, ins.version as "inspectionVersion", ins.status as "inspectionStatus"
  from report_revisions r join inspections ins on ins.id = r.inspection_id join labs l on l.id = ins.lab_id
  join users su on su.id = r.submitted_by left join users rv on rv.id = r.reviewer_id`;
const withRef = (row: Omit<RevisionMeta, "ref"> & { labCode: string }): RevisionMeta => {
  const { labCode, ...meta } = row;
  return { ...meta, ref: weekLabel(labCode, meta.weekEnding) };
};

/** Submitted weeks waiting for a decision. Technicians see those of their own labs; reviewers see all. */
export async function reviewQueue(tx: Tx, actor: Actor): Promise<RevisionMeta[]> {
  const scope = actor.role === "technician" ? sql`and ins.lab_id in (select lab_id from lab_assignments where user_id = ${actor.id})` : sql``;
  return rows<Omit<RevisionMeta, "ref"> & { labCode: string }>(
    await tx.execute(sql`select ${metaColumns} where r.decision is null and ins.status = 'submitted' and r.revision = ins.revision ${scope} order by r.submitted_at`),
  ).map(withRef);
}

/** Every submitted revision of the weeks a person may see, newest first. */
export async function reportHistory(tx: Tx, actor: Actor, labId?: string): Promise<RevisionMeta[]> {
  const scope = actor.role === "technician" ? sql`and ins.lab_id in (select lab_id from lab_assignments where user_id = ${actor.id})` : sql``;
  const lab = labId ? sql`and ins.lab_id = ${labId}` : sql``;
  return rows<Omit<RevisionMeta, "ref"> & { labCode: string }>(
    await tx.execute(sql`select ${metaColumns} where true ${scope} ${lab} order by ins.week_ending desc, r.revision desc limit 200`),
  ).map(withRef);
}

/** One stored revision exactly as it was submitted. */
export async function getRevision(tx: Tx, actor: Actor, inspectionId: string, revision?: number): Promise<{ meta: RevisionMeta; report: WeekReport }> {
  const pick = revision ? sql`and r.revision = ${revision}` : sql``;
  const found = rows<Omit<RevisionMeta, "ref"> & { labCode: string; snapshot: WeekReport }>(
    await tx.execute(sql`select ${metaColumns}, r.snapshot where r.inspection_id = ${inspectionId} ${pick} order by r.revision desc limit 1`),
  )[0];
  if (!found) throw notFound("That report has not been submitted.");
  await requireLabRead(tx, actor, found.labId);
  const { snapshot, ...meta } = found;
  return { meta: withRef(meta), report: snapshot };
}
