/** The weekly workflow after Inspect: checklists, the "nothing to report" declaration, submission and review. */
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { AppError, conflict, forbidden, notFound, validation, type Issue } from "../errors";
import { getWeek } from "../inspections/inspections";
import { buildReportDetails } from "../reports/report-details";
import { activeTemplate, buildWeekReport, type ChecklistItem } from "../reports/reports";
import { editable, touchInspection } from "./inspections";
import { isUuid } from "../query-helpers";

const text = (value: unknown, max = 500) => (typeof value === "string" ? tidyName(value).slice(0, max) || null : null);

const audit = (tx: Tx, actor: Actor, action: string, entity: string, id: string, labId: string | null, detail: Record<string, unknown>) =>
  tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, ${entity}, ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);

// ---- checklist.saveTemplate -------------------------------------------------

export type TemplateInput = { name: string; labId: string | null; items: { text: string; required: boolean }[] };

export function parseTemplate(payload: unknown): TemplateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const name = text(source.name, 120);
  const list = Array.isArray(source.items) ? source.items : [];
  if (!name) issues.push({ path: "name", message: "Name the checklist." });
  if (source.labId != null && source.labId !== "" && !isUuid(source.labId)) issues.push({ path: "labId", message: "Choose a site, or all sites." });
  if (list.length < 1 || list.length > 100) issues.push({ path: "items", message: "Add between 1 and 100 checks." });
  const items = list.map((entry, row) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const label = text(item.text, 300);
    if (!label) issues.push({ path: "text", message: "Write what is to be checked.", row });
    return { text: label ?? "", required: item.required !== false };
  });
  if (issues.length) throw validation(issues);
  return { name: name!, labId: isUuid(source.labId) ? source.labId : null, items };
}

/**
 * Saves a checklist as a new version. Earlier versions are kept and switched off, so weeks that
 * already used them, and their stored reports, still show exactly what was asked at the time.
 */
export async function runSaveTemplate(tx: Tx, actor: Actor, input: TemplateInput) {
  await tx.execute(sql`select pg_advisory_xact_lock(3004)`);
  const previous = rows<{ version: number }>(
    await tx.execute(sql`select coalesce(max(version), 0) as version from checklist_templates where lab_id is not distinct from ${input.labId}`),
  )[0]!;
  await tx.execute(sql`update checklist_templates set active = false where lab_id is not distinct from ${input.labId} and active`);
  const items: ChecklistItem[] = input.items.map((item, index) => ({ key: `c${index + 1}`, text: item.text, required: item.required }));
  const created = rows<{ id: string; version: number }>(
    await tx.execute(sql`
      insert into checklist_templates (name, lab_id, version, items, created_by)
      values (${input.name}, ${input.labId}, ${previous.version + 1}, ${JSON.stringify(items)}::jsonb, ${actor.id}) returning id, version`),
  )[0]!;
  await audit(tx, actor, "checklist.saveTemplate", "checklist", created.id, input.labId, { name: input.name, version: created.version, items: items.length });
  return { template: { id: created.id, name: input.name, labId: input.labId, version: created.version, items } };
}

// ---- checklist.retire -------------------------------------------------------

export type RetireInput = { id: string; expectedVersion: number };

export function parseRetire(payload: unknown): RetireInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (!isUuid(source.id) || !Number.isInteger(source.expectedVersion)) throw validation([{ path: "id", message: "Reload the checklists and try again." }]);
  return { id: source.id, expectedVersion: source.expectedVersion as number };
}

/**
 * Stops using a checklist without putting another in its place. The version is switched off, never deleted, so weeks
 * that answered it and their reports keep it. A site then uses the shared checklist, or has none.
 */
export async function runRetireTemplate(tx: Tx, actor: Actor, input: RetireInput) {
  await tx.execute(sql`select pg_advisory_xact_lock(3004)`);
  const retired = rows<{ name: string; labId: string | null }>(
    await tx.execute(sql`update checklist_templates set active = false where id = ${input.id} and version = ${input.expectedVersion} and active returning name, lab_id as "labId"`),
  )[0];
  if (!retired) throw conflict("VERSION_CONFLICT", "This checklist has changed or is already retired. Reload and look again.");
  await audit(tx, actor, "checklist.retire", "checklist", input.id, retired.labId, { name: retired.name, version: input.expectedVersion });
  return { retired: { id: input.id, name: retired.name, labId: retired.labId } };
}

// ---- inspection.answer ------------------------------------------------------

export type AnswerInput = { inspectionId: string; templateId: string; itemKey: string; expectedVersion: number; result: "pass" | "fail" | "na"; note: string | null };

