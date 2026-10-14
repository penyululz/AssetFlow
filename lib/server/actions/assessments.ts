/** Recording and amending dated assessments. */
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { requireLabWrite } from "../access";
import { readAssessment } from "../assessments";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { AppError, conflict, notFound, validation, type Issue as FieldIssue } from "../errors";
import { exclusive, optionsOf, type Option } from "./issues";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const optional = (value: unknown) => (isUuid(value) ? value : null);
const blank = (value: unknown) => value == null || value === "";
const text = (value: unknown, max: number) => (typeof value === "string" ? tidyName(value).slice(0, max) || null : null);

type GroupInput = { quantity: number; functionalConditionId: string | null; physicalConditionId: string | null; note: string | null };
export type AssessmentInput = {
  itemId: string;
  inspectionId: string | null;
  /** An instant (ISO 8601). Null means now. */
  assessedAt: string | null;
  scope: string | null;
  notes: string | null;
  recommendationId: string | null;
  groups: GroupInput[];
  actionIds: string[];
  issueTypes: { id: string; evidence: "suspected" | "confirmed" | null }[];
};

function parseBody(source: Record<string, unknown>, issues: FieldIssue[]): Omit<AssessmentInput, "itemId"> {
  const list = Array.isArray(source.groups) ? source.groups : [];
  if (list.length < 1 || list.length > 20) issues.push({ path: "groups", message: "Record at least one group of units." });
  const groups = list.map((entry, row): GroupInput => {
    const group = (entry ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(group.quantity) || (group.quantity as number) < 1) issues.push({ path: "quantity", message: "Enter a whole number of 1 or more.", row });
    if (!blank(group.functionalConditionId) && !isUuid(group.functionalConditionId)) issues.push({ path: "functionalConditionId", message: "Choose a condition from the list.", row });
    if (!blank(group.physicalConditionId) && !isUuid(group.physicalConditionId)) issues.push({ path: "physicalConditionId", message: "Choose a physical condition from the list.", row });
    return { quantity: Number(group.quantity), functionalConditionId: optional(group.functionalConditionId), physicalConditionId: optional(group.physicalConditionId), note: text(group.note, 500) };
  });
  const actions = Array.isArray(source.actionIds) && source.actionIds.every(isUuid) ? [...new Set(source.actionIds as string[])] : null;
  if (source.actionIds != null && !actions) issues.push({ path: "actionIds", message: "Choose actions from the list." });
  const typeList = Array.isArray(source.issueTypes) ? (source.issueTypes as Record<string, unknown>[]) : [];
  if (source.issueTypes != null && (!Array.isArray(source.issueTypes) || !typeList.every((entry) => entry && isUuid(entry.id) && (blank(entry.evidence) || entry.evidence === "suspected" || entry.evidence === "confirmed")))) {
    issues.push({ path: "issueTypes", message: "Choose issue types from the list, each suspected or confirmed." });
  }
  if (!blank(source.recommendationId) && !isUuid(source.recommendationId)) issues.push({ path: "recommendationId", message: "Choose a recommendation from the list." });
  if (!blank(source.inspectionId) && !isUuid(source.inspectionId)) issues.push({ path: "inspectionId", message: "That weekly inspection no longer exists." });
  let assessedAt: string | null = null;
  if (!blank(source.assessedAt)) {
    const at = typeof source.assessedAt === "string" ? new Date(source.assessedAt) : new Date(Number.NaN);
    if (Number.isNaN(at.getTime())) issues.push({ path: "assessedAt", message: "Enter the date and time of the assessment." });
    else if (at.getTime() > Date.now() + 5 * 60_000) issues.push({ path: "assessedAt", message: "The assessment cannot be dated in the future." });
    else assessedAt = at.toISOString();
  }
  return {
    inspectionId: optional(source.inspectionId),
    assessedAt,
    scope: text(source.scope, 500),
    notes: text(source.notes, 2000),
    recommendationId: optional(source.recommendationId),
    groups,
    actionIds: actions ?? [],
    issueTypes: [...new Map(typeList.filter((entry) => entry && isUuid(entry.id)).map((entry) => [entry.id as string, { id: entry.id as string, evidence: (entry.evidence === "suspected" || entry.evidence === "confirmed" ? entry.evidence : null) as "suspected" | "confirmed" | null }])).values()],
  };
}

