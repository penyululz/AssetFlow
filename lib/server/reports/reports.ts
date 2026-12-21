import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { isDate, weekLabel } from "@/lib/domain/weeks";
import { type LabRef } from "../sites/labs";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { notFound } from "../errors";
import { getWeek, type WeekRow, type WeekView } from "../inspections/inspections";
import { latestAssessments } from "../maintenance/assessments";
import { activityBetween, addDays, issuesOpenAsOf, workOrdersOpenAsOf, type ActivityLine, type OpenIssue, type OpenOrder } from "./asof";
import type { ReportDetails } from "./report-details";
import { iso } from "../query-helpers";

export type ChecklistItem = { key: string; text: string; required: boolean };
export type ChecklistAnswer = ChecklistItem & {
  result: "pass" | "fail" | "na" | null;
  note: string | null;
  checkedBy: string | null;
  checkedAt: string | null;
  /** 0 until answered; sent back with a change so a stale screen cannot overwrite a newer answer. Absent in reports stored earlier. */
  version?: number;
};

export type Gap = { step: 1 | 2 | 3; message: string; itemId?: string; key?: string };

/** Everything a week's report says. Preview, submission, review and the stored report all use this one shape. */
export type WeekReport = {
  lab: LabRef;
  weekEnding: string;
  ref: string;
  inspection: { id: string; status: string; version: number; revision: number } | null;
  generatedAt: string;
  /** The moment the equipment list was taken at. Absent in reports stored earlier. */
  rosterAt?: string;
  rows: WeekView["rows"];
  progress: WeekView["progress"];
  totals: WeekView["totals"];
  /**
   * Availability = units found present and working, divided by all registered equipment and tool units in the lab.
   * Supplies are not counted. Units checked this week count as found; units nobody touched count with the result
   * carried over from their last check (`carriedUnits`, absent in reports stored earlier). Units with no result
   * at all are not assumed to work.
   */
  availability: { workingUnits: number; eligibleUnits: number; percent: number | null; checkedUnits: number; carriedUnits?: number; coveragePercent: number | null; unknownUnits: number };
  /** Issues open on the week-ending date, with their age on that date. */
  issues: OpenIssue[];
  /** Work orders that existed and were not finished on the week-ending date, with the status they had then. `overdue` is judged on that date. */
  workOrders: OpenOrder[];
  /**
   * What happened during the week (Saturday to the week-ending Friday): issues raised, resolved and
   * reopened, and work-order steps including completions. Reports stored before this was added have none.
   */
  activity?: ActivityLine[];
  /**
   * The latest detailed assessment of each listed item that was made on or before the week-ending date.
   * An item that had not been assessed by then is not in this list: its detailed condition is not known,
   * and nothing is put in its place. Reports stored before this was added have none.
   */
  assessments?: AssessmentLine[];
  /**
   * The fuller record kept for the Excel file: item details, and every issue and work order of the week with its
   * history. Gathered only when the week is submitted (see report-details.ts); previews and reports stored earlier have none.
   */
  details?: ReportDetails;
  /** Absent on saved revisions made before inspection notes were available. */
  inspectionNotes?: string | null;
  notesVersion?: number;
  noIncidentsDeclared: boolean;
  checklist: { templateId: string; name: string; version: number; items: ChecklistAnswer[] } | null;
  summary: { status: "GOOD" | "WATCH" | "CRITICAL" | "UNAVAILABLE"; headline: string; attention: string[] };
  /**
   * Identifies the content of this report: the equipment list and results, issues, work orders, activity,
   * checklist and declaration. Two previews with the same token say the same thing. Sent back on submit,
   * so what is stored is what the submitter was looking at. Absent in reports stored earlier.
   */
  token?: string;
  /** Things that must be completed before the week can be submitted. */
  blockers: Gap[];
  /** Things worth a look that do not stop submission: an honest report may contain open problems. */
  warnings: Gap[];
};