export function parseAnswer(payload: unknown): AnswerInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.inspectionId)) issues.push({ path: "inspectionId", message: "That inspection no longer exists." });
  if (!isUuid(source.templateId)) issues.push({ path: "templateId", message: "The checklist is out of date. Reload it and answer again." });
  if (!Number.isInteger(source.expectedVersion) || (source.expectedVersion as number) < 0) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  if (typeof source.itemKey !== "string" || !/^c\d{1,3}$/.test(source.itemKey)) issues.push({ path: "itemKey", message: "That check is not on this checklist." });
  if (source.result !== "pass" && source.result !== "fail" && source.result !== "na") issues.push({ path: "result", message: "Choose Pass, Fail or Not applicable." });
  const note = text(source.note);
  if ((source.result === "fail" || source.result === "na") && !note) {
    issues.push({ path: "note", message: source.result === "fail" ? "Say what failed." : "Say why it does not apply." });
  }
  if (issues.length) throw validation(issues);
  return {
    inspectionId: source.inspectionId as string, templateId: source.templateId as string, itemKey: source.itemKey as string,
    expectedVersion: source.expectedVersion as number, result: source.result as AnswerInput["result"], note,
  };
}

/** Pins the lab's current checklist version to this week the first time it is needed. */
async function pinTemplate(tx: Tx, inspectionId: string, labId: string): Promise<{ id: string; items: ChecklistItem[] } | null> {
  const pinned = rows<{ id: string; items: ChecklistItem[] }>(
    await tx.execute(sql`select t.id, t.items from inspections i join checklist_templates t on t.id = i.checklist_template_id where i.id = ${inspectionId}`),
  )[0];
  if (pinned) return pinned;
  const current = await activeTemplate(tx, labId);
  if (!current) return null;
  await tx.execute(sql`update inspections set checklist_template_id = ${current.id} where id = ${inspectionId}`);
  return current;
}

export async function runAnswer(tx: Tx, actor: Actor, input: AnswerInput) {
  const inspection = await editable(tx, actor, input.inspectionId);
  const template = await pinTemplate(tx, inspection.id, inspection.lab_id);
  // Keys are positions (c1, c2 ...), so the same key can be a different question in another version.
  // The answer is accepted only for the version the person was looking at. Throwing here also undoes
  // the pin made just above, because the whole request is one transaction.
  if (!template || template.id !== input.templateId) {
    throw conflict("CHECKLIST_CHANGED", "The checklist was changed after you opened it, so this answer was not saved. Reload the checklist and answer the questions shown now.");
  }
  if (!template.items.some((item) => item.key === input.itemKey)) {
    throw validation([{ path: "itemKey", message: "That check is not on this week's checklist." }]);
  }
  // A first answer inserts; a change replaces only the version the person saw. Either way a newer answer is never overwritten unseen.
  const saved =
    input.expectedVersion === 0
      ? rows<{ version: number }>(
          await tx.execute(sql`
            insert into checklist_responses (inspection_id, template_id, item_key, result, note, checked_by)
            values (${inspection.id}, ${template.id}, ${input.itemKey}, ${input.result}, ${input.note}, ${actor.id})
            on conflict (inspection_id, item_key) do nothing returning version`),
        )
      : rows<{ version: number }>(
          await tx.execute(sql`
            update checklist_responses set result = ${input.result}, note = ${input.note}, checked_by = ${actor.id}, checked_at = now(), version = version + 1
            where inspection_id = ${inspection.id} and template_id = ${template.id} and item_key = ${input.itemKey} and version = ${input.expectedVersion}
            returning version`),
        );
  if (saved.length === 0) {
    throw conflict("VERSION_CONFLICT", "Someone else answered this check after you opened it. Their answer is kept. Look at it, then change it if it is still wrong.");
  }
  await touchInspection(tx, inspection.id);
  // Every answer, including each one that is later replaced, stays in the audit trail with its note.
  await audit(tx, actor, "inspection.answer", "inspection", inspection.id, inspection.lab_id, { itemKey: input.itemKey, result: input.result, note: input.note, templateId: template.id, version: saved[0]!.version });
  return { inspectionId: inspection.id, itemKey: input.itemKey, result: input.result, note: input.note, version: saved[0]!.version };
}

// Notes belong to the whole inspection, independently of any checklist template.
type NotesInput = { inspectionId: string; expectedVersion: number; note: string | null };
export function parseNotes(payload: unknown): NotesInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (!isUuid(source.inspectionId)) throw validation([{ path: "inspectionId", message: "Choose an inspection." }]);
  const version = source.expectedVersion;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
    throw validation([{ path: "expectedVersion", message: "Reload the inspection before editing the notes." }]);
  }
  if (typeof source.note !== "string" || source.note.length > 500) {
    throw validation([{ path: "note", message: "Use up to 500 characters for inspection notes." }]);
  }
  return { inspectionId: source.inspectionId, expectedVersion: version, note: text(source.note) };
}

