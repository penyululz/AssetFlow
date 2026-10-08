/** Recording and amending dated assessments. */
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { requireLabWrite } from "../access";
import { readAssessment } from "../assessments";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue as FieldIssue } from "../errors";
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

type Item = { id: string; lab_id: string; quantity: number; tracking: string; kind: string; pool_revision: number };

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
        ${item.id}, ${input.inspectionId}, ${input.assessedAt ? sql`${input.assessedAt}::timestamptz` : sql`now()`}, ${actor.id}, ${input.scope}, ${input.notes},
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
    await tx.execute(sql`select id, lab_id, quantity, tracking, kind, pool_revision, (archived_at is null and lifecycle = 'active') as usable from items where id = ${itemId} for update`),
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
    if (!week || week.lab_id !== item.lab_id) throw validation([{ path: "inspectionId", message: "That weekly inspection is not for this item's lab." }]);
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