export function parseAssessmentCreate(payload: unknown): AssessmentInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose the item that was assessed." });
  const body = parseBody(source, issues);
  if (issues.length) throw validation(issues);
  return { itemId: source.itemId as string, ...body };
}

export type AmendInput = Omit<AssessmentInput, "itemId" | "inspectionId"> & { id: string; reason: string };
export function parseAssessmentAmend(payload: unknown): AmendInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That assessment no longer exists." });
  const reason = text(source.reason, 500);
  if (!reason) issues.push({ path: "reason", message: "Say why the assessment is being amended." });
  const { inspectionId: _inspectionId, ...body } = parseBody(source, issues);
  if (issues.length) throw validation(issues);
  return { id: source.id as string, reason: reason!, ...body };
}

type Item = { id: string; lab_id: string; quantity: number; tracking: string; kind: string; pool_revision: number; version: number };

/** Checks the findings against the item and the reference lists, and returns the chosen options with their labels. */
async function check(tx: Tx, item: Item, input: Omit<AssessmentInput, "itemId" | "inspectionId">, alreadyOn: string[]) {
  const issues: FieldIssue[] = [];
  const total = input.groups.reduce((sum, group) => sum + group.quantity, 0);
  if (item.tracking === "individual" && (input.groups.length !== 1 || total !== 1)) issues.push({ path: "groups", message: "This is one individual asset: record one assessment for it." });
  else if (total > item.quantity) issues.push({ path: "quantity", message: `These groups add up to ${total}, but there are only ${item.quantity}.` });
  if (issues.length) throw validation(issues);

  const functional = await optionsOf(tx, "functional_condition", [...new Set(input.groups.map((group) => group.functionalConditionId).filter(isUuid))], "functionalConditionId", alreadyOn);
  const physical = await optionsOf(tx, "physical_condition", [...new Set(input.groups.map((group) => group.physicalConditionId).filter(isUuid))], "physicalConditionId", alreadyOn);
  const actions = await optionsOf(tx, "required_actions", input.actionIds, "actionIds", alreadyOn);
  const types = await optionsOf(tx, "issue_types", input.issueTypes.map((entry) => entry.id), "issueTypes", alreadyOn);
  const recommendation = input.recommendationId ? await optionsOf(tx, "recommendation", [input.recommendationId], "recommendationId", alreadyOn) : [];
  // The server refuses contradictory combinations whatever the screen did.
  exclusive(actions, "required_actions.no_action_needed", "actionIds");
  exclusive(types, "issue_types.no_issue", "issueTypes");

  // Nothing is ever filled in by default, so an assessment that records nothing is refused rather than read as "all fine".
  if (functional.length + physical.length + actions.length + types.length + recommendation.length === 0) {
    throw validation([{ path: "groups", message: "Record at least one finding: a condition, an action, an issue type or a recommendation." }]);
  }
  if (physical.some((option) => option.seed_key === "physical_condition.beyond_repair") && !input.notes) {
    throw validation([{ path: "notes", message: "Beyond Repair needs the evidence it is based on. Say what was found." }]);
  }
  const chosen: Option[] = [...functional, ...physical, ...actions, ...types, ...recommendation];
  return { labels: Object.fromEntries(chosen.map((option) => [option.id, option.label])) };
}

/**
 * `stamp` says which pool of units the findings are about: how many units the record held, and which pool
 * revision that was. A correction of an old assessment keeps the old stamp; only an assessment of the units
 * as they are now gets today's. A null revision means it is not known which pool this was, and such an
 * assessment never establishes availability.
 */