export async function runNotes(tx: Tx, actor: Actor, input: NotesInput) {
  const inspection = await editable(tx, actor, input.inspectionId);
  const saved = rows<{version:number}>(await tx.execute(sql`
    update inspections set inspection_notes = ${input.note}, notes_version = notes_version + 1
    where id = ${inspection.id} and notes_version = ${input.expectedVersion}
    returning notes_version as version`))[0];
  if (!saved) throw conflict("VERSION_CONFLICT", "Inspection notes changed. Review the saved notes before replacing them.");
  await audit(tx, actor, "inspection.notes", "inspection", inspection.id, inspection.lab_id, { version: saved.version, cleared: input.note === null });
  return { inspectionId: inspection.id, version: saved.version };
}

// ---- inspection.declare -----------------------------------------------------

export type DeclareInput = { inspectionId: string; noIncidents: boolean };
export function parseDeclare(payload: unknown): DeclareInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (!isUuid(source.inspectionId) || typeof source.noIncidents !== "boolean") throw validation([{ path: "noIncidents", message: "Confirm whether there was anything to report." }]);
  return { inspectionId: source.inspectionId, noIncidents: source.noIncidents };
}

export async function runDeclare(tx: Tx, actor: Actor, input: DeclareInput) {
  const inspection = await editable(tx, actor, input.inspectionId);
  if (input.noIncidents) {
    // "Nothing to report" cannot be confirmed while the week has open problems or recorded work, including work finished during it.
    const week = rows<{ week_ending: string }>(await tx.execute(sql`select to_char(week_ending, 'YYYY-MM-DD') as week_ending from inspections where id = ${inspection.id}`))[0]!;
    const report = await buildWeekReport(tx, actor, inspection.lab_id, week.week_ending);
    if (report.issues.length > 0 || report.workOrders.length > 0 || (report.activity ?? []).length > 0) {
      throw conflict("SOMETHING_TO_REPORT", "There is maintenance or an incident recorded for this week, so this cannot be confirmed. It is already listed in the report.");
    }
  }
  await tx.execute(sql`update inspections set no_incidents_declared = ${input.noIncidents} where id = ${inspection.id}`);
  await audit(tx, actor, "inspection.declare", "inspection", inspection.id, inspection.lab_id, { noIncidents: input.noIncidents });
  return { inspectionId: inspection.id, noIncidents: input.noIncidents };
}

// ---- inspection.submit ------------------------------------------------------

type Locked = { id: string; lab_id: string; week_ending: string; status: string; version: number; revision: number; submitted_by: string | null };
async function lockInspection(tx: Tx, id: string, expectedVersion: number): Promise<Locked> {
  const found = rows<Locked>(
    await tx.execute(sql`
      select id, lab_id, to_char(week_ending, 'YYYY-MM-DD') as week_ending, status, version, revision, submitted_by from inspections where id = ${id} for update`),
  )[0];
  if (!found) throw notFound("That inspection no longer exists.");
  if (found.version !== expectedVersion) throw conflict("VERSION_CONFLICT", "This week has changed since you opened it. Review the latest version before continuing.");
  return found;
}