export type AssessmentLine = {
  itemId: string;
  tag: string;
  itemName: string;
  ref: string;
  revision: number;
  assessedAt: string;
  assessor: string;
  /** How many units the record held when it was assessed. Null for older assessments. */
  assessedQuantity: number | null;
  /** True when the record held a different number of units at the end of this week than when it was assessed. */
  poolChanged: boolean;
  groups: { quantity: number; functional: string | null; physical: string | null; note: string | null }[];
  actions: string[];
  issueTypes: string[];
  recommendation: string | null;
  notes: string | null;
  attachments: number;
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

export type ChecklistTemplate = { id: string; name: string; labId: string | null; lab: string | null; version: number; items: ChecklistItem[] };

/** Every checklist in use, for checklist administration: it covers all labs. */
export async function listChecklistTemplates(tx: Tx, actor: Actor): Promise<ChecklistTemplate[]> {
  // Everyone else gets their own lab's checklist through the weekly report, which is checked against their labs.
  return rows<ChecklistTemplate>(
    await tx.execute(sql`
      select t.id, t.name, t.lab_id as "labId", l.code || ' – ' || l.name as lab, t.version, t.items
      from checklist_templates t left join labs l on l.id = t.lab_id where t.active order by (t.lab_id is not null), l.number`),
  );
}

/**
 * An item nobody touched this week takes the result of its last complete check, marked as carried over and not
 * re-checked. Submitting stores exactly these rows, and copies the results into the week (see inspection.submit).
 * An item with no complete earlier result, or one checked only in part, is left as it is: it still needs checking.
 * A complete result that cannot be confirmed by hand (a newer assessment, or a changed number checked out) is
 * still carried over: a carried-over result is marked as not re-checked and never becomes the item's condition.
 */
export function withCarriedOver(rows: WeekRow[]): WeekRow[] {
  return rows.map((row) =>
    !row.departed && !row.current && row.previous && (row.previous.complete ?? row.previous.canConfirm)
      ? { ...row, current: { groups: row.previous.groups, checkedAt: row.previous.checkedAt, checkedBy: row.previous.checkedBy, carried: true, autoCarried: true }, uncheckedQuantity: 0 }
      : row,
  );
}

const TOTAL_KEYS = {
  condition: { working: "working", needs_repair: "needsRepair", not_working: "notWorking", incomplete: "incomplete", not_tested: "notTested" },
  presence: { present: "present", missing: "missing", loaned: "loaned", under_repair: "underRepair" },
} as const;

export async function buildWeekReport(tx: Tx, actor: Actor, labId: string, weekEnding: string): Promise<WeekReport> {
  // getWeek checks the date and that the person may see this lab.
  const checked = await getWeek(tx as never, actor, labId, weekEnding);
  const reportRows = withCarriedOver(checked.rows);
  // Carried over: both rows carried over here and rows whose carried result was already stored when the week was submitted.
  const carriedRows = reportRows.filter((row) => !row.departed && row.current?.autoCarried);
  const added = reportRows.filter((row, index) => row.current?.autoCarried && !checked.rows[index]!.current);
  const totals = { ...checked.totals };
  for (const row of added) {
    for (const entry of row.current!.groups) {
      totals[TOTAL_KEYS.condition[entry.condition]] += entry.quantity;
      totals[TOTAL_KEYS.presence[entry.presence]] += entry.quantity;
    }
  }
  const week = { ...checked, rows: reportRows, totals };
  const state = week.inspection
    ? rows<{ revision: number; inspection_notes: string | null; notes_version: number; no_incidents_declared: boolean; checklist_template_id: string | null }>(
        await tx.execute(sql`select revision, inspection_notes, notes_version, no_incidents_declared, checklist_template_id from inspections where id = ${week.inspection.id}`),
      )[0]!
    : { revision: 0, inspection_notes: null, notes_version: 0, no_incidents_declared: false, checklist_template_id: null };

  // Open at the end of the week, and what happened during it: both rebuilt for the report date, not read from today's rows.
  const openIssues = await issuesOpenAsOf(tx, labId, weekEnding);
  const workOrders = await workOrdersOpenAsOf(tx, labId, weekEnding);
  const activity = await activityBetween(tx, labId, addDays(weekEnding, -6), weekEnding);
  const nothingToReport = openIssues.length === 0 && workOrders.length === 0 && activity.length === 0;

  // The detailed assessment that applied to each listed item at the end of the week.
  const assessed = await latestAssessments(tx, week.rows.map((row) => row.item.id), weekEnding);
  const assessments = week.rows.flatMap((row): AssessmentLine[] => {
    const found = assessed.get(row.item.id);
    if (!found) return [];
    return [{
      itemId: row.item.id, tag: row.item.tag, itemName: row.item.name, ref: found.ref, revision: found.revision, assessedAt: found.assessedAt, assessor: found.assessor,
      assessedQuantity: found.assessedQuantity, poolChanged: found.assessedQuantity !== null && found.assessedQuantity !== row.item.quantity,
      groups: found.groups.map((group) => ({ quantity: group.quantity, functional: group.functional, physical: group.physical, note: group.note })),
      actions: found.actions.map((action) => action.label),
      issueTypes: found.issueTypes.map((type) => (type.evidence ? `${type.label} (${type.evidence})` : type.label)),
      recommendation: found.recommendation, notes: found.notes, attachments: found.attachments.length,
    }];
  });

  // Checklist: the version pinned to this week if there is one, otherwise the lab's current version.
  const template = state.checklist_template_id
    ? (rows<{ id: string; name: string; version: number; items: ChecklistItem[] }>(await tx.execute(sql`select id, name, version, items from checklist_templates where id = ${state.checklist_template_id}`))[0] ?? null)
    : await activeTemplate(tx, labId);
  const responses =
    week.inspection && template
      ? rows<{ itemKey: string; result: "pass" | "fail" | "na"; note: string | null; checkedBy: string; checkedAt: string; version: number }>(
          await tx.execute(sql`
            select r.item_key as "itemKey", r.result, r.note, r.version, u.name as "checkedBy", to_char(r.checked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "checkedAt"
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
          return { ...item, result: answer?.result ?? null, note: answer?.note ?? null, checkedBy: answer?.checkedBy ?? null, checkedAt: answer?.checkedAt ?? null, version: answer?.version ?? 0 };
        }),
      }
    : null;

  // Availability counts only what was actually checked this week and found present and working.
  let workingUnits = 0;
  for (const row of week.rows) {
    if (row.departed) continue; // listed in the report, but no longer part of this lab's registered units
    for (const group of row.current?.groups ?? []) if (group.presence === "present" && group.condition === "working") workingUnits += group.quantity;
  }
  const eligible = week.progress.units;
  const carriedUnits = carriedRows.reduce((sum, row) => sum + row.item.quantity, 0);
  // A carried result that is already stored is counted by getWeek as checked; here it counts as carried, not checked.
  const checkedUnits = week.progress.checkedUnits - (carriedUnits - added.reduce((sum, row) => sum + row.item.quantity, 0));
  const known = checkedUnits + carriedUnits;
  const percent = eligible > 0 && known > 0 ? round((workingUnits / eligible) * 100) : null;
  const availability = { workingUnits, eligibleUnits: eligible, percent, checkedUnits, carriedUnits, coveragePercent: eligible > 0 ? round((checkedUnits / eligible) * 100) : null, unknownUnits: eligible - known };

  const blockers: Gap[] = [];
  const warnings: Gap[] = [];
  for (const row of week.rows) {
    if (row.departed) {
      warnings.push({ step: 1, itemId: row.item.id, message: `${row.item.tag} ${row.item.name} was checked this week and ${row.departed} since. Its result is kept in this report but is not counted in the figures.` });
      continue;
    }
    if (row.since) warnings.push({ step: 1, itemId: row.item.id, message: `${row.item.tag} ${row.item.name} ${row.since}. This report shows it as it was at the end of the week.` });
    if (row.overQuantity > 0) {
      // The record now holds fewer units than were checked (part of it was moved, split or written off after the check).
      // Counting the old result would overstate the lab, so the week cannot be submitted until it is recorded again.
      blockers.push({ step: 1, itemId: row.item.id, message: `${row.item.tag} ${row.item.name}: ${row.item.quantity + row.overQuantity} units were recorded, but the record now holds ${row.item.quantity}. Record what is there now.` });
    }
    if (row.uncheckedQuantity > 0) {
      const message =
        row.uncheckedQuantity < row.item.quantity
          ? `${row.uncheckedQuantity} of ${row.item.quantity} units not checked`
          : row.previous
            ? "not checked this week, and its last result does not cover every unit, so it cannot be carried over"
            : "not checked this week, and it has no earlier result to carry over";
      blockers.push({ step: 1, itemId: row.item.id, message: `${row.item.tag} ${row.item.name}: ${message}.` });
    }
    const missing = (row.current?.groups ?? []).filter((group) => group.presence === "missing").reduce((sum, group) => sum + group.quantity, 0);
    if (missing > 0) warnings.push({ step: 1, itemId: row.item.id, message: `${row.item.tag} ${row.item.name}: ${missing} missing. This is reported as a discrepancy to follow up, not as a loss.` });
  }
  if (!state.no_incidents_declared && nothingToReport) {
    blockers.push({ step: 2, message: "Record this week's maintenance or incidents, or confirm that there were none." });
  }
  for (const item of checklist?.items ?? []) {
    if (item.required && item.result === null) blockers.push({ step: 3, key: item.key, message: `Checklist: “${item.text}” has no answer.` });
    if ((item.result === "fail" || item.result === "na") && !item.note) blockers.push({ step: 3, key: item.key, message: `Checklist: “${item.text}” needs a note explaining the answer.` });
    if (item.result === "fail") warnings.push({ step: 3, key: item.key, message: `Checklist failed: ${item.text}. ${item.note ?? ""}`.trim() });
  }
  for (const order of workOrders) {
    if (order.overdue) warnings.push({ step: 2, message: `${order.ref} ${order.title} was due ${order.dueDate} and is ${order.status.toLowerCase()}.` });
    // No "has no owner" warning: an owner can no longer be given, so it could never be put right.
  }

  // Supervisor summary: fixed rules applied to the figures above.
  const urgent = workOrders.filter((order) => order.priority === "Critical" || order.priority === "High");
  const status = percent === null ? "UNAVAILABLE" : percent < 75 ? "CRITICAL" : percent < 90 || urgent.length > 0 ? "WATCH" : "GOOD";
  const headline =
    percent === null
      ? "Availability cannot be stated: nothing has been checked this week."
      : `${workingUnits} of ${eligible} units ${carriedUnits > 0 ? "working" : "checked and working"} (${percent}%). ${carriedUnits > 0 ? `${carriedUnits} carried over from an earlier check, not re-checked. ` : ""}${availability.unknownUnits > 0 ? `${availability.unknownUnits} not checked.` : carriedUnits > 0 ? "" : "Every unit was checked."}`.trim();
  const attention = [
    ...urgent.slice(0, 4).map((order) => `${order.tag} ${order.itemName}: ${order.title} (${order.priority}, ${order.status}${order.dueDate ? `, due ${order.dueDate}` : ", no due date"}).`),
    ...openIssues.filter((issue) => issue.ageDays >= 14).slice(0, 3).map((issue) => `${issue.tag} ${issue.itemName}: ${issue.summary}, open ${issue.ageDays} days.`),
  ];

  if (carriedRows.length > 0) {
    warnings.push({ step: 1, message: `${carriedRows.length} ${carriedRows.length === 1 ? "item was" : "items were"} not checked this week. ${carriedRows.length === 1 ? "Its" : "Their"} last result is carried over and marked as not re-checked.` });
  }
  const assumed = week.rows.filter((row) => row.assumed).length;
  if (assumed > 0) {
    warnings.push({ step: 1, message: `For ${assumed} ${assumed === 1 ? "item" : "items"}, which site held it and how many units it had on this date are assumed from today's record: the date is before changes to items were kept.` });
  }
  // Everything the stored report will say, in a fixed order: the lab, every item as it is named and described,
  // every result with who recorded it and when, issues, work, activity, the checklist with its answers.
  // Left out on purpose: the time the preview was generated and the moving "now" of the equipment list.
  const facts = {
    lab: week.lab,
    weekEnding,
    rows: week.rows.map((row) => ({ item: row.item, departed: row.departed, since: row.since ?? null, assumed: row.assumed ?? false, over: row.overQuantity, unchecked: row.uncheckedQuantity, current: row.current })),
    issues: openIssues,
    workOrders,
    activity,
    assessments,
    checklist,
    inspectionNotes: state.inspection_notes,
    declared: state.no_incidents_declared,
  };
  const token = createHash("sha256").update(JSON.stringify(facts)).digest("hex");

  return {
    token,
    lab: week.lab,
    weekEnding,
    ref: weekLabel(week.lab.code, weekEnding),
    inspection: week.inspection ? { ...week.inspection, revision: state.revision } : null,
    generatedAt: new Date().toISOString(),
    rosterAt: week.rosterAt,
    rows: week.rows,
    progress: week.progress,
    totals: week.totals,
    availability,
    issues: openIssues,
    workOrders,
    activity,
    assessments,
    inspectionNotes: state.inspection_notes,
    notesVersion: state.notes_version,
    // A declaration lapses when the report includes activity.
    noIncidentsDeclared: state.no_incidents_declared && nothingToReport,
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
  submittedAt: string;
  decision: "approved" | "returned" | null;
  reviewer: string | null;
  reviewedAt: string | null;
  comment: string | null;
  inspectionVersion: number;
  inspectionStatus: string;
};

const metaColumns = sql`
  r.inspection_id as "inspectionId", ins.lab_id as "labId", l.code || ' – ' || l.name as lab, to_char(ins.week_ending, 'YYYY-MM-DD') as "weekEnding",
  l.code as "labCode", r.revision, su.name as "submittedBy", ${iso("r.submitted_at")} as "submittedAt",
  r.decision, rv.name as reviewer, ${iso("r.reviewed_at")} as "reviewedAt", r.comment, ins.version as "inspectionVersion", ins.status as "inspectionStatus"
  from report_revisions r join inspections ins on ins.id = r.inspection_id join labs l on l.id = ins.lab_id
  join users su on su.id = r.submitted_by left join users rv on rv.id = r.reviewer_id`;
const withRef = (row: Omit<RevisionMeta, "ref"> & { labCode: string }): RevisionMeta => {
  const { labCode, ...meta } = row;
  return { ...meta, ref: weekLabel(labCode, meta.weekEnding) };
};

/** Limits a list to some sites ("all" in standalone). An empty list matches nothing. */
export type Sites = string[] | "all";
const within = (sites: Sites) =>
  sites === "all" ? sql`` : sites.length ? sql`and ins.lab_id in (${sql.join(sites.map((lab) => sql`${lab}::uuid`), sql`, `)})` : sql`and false`;

/** Submitted weeks waiting for a decision. */
export async function reviewQueue(tx: Tx, actor: Actor, sites: Sites = "all"): Promise<RevisionMeta[]> {
  return rows<Omit<RevisionMeta, "ref"> & { labCode: string }>(
    await tx.execute(sql`select ${metaColumns} where r.decision is null and ins.status = 'submitted' and r.revision = ins.revision ${within(sites)} order by r.submitted_at`),
  ).map(withRef);
}

/** Every submitted revision of the weeks a person may see, newest first. */
/** Without `limit`, every matching revision is returned. */
export async function reportHistory(tx: Tx, actor: Actor, labId?: string, options: { weekEnding?: string; after?: string; limit?: number; sites?: Sites } = {}): Promise<RevisionMeta[]> {
  const lab = labId ? sql`and ins.lab_id = ${labId}` : sql``;
  // One week's revisions are asked for directly, so an old week is never lost behind newer ones.
  const week = isDate(options.weekEnding) ? sql`and ins.week_ending = ${options.weekEnding}::date` : sql``;
  // The cursor names the last row already shown by every field of the order, so the next page starts
  // exactly after it even when many reports share a date. Ids break ties; names can change, ids cannot.
  const cursor = /^(\d{4}-\d{2}-\d{2})\|([0-9a-f-]{36})\|(\d{1,6})$/i.exec(options.after ?? "");
  const older = cursor ? sql`and (ins.week_ending, ins.id, r.revision) < (${cursor[1]}::date, ${cursor[2]}::uuid, ${Number(cursor[3])})` : sql``;
  const limit = options.limit ? sql`limit ${Math.min(Math.max(options.limit, 1), 501)}` : sql``;
  return rows<Omit<RevisionMeta, "ref"> & { labCode: string }>(
    await tx.execute(sql`select ${metaColumns} where true ${lab} ${within(options.sites ?? "all")} ${week} ${older} order by ins.week_ending desc, ins.id desc, r.revision desc ${limit}`),
  ).map(withRef);
}

const HISTORY_PAGE = 100;
/** One page of submitted reports, newest first, with the cursor for the next page (null on the last). */
export async function reportHistoryPage(tx: Tx, actor: Actor, after?: string, sites: Sites = "all"): Promise<{ rows: RevisionMeta[]; nextCursor: string | null }> {
  const found = await reportHistory(tx, actor, undefined, { after, limit: HISTORY_PAGE + 1, sites });
  if (found.length <= HISTORY_PAGE) return { rows: found, nextCursor: null };
  const shown = found.slice(0, HISTORY_PAGE);
  const last = shown.at(-1)!;
  return { rows: shown, nextCursor: `${last.weekEnding}|${last.inspectionId}|${last.revision}` };
}

/** One stored revision exactly as it was submitted. */
export async function getRevision(tx: Tx, actor: Actor, inspectionId: string, revision?: number): Promise<{ meta: RevisionMeta; report: WeekReport }> {
  const pick = revision ? sql`and r.revision = ${revision}` : sql``;
  const found = rows<Omit<RevisionMeta, "ref"> & { labCode: string; snapshot: WeekReport }>(
    await tx.execute(sql`select r.snapshot, ${metaColumns} where r.inspection_id = ${inspectionId} ${pick} order by r.revision desc limit 1`),
  )[0];
  if (!found) throw notFound("That report has not been submitted.");
  const { snapshot, ...meta } = found;
  return { meta: withRef(meta), report: snapshot };
}