type Stamp = { quantity: number | null; poolRevision: number | null };
async function insertRevision(tx: Tx, actor: Actor, item: Item, input: Omit<AssessmentInput, "itemId">, labels: Record<string, string>, chain: { chainId: string; number: number; revision: number; reason: string } | null, stamp: Stamp) {
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into assessments (id, chain_id, number, revision, item_id, inspection_id, assessed_at, assessor_id, scope, notes, recommendation_id, labels, amend_reason, assessed_quantity, pool_revision)
      select n.id, ${chain ? sql`${chain.chainId}::uuid` : sql`n.id`}, ${chain ? sql`${chain.number}` : sql`nextval('assessments_number_seq')`}, ${chain?.revision ?? 1},
        ${item.id}, ${input.inspectionId}, ${input.assessedAt ? sql`${input.assessedAt}::timestamptz` : sql`clock_timestamp()`}, ${actor.id}, ${input.scope}, ${input.notes},
        ${input.recommendationId}, ${JSON.stringify(labels)}::jsonb, ${chain?.reason ?? null}, ${stamp.quantity}, ${stamp.poolRevision}
      from (select gen_random_uuid() as id) n returning id`),
  )[0]!;
  let order = 0;
  for (const group of input.groups) {
    await tx.execute(sql`
      insert into assessment_groups (assessment_id, quantity, functional_condition_id, physical_condition_id, note, sort_order)
      values (${created.id}, ${group.quantity}, ${group.functionalConditionId}, ${group.physicalConditionId}, ${group.note}, ${order++})`);
  }
  for (const id of input.actionIds) await tx.execute(sql`insert into assessment_findings (assessment_id, option_id) values (${created.id}, ${id})`);
  for (const type of input.issueTypes) await tx.execute(sql`insert into assessment_findings (assessment_id, option_id, evidence) values (${created.id}, ${type.id}, ${type.evidence})`);
  return created.id;
}

async function lockItem(tx: Tx, actor: Actor, itemId: string): Promise<Item> {
  const item = rows<Item & { usable: boolean }>(
    await tx.execute(sql`select id, lab_id, quantity, tracking, kind, pool_revision, version, (archived_at is null and lifecycle = 'active') as usable from items where id = ${itemId} for update`),
  )[0];
  if (!item) throw notFound("That item no longer exists.");
  await requireLabWrite(tx, actor, item.lab_id);
  // Physical and functional condition mean something for equipment and tools. They are not invented for supplies.
  if (item.kind === "supply") throw validation([{ path: "itemId", message: "Supplies are counted, not assessed. Record a stock movement instead." }]);
  if (!item.usable) throw validation([{ path: "itemId", message: "This item is archived or no longer in service, so it cannot be assessed." }]);
  return item;
}

const audit = (tx: Tx, actor: Actor, action: string, id: string, labId: string, detail: Record<string, unknown>) =>
  tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, 'assessment', ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);

export async function runAssessmentCreate(tx: Tx, actor: Actor, input: AssessmentInput) {
  // Locks are always taken in the same order: the week (if one is linked), then the item, then the assessment.
  // Inspection writes take the week and then the item, so taking them the other way round here could deadlock.
  if (input.inspectionId) await tx.execute(sql`select id from inspections where id = ${input.inspectionId} for no key update`);
  const item = await lockItem(tx, actor, input.itemId);
  if (input.inspectionId) {
    const week = rows<{ lab_id: string }>(await tx.execute(sql`select lab_id from inspections where id = ${input.inspectionId}`))[0];
    if (!week || week.lab_id !== item.lab_id) throw validation([{ path: "inspectionId", message: "That weekly inspection is not for this item's site." }]);
  }
  // An assessment dated in the past is evidence about the units the record held then, not the ones it holds now.
  let stamp: Stamp = { quantity: item.quantity, poolRevision: item.pool_revision };
  if (input.assessedAt) {
    const then = rows<{ quantity: number; current: boolean; assumed: boolean }>(
      await tx.execute(sql`
        select h.quantity, (h.valid_to is null) as current, (h.assumed and ${input.assessedAt}::timestamptz < h.recorded_at) as assumed
        from item_state_history h where h.item_id = ${item.id} and h.valid_from <= ${input.assessedAt}::timestamptz and (h.valid_to is null or ${input.assessedAt}::timestamptz < h.valid_to)
        order by h.valid_from desc limit 1`),
    )[0];
    if (!then) throw validation([{ path: "assessedAt", message: "This item was not registered at that time, so it cannot have been assessed then." }]);
    // Still the same state as then: it is today's pool. Otherwise the pool has changed since, and which units
    // these findings were about can no longer be tied to today's units.
    if (!then.current) stamp = { quantity: then.quantity, poolRevision: null };
  }
  const { labels } = await check(tx, { ...item, quantity: stamp.quantity ?? item.quantity }, input, []);
  const id = await insertRevision(tx, actor, item, input, labels, null, stamp);
  await audit(tx, actor, "assessment.create", id, item.lab_id, { itemId: item.id, groups: input.groups.length });
  return { assessment: await readAssessment(tx, id) };
}

/**
 * Corrects an assessment by adding a new revision. The earlier revision stays exactly as it was, marked as
 * superseded; only the current revision can be amended, so two people amending at once cannot both succeed.
 */
export async function runAssessmentAmend(tx: Tx, actor: Actor, input: AmendInput) {
  // Which item and week the assessment belongs to never changes, so that is read without a lock; then the
  // locks are taken in the fixed order (week, item, assessment) and the assessment is read again under them.
  const pointer = rows<{ item_id: string; inspection_id: string | null }>(await tx.execute(sql`select item_id, inspection_id from assessments where id = ${input.id}`))[0];
  if (!pointer) throw notFound("That assessment no longer exists.");
  if (pointer.inspection_id) await tx.execute(sql`select id from inspections where id = ${pointer.inspection_id} for no key update`);
  const item = await lockItem(tx, actor, pointer.item_id);
  // "No key update": other writers of this assessment wait, but a work order that merely points at it does not conflict.
  const previous = rows<{ id: string; chain_id: string; number: number; revision: number; item_id: string; inspection_id: string | null; superseded: boolean; assessed_at: string; assessed_quantity: number | null; pool_revision: number | null }>(
    await tx.execute(sql`
      select id, chain_id, number, revision, item_id, inspection_id, superseded_at is not null as superseded, assessed_quantity, pool_revision,
        to_char(assessed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as assessed_at
      from assessments where id = ${input.id} for no key update`),
  )[0]!;
  if (previous.superseded) throw conflict("VERSION_CONFLICT", "Someone else has already amended this assessment. Review the latest revision before amending again.");
  const alreadyOn = rows<{ id: string }>(
    await tx.execute(sql`
      select option_id as id from assessment_findings where assessment_id = ${previous.id}
      union select functional_condition_id from assessment_groups where assessment_id = ${previous.id} and functional_condition_id is not null
      union select physical_condition_id from assessment_groups where assessment_id = ${previous.id} and physical_condition_id is not null
      union select recommendation_id from assessments where id = ${previous.id} and recommendation_id is not null`),
  ).map((entry) => entry.id);
  // An amendment corrects what was recorded about the units that were assessed. Its groups are checked against
  // the number of units there were then, and it keeps that stamp: correcting a note must not make old evidence
  // look like an assessment of today's units.
  const { labels } = await check(tx, { ...item, quantity: previous.assessed_quantity ?? item.quantity }, input, alreadyOn);
  await tx.execute(sql`update assessments set superseded_at = now() where id = ${previous.id}`);
  const id = await insertRevision(
    tx, actor, item,
    // An amendment corrects what was recorded; unless a new time is given, it is still an assessment of the same moment.
    { ...input, inspectionId: previous.inspection_id, assessedAt: input.assessedAt ?? previous.assessed_at },
    labels,
    { chainId: previous.chain_id, number: previous.number, revision: previous.revision + 1, reason: input.reason },
    { quantity: previous.assessed_quantity, poolRevision: previous.pool_revision },
  );
  await audit(tx, actor, "assessment.amend", id, item.lab_id, { itemId: item.id, previous: previous.id, revision: previous.revision + 1, reason: input.reason });
  return { assessment: await readAssessment(tx, id) };
}
// ---- evidence: photos and documents attached to an assessment ----------------

const MAX_ATTACHMENTS = 12;
export type AttachInput = { assessmentId: string; fileId: string; caption: string | null };
export function parseAssessmentAttach(payload: unknown): AttachInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.assessmentId)) issues.push({ path: "assessmentId", message: "That assessment no longer exists." });
  if (!isUuid(source.fileId)) issues.push({ path: "fileId", message: "Choose a photo or a PDF to attach." });
  if (issues.length) throw validation(issues);
  return { assessmentId: source.assessmentId as string, fileId: source.fileId as string, caption: text(source.caption, 200) };
}

/** The current revision of the chain an assessment belongs to. Attachments are shown on it. */
async function currentOf(tx: Tx, chainId: string) {
  const current = rows<{ id: string }>(await tx.execute(sql`select id from assessments where chain_id = ${chainId} and superseded_at is null`))[0]!;
  return readAssessment(tx, current.id);
}

/**
 * Attaches a file that has already been uploaded. Evidence can be added to an assessment at any time
 * without amending it: the findings do not change, and who added what and when is recorded.
 */
export async function runAssessmentAttach(tx: Tx, actor: Actor, input: AttachInput) {
  const pointer = rows<{ item_id: string; chain_id: string }>(await tx.execute(sql`select item_id, chain_id from assessments where id = ${input.assessmentId}`))[0];
  if (!pointer) throw notFound("That assessment no longer exists.");
  // The item is locked, as for every assessment write, so the lab cannot change under the permission check.
  const item = rows<{ lab_id: string }>(await tx.execute(sql`select lab_id from items where id = ${pointer.item_id} for update`))[0]!;
  await requireLabWrite(tx, actor, item.lab_id);
  const file = rows<{ purpose: string; created_by: string }>(await tx.execute(sql`select purpose, created_by from files where id = ${input.fileId}`))[0];
  // Only a file this person uploaded as evidence: a file ID learnt some other way cannot be attached.
  if (!file || file.purpose !== "assessment" || file.created_by !== actor.id) throw validation([{ path: "fileId", message: "Choose a photo or a PDF to attach." }]);
  const on = rows<{ file_id: string }>(await tx.execute(sql`select file_id from assessment_attachments where chain_id = ${pointer.chain_id} and removed_at is null for update`));
  if (on.some((entry) => entry.file_id === input.fileId)) throw validation([{ path: "fileId", message: "That file is already attached to this assessment." }]);
  if (on.length >= MAX_ATTACHMENTS) throw validation([{ path: "fileId", message: `An assessment can have up to ${MAX_ATTACHMENTS} attachments.` }]);
  const created = rows<{ id: string }>(
    await tx.execute(sql`insert into assessment_attachments (chain_id, assessment_id, file_id, caption, added_by) values (${pointer.chain_id}, ${input.assessmentId}, ${input.fileId}, ${input.caption}, ${actor.id}) returning id`),
  )[0]!;
  await audit(tx, actor, "assessment.attach", input.assessmentId, item.lab_id, { attachmentId: created.id, fileId: input.fileId });
  // The item's page is told that something about it changed.
  await tx.execute(sql`insert into changes (lab_id, entity, entity_id) values (${item.lab_id}, 'item', ${pointer.item_id})`);
  return { assessment: await currentOf(tx, pointer.chain_id) };
}

export type DetachInput = { id: string; reason: string };
export function parseAssessmentDetach(payload: unknown): DetachInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const reason = text(source.reason, 300);
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That attachment no longer exists." });
  if (!reason) issues.push({ path: "reason", message: "Say why it is being removed." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, reason: reason! };
}

/** Takes an attachment off an assessment. The file and the record that it was attached are kept; it is only no longer shown. */
export async function runAssessmentDetach(tx: Tx, actor: Actor, input: DetachInput) {
  const pointer = rows<{ chain_id: string; assessment_id: string; item_id: string }>(
    await tx.execute(sql`select x.chain_id, x.assessment_id, a.item_id from assessment_attachments x join assessments a on a.id = x.assessment_id where x.id = ${input.id}`),
  )[0];
  if (!pointer) throw notFound("That attachment no longer exists.");
  const item = rows<{ lab_id: string }>(await tx.execute(sql`select lab_id from items where id = ${pointer.item_id} for update`))[0]!;
  await requireLabWrite(tx, actor, item.lab_id);
  const changed = rows(await tx.execute(sql`update assessment_attachments set removed_at = now(), removed_by = ${actor.id}, remove_reason = ${input.reason} where id = ${input.id} and removed_at is null returning id`));
  if (changed.length === 0) throw conflict("ALREADY_REMOVED", "That attachment has already been removed.");
  await audit(tx, actor, "assessment.detach", pointer.assessment_id, item.lab_id, { attachmentId: input.id, reason: input.reason });
  await tx.execute(sql`insert into changes (lab_id, entity, entity_id) values (${item.lab_id}, 'item', ${pointer.item_id})`);
  return { assessment: await currentOf(tx, pointer.chain_id) };
}

// ---- the same finding for many items at once ---------------------------------

const MAX_BULK = 200;
/** Each item with the version and the number of units that were on the screen when the person confirmed. */
type Reviewed = { id: string; expectedVersion: number; expectedQuantity: number };
export type BulkInput = Omit<AssessmentInput, "itemId" | "inspectionId" | "groups" | "assessedAt"> & { items: Reviewed[]; functionalConditionId: string | null; physicalConditionId: string | null };
export function parseAssessmentBulk(payload: unknown): BulkInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const list = Array.isArray(source.items) ? (source.items as Record<string, unknown>[]) : [];
  const valid = list.every((entry) => entry && isUuid(entry.id) && Number.isInteger(entry.expectedVersion) && Number.isInteger(entry.expectedQuantity) && (entry.expectedQuantity as number) >= 1);
  const items = valid ? list.map((entry) => ({ id: entry.id as string, expectedVersion: entry.expectedVersion as number, expectedQuantity: entry.expectedQuantity as number })) : [];
  if (items.length === 0) issues.push({ path: "itemIds", message: valid ? "Choose the items that were assessed." : "The page is out of date. Reload and choose the items again." });
  if (new Set(items.map((entry) => entry.id)).size !== items.length) issues.push({ path: "itemIds", message: "An item is listed twice." });
  if (items.length > MAX_BULK) issues.push({ path: "itemIds", message: `Assess ${MAX_BULK} items or fewer at a time.` });
  // The shared parser is given one placeholder group; each item gets its own group of all its units below.
  const { groups: _groups, inspectionId: _inspectionId, assessedAt: _assessedAt, ...body } = parseBody({ ...source, groups: [{ quantity: 1, functionalConditionId: source.functionalConditionId, physicalConditionId: source.physicalConditionId }], inspectionId: null, assessedAt: null }, issues);
  if (issues.length) throw validation(issues);
  return { ...body, items, functionalConditionId: optional(source.functionalConditionId), physicalConditionId: optional(source.physicalConditionId) };
}

/**
 * Records one assessment for each chosen item, all saying the same thing: every unit of the item was found
 * in the stated condition, now. It is for a walk-round where a whole shelf was checked and found alike.
 * All of them are saved, or none: if any one item cannot be assessed this way, nothing is recorded and the
 * item is named. An item whose units differ from each other is assessed on its own page instead.
 */
export async function runAssessmentBulk(tx: Tx, actor: Actor, input: BulkInput) {
  const made: string[] = [];
  // Items are locked in a fixed order, so two people assessing overlapping selections cannot deadlock.
  for (const entry of [...input.items].sort((a, b) => a.id.localeCompare(b.id))) {
    const itemId = entry.id;
    const tag = rows<{ tag: string }>(await tx.execute(sql`select tag from items where id = ${itemId}`))[0]?.tag ?? "one of the items";
    try {
      const item = await lockItem(tx, actor, itemId);
      // The finding is recorded for the units the person had in front of them, not for whatever the record holds by now.
      if (item.version !== entry.expectedVersion || item.quantity !== entry.expectedQuantity) {
        throw conflict("VERSION_CONFLICT", item.quantity !== entry.expectedQuantity ? `it now holds ${item.quantity} units, not the ${entry.expectedQuantity} you reviewed. Review the selection again.` : "it has changed since you chose it. Review the selection again.");
      }
      const one = { ...input, inspectionId: null, assessedAt: null, groups: [{ quantity: item.quantity, functionalConditionId: input.functionalConditionId, physicalConditionId: input.physicalConditionId, note: null }] };
      const { labels } = await check(tx, item, one, []);
      const id = await insertRevision(tx, actor, item, one, labels, null, { quantity: item.quantity, poolRevision: item.pool_revision });
      await audit(tx, actor, "assessment.create", id, item.lab_id, { itemId: item.id, groups: 1, bulk: input.items.length });
      made.push(id);
    } catch (error) {
      if (error instanceof AppError) {
        const message = `${tag}: ${error.issues[0]?.message ?? error.message} Nothing was recorded for any of the items.`;
        throw new AppError(error.status, error.code, message, [{ path: error.issues[0]?.path ?? "itemIds", message }]);
      }
      throw error;
    }
  }
  return { assessed: made.length, assessmentIds: made };
}