/** `previewToken` identifies the content of the preview the submitter was looking at. */
export type SubmitInput = { inspectionId: string; expectedVersion: number; previewToken: string };
export function parseSubmit(payload: unknown): SubmitInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.inspectionId)) issues.push({ path: "inspectionId", message: "That inspection no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  if (typeof source.previewToken !== "string" || !/^[0-9a-f]{64}$/.test(source.previewToken)) issues.push({ path: "previewToken", message: "The page is out of date. Reload and try again." });
  if (issues.length) throw validation(issues);
  return { inspectionId: source.inspectionId as string, expectedVersion: source.expectedVersion as number, previewToken: source.previewToken as string };
}

/**
 * Submits the week for review. The same checks the preview shows are run again here, on the server,
 * and the report as it stands is stored as a revision that can never change afterwards.
 */
export async function runSubmit(tx: Tx, actor: Actor, input: SubmitInput) {
  const inspection = await lockInspection(tx, input.inspectionId, input.expectedVersion);
  if (inspection.status !== "draft" && inspection.status !== "returned") throw conflict("ALREADY_SUBMITTED", "This week has already been submitted.");
  await pinTemplate(tx, inspection.id, inspection.lab_id);
  const report = await buildWeekReport(tx, actor, inspection.lab_id, inspection.week_ending);
  // What is stored must be what the submitter saw. The version covers results and answers; the token also
  // covers everything else a report is built from (the equipment list, issues, work orders, the checklist version).
  if (report.token !== input.previewToken) {
    throw conflict("PREVIEW_CHANGED", "This week's report changed after you opened the preview. Nothing was submitted. Review the report as it is now, then submit again.");
  }
  if (report.blockers.length > 0) {
    throw new AppError(
      400,
      "NOT_READY",
      `${report.blockers.length} ${report.blockers.length === 1 ? "thing needs" : "things need"} completing before this week can be submitted.`,
      report.blockers.map((gap) => ({ path: `step${gap.step}`, message: gap.message })),
    );
  }
  // Items nobody touched were shown in the preview with their last result, carried over. Store those results in this
  // week now, copied as they were (with the date and person of that check) and marked as carried over automatically.
  const live = new Set((await getWeek(tx as never, actor, inspection.lab_id, inspection.week_ending)).rows.filter((row) => row.current).map((row) => row.item.id));
  const toCarry = report.rows.filter((row) => row.current?.autoCarried && !live.has(row.item.id));
  for (const row of toCarry) {
    const sources = row.current!.groups.map((group) => group.id);
    const copied = await tx.execute(sql`
      insert into observations (inspection_id, item_id, quantity, presence, condition, note, checked_at, checked_by, carried_from, auto_carried, pool_revision)
      select ${inspection.id}, item_id, quantity, presence, condition, note, checked_at, checked_by, id, true, pool_revision
      from observations where id in (${sql.join(sources.map((id) => sql`${id}::uuid`), sql`, `)}) and item_id = ${row.item.id} and superseded_at is null
      order by created_at, id`);
    // The token check above means these are the very results that were previewed; anything else is a fault, not a race.
    if ((copied as unknown as { rowCount: number }).rowCount !== sources.length) throw new Error(`Carrying over ${row.item.tag} copied ${(copied as unknown as { rowCount: number }).rowCount} of ${sources.length} results.`);
  }
  const revision = inspection.revision + 1;
  // The fuller record for the Excel file is gathered now and kept with the report, so it never changes afterwards.
  // It is not shown on the preview, so it is not part of the preview token: a change to it does not refuse a submission.
  const details = await buildReportDetails(tx, inspection.lab_id, report);
  const snapshot = { ...report, details, inspection: { ...report.inspection!, status: "submitted", revision }, blockers: [] };
  await tx.execute(sql`
    insert into report_revisions (inspection_id, revision, snapshot, submitted_by) values (${inspection.id}, ${revision}, ${JSON.stringify(snapshot)}::jsonb, ${actor.id})`);
  await tx.execute(sql`update inspections set status = 'submitted', revision = ${revision}, submitted_by = ${actor.id}, submitted_at = now() where id = ${inspection.id}`);
  await audit(tx, actor, "inspection.submit", "inspection", inspection.id, inspection.lab_id, { revision, availability: report.availability.percent, carriedOver: toCarry.map((row) => row.item.tag) });
  return { inspectionId: inspection.id, revision, status: "submitted" };
}

// ---- inspection.review ------------------------------------------------------

export type ReviewInput = { inspectionId: string; expectedVersion: number; decision: "approved" | "returned"; comment: string | null };
export function parseReview(payload: unknown): ReviewInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.inspectionId)) issues.push({ path: "inspectionId", message: "That inspection no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  if (source.decision !== "approved" && source.decision !== "returned") issues.push({ path: "decision", message: "Choose approve or return for changes." });
  const comment = text(source.comment, 1000);
  if (source.decision === "returned" && !comment) issues.push({ path: "comment", message: "Say what needs changing." });
  if (issues.length) throw validation(issues);
  return { inspectionId: source.inspectionId as string, expectedVersion: source.expectedVersion as number, decision: source.decision as ReviewInput["decision"], comment };
}

/** Approves the submitted revision or returns it with a comment. */
export async function runReview(tx: Tx, actor: Actor, input: ReviewInput) {
  const inspection = await lockInspection(tx, input.inspectionId, input.expectedVersion);
  if (inspection.status !== "submitted") throw conflict("NOT_SUBMITTED", "This week is not waiting for review.");
  await tx.execute(sql`
    update report_revisions set decision = ${input.decision}, reviewer_id = ${actor.id}, reviewed_at = now(), comment = ${input.comment}
    where inspection_id = ${inspection.id} and revision = ${inspection.revision}`);
  await tx.execute(sql`update inspections set status = ${input.decision} where id = ${inspection.id}`);
  await audit(tx, actor, "inspection.review", "inspection", inspection.id, inspection.lab_id, { decision: input.decision, revision: inspection.revision });
  return { inspectionId: inspection.id, revision: inspection.revision, status: input.decision };
}
