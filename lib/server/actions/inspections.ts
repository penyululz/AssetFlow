import { sql } from "drizzle-orm";
import { isDate, isFriday, weekLabel } from "@/lib/domain/weeks";
import type { Actor } from "../auth";
import { checkedOutUnits } from "../movements/checkouts";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { CONDITIONS, onRoster, PRESENCES, rosterMoment, type Condition, type Presence } from "../inspections/inspections";
import { isUuid } from "../query-helpers";

// ---- inspection.open --------------------------------------------------------

export type OpenInput = { labId: string; weekEnding: string };

export function parseOpen(payload: unknown): OpenInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.labId)) issues.push({ path: "labId", message: "Choose a site." });
  if (!isDate(source.weekEnding) || !isFriday(source.weekEnding)) issues.push({ path: "weekEnding", message: "Reporting weeks end on a Friday." });
  if (issues.length) throw validation(issues);
  return { labId: source.labId as string, weekEnding: source.weekEnding as string };
}

/** Starts the week's inspection for a lab, or returns the one that already exists. There is only ever one. */
export async function runOpen(tx: Tx, actor: Actor, input: OpenInput) {
  const lab = rows<{ code: string; archived: boolean }>(await tx.execute(sql`select code, archived_at is not null as archived from labs where id = ${input.labId}`))[0];
  if (!lab || lab.archived) throw validation([{ path: "labId", message: "Choose a site that is in use." }]);
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into inspections (lab_id, week_ending, created_by) values (${input.labId}, ${input.weekEnding}, ${actor.id})
      on conflict (lab_id, week_ending) do nothing returning id`),
  )[0];
  const found = rows<{ id: string; status: string; version: number }>(
    await tx.execute(sql`select id, status, version from inspections where lab_id = ${input.labId} and week_ending = ${input.weekEnding}`),
  )[0]!;
  if (created) {
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      values (${actor.id}, 'inspection.open', 'inspection', ${found.id}, ${input.labId}, ${JSON.stringify({ weekEnding: input.weekEnding })}::jsonb)`);
  }
  return { inspection: { ...found, ref: weekLabel(lab.code, input.weekEnding), weekEnding: input.weekEnding } };
}

// ---- shared: an inspection that can still be edited -------------------------

type InspectionState = { id: string; lab_id: string; status: string };

/**
 * The row is locked for update, not shared: several handlers go on to update the inspection itself,
 * and two transactions that each hold a shared lock and then both try to update would deadlock.
 */
export async function editable(tx: Tx, actor: Actor, id: string): Promise<InspectionState> {
  const inspection = rows<InspectionState>(await tx.execute(sql`select id, lab_id, status from inspections where id = ${id} for update`))[0];
  if (!inspection) throw notFound("That inspection no longer exists.");
  if (inspection.status !== "draft" && inspection.status !== "returned") {
    throw conflict("INSPECTION_LOCKED", "This week has been submitted. It can be changed only if it is returned for changes.");
  }
  return inspection;
}

type InspectedItem = { id: string; quantity: number; tracking: string; poolRevision: number };

/**
 * Locks the item row, so two people recording the same item take turns, and returns the item as it stood
 * on the week's report date. An item belongs to a week's inspection if the lab had it then, whatever has
 * happened to it since; its quantity for that week is the quantity it had then.
 */
async function lockItem(tx: Tx, itemId: string, inspection: InspectionState): Promise<InspectedItem> {
  const locked = rows<{ id: string; pool_revision: number }>(await tx.execute(sql`select id, pool_revision from items where id = ${itemId} for update`))[0];
  const item = locked
    ? rows<InspectedItem>(
        await tx.execute(sql`
          select h.item_id as id, h.quantity, h.tracking from item_state_history h
          where h.item_id = ${itemId} and ${onRoster(inspection.lab_id, rosterMoment(sql`(select week_ending from inspections where id = ${inspection.id})`))}
          order by h.valid_from desc limit 1`),
      )[0]
    : undefined;
  if (!item) throw validation([{ path: "itemId", message: "This item was not part of this site's inspection that week." }]);
  // The unit-count revision as it is now, under the lock: the result recorded next describes this count.
  return { ...item, poolRevision: locked!.pool_revision };
}

/**
 * Every accepted change to a week's results or answers moves the inspection's version on (the row's
 * trigger does the counting). Submitting sends the version that was previewed, so a report cannot be
 * submitted after its content changed without the submitter seeing the change.
 */
export const touchInspection = (tx: Tx, inspectionId: string) => tx.execute(sql`update inspections set updated_at = now() where id = ${inspectionId}`);

// ---- inspection.observe -----------------------------------------------------

type GroupInput = { quantity: number; presence: Presence; condition: Condition; note: string | null };
export type ObserveInput = { inspectionId: string; itemId: string; expectedRevision: number; groups: GroupInput[] };
const isRevision = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const OUT_OF_DATE = "The page is out of date. Reload and try again.";

/**
 * Refuses a change made from a screen that had not seen the latest result for this item.
 * The revision is the number of results recorded for the item this week; it only ever grows.
 */
async function requireRevision(tx: Tx, inspectionId: string, itemId: string, expected: number) {
  const now = rows<{ revision: number }>(await tx.execute(sql`select count(*)::int as revision from observations where inspection_id = ${inspectionId} and item_id = ${itemId}`))[0]!;
  if (now.revision !== expected) {
    throw conflict("VERSION_CONFLICT", "Someone else recorded this item after you opened it. Their result is kept. Look at it, then record yours again if it still needs changing.", [
      { path: "itemId", message: "Recorded by someone else since you opened it." },
    ]);
  }
  return now.revision;
}

export function parseObserve(payload: unknown): ObserveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.inspectionId)) issues.push({ path: "inspectionId", message: "That inspection no longer exists." });
  if (!isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose an item." });
  if (!isRevision(source.expectedRevision)) issues.push({ path: "expectedRevision", message: OUT_OF_DATE });
  const list = Array.isArray(source.groups) ? source.groups : [];
  if (list.length < 1 || list.length > 20) issues.push({ path: "groups", message: "Record at least one result for this item." });
  const groups = list.map((entry, row) => {
    const g = (entry ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(g.quantity) || (g.quantity as number) < 1) issues.push({ path: "quantity", message: "Enter a whole number of 1 or more.", row });
    if (!PRESENCES.includes(g.presence as Presence)) issues.push({ path: "presence", message: "Choose whether it is present, missing, on loan or away for repair.", row });
    if (!CONDITIONS.includes(g.condition as Condition)) issues.push({ path: "condition", message: "Choose its condition.", row });
    else if (g.presence === "missing" && g.condition !== "not_tested") {
      issues.push({ path: "condition", message: "A missing unit cannot be tested. Choose Not tested.", row });
    }
    const note = typeof g.note === "string" ? g.note.trim().replace(/\s+/g, " ").slice(0, 500) || null : null;
    return { quantity: Number(g.quantity), presence: g.presence as Presence, condition: g.condition as Condition, note };
  });
  if (issues.length) throw validation(issues);
  return { inspectionId: source.inspectionId as string, itemId: source.itemId as string, expectedRevision: source.expectedRevision as number, groups };
}

async function replaceObservations(tx: Tx, actor: Actor, inspection: InspectionState, itemId: string, poolRevision: number, groups: (GroupInput & { carriedFrom?: string })[]) {
  await tx.execute(sql`update observations set superseded_at = now() where inspection_id = ${inspection.id} and item_id = ${itemId} and superseded_at is null`);
  for (const g of groups) {
    await tx.execute(sql`
      insert into observations (inspection_id, item_id, quantity, presence, condition, note, checked_by, carried_from, pool_revision)
      values (${inspection.id}, ${itemId}, ${g.quantity}, ${g.presence}, ${g.condition}, ${g.note}, ${actor.id}, ${g.carriedFrom ?? null}, ${poolRevision})`);
  }
}

/** Records what was seen for one item this week. Groups must not overlap: together they cannot exceed the item's quantity. */
export async function runObserve(tx: Tx, actor: Actor, input: ObserveInput) {
  const inspection = await editable(tx, actor, input.inspectionId);
  const item = await lockItem(tx, input.itemId, inspection);
  await requireRevision(tx, inspection.id, item.id, input.expectedRevision);
  const total = input.groups.reduce((sum, g) => sum + g.quantity, 0);
  if (item.tracking === "individual" && (input.groups.length !== 1 || total !== 1)) {
    throw validation([{ path: "groups", message: "This is one individual asset: record one result for it." }]);
  }
  if (total > item.quantity) {
    throw validation([{ path: "quantity", message: `These groups add up to ${total}, but there are only ${item.quantity}.` }]);
  }
  await replaceObservations(tx, actor, inspection, item.id, item.poolRevision, input.groups);
  await touchInspection(tx, inspection.id);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'inspection.observe', 'item', ${item.id}, ${inspection.lab_id}, ${JSON.stringify({ inspectionId: inspection.id, groups: input.groups })}::jsonb)`);
  return { inspectionId: inspection.id, itemId: item.id, checkedUnits: total, uncheckedQuantity: item.quantity - total, revision: input.expectedRevision + input.groups.length };
}

// ---- inspection.confirmUnchanged --------------------------------------------

/**
 * `sourceObservationIds` are the ids of the earlier result exactly as it was shown to the person who is
 * confirming it. What gets copied is that result and no other.
 */
export type ConfirmInput = { inspectionId: string; items: { itemId: string; expectedRevision: number; sourceObservationIds: string[] }[] };

export function parseConfirm(payload: unknown): ConfirmInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.inspectionId)) issues.push({ path: "inspectionId", message: "That inspection no longer exists." });
  const list = (Array.isArray(source.items) ? source.items : []) as Record<string, unknown>[];
  if (list.length < 1 || list.length > 500 || !list.every((entry) => entry && isUuid(entry.itemId))) {
    issues.push({ path: "itemIds", message: "Choose the items you checked and found unchanged." });
  } else if (!list.every((entry) => isRevision(entry.expectedRevision))) {
    issues.push({ path: "expectedRevision", message: OUT_OF_DATE });
  } else if (!list.every((entry) => Array.isArray(entry.sourceObservationIds) && entry.sourceObservationIds.length <= 20 && entry.sourceObservationIds.every(isUuid) && new Set(entry.sourceObservationIds).size === entry.sourceObservationIds.length)) {
    issues.push({ path: "sourceObservationIds", message: OUT_OF_DATE });
  }
  if (issues.length) throw validation(issues);
  // One entry per item, in a fixed order, so two people confirming overlapping lists lock items in the same order.
  const items = [...new Map(list.map((entry) => [entry.itemId as string, { itemId: entry.itemId as string, expectedRevision: entry.expectedRevision as number, sourceObservationIds: [...(entry.sourceObservationIds as string[])].sort() }])).values()];
  return { inspectionId: source.inspectionId as string, items: items.sort((a, b) => a.itemId.localeCompare(b.itemId)) };
}

/**
 * "I looked, and it is as it was." Copies the last complete result into this week as a check made now.
 * Refused for items that have no earlier result, or whose earlier result does not account for every unit.
 * Also refused, naming the items, when an assessment is newer than the earlier result (confirming would quietly
 * undo it) or when the number checked out is no longer the number the result records On loan.
 */
export async function runConfirm(tx: Tx, actor: Actor, input: ConfirmInput) {
  const inspection = await editable(tx, actor, input.inspectionId);
  const week = rows<{ week_ending: string }>(await tx.execute(sql`select to_char(week_ending, 'YYYY-MM-DD') as week_ending from inspections where id = ${inspection.id}`))[0]!;
  const confirmed: string[] = [];
  const overtaken: string[] = [];
  const loanChanged: string[] = [];
  for (const { itemId, expectedRevision, sourceObservationIds } of input.items) {
    const item = await lockItem(tx, itemId, inspection);
    await requireRevision(tx, inspection.id, itemId, expectedRevision);
    const previous = rows<GroupInput & { id: string }>(
      await tx.execute(sql`
        select o.id, o.quantity, o.presence, o.condition, o.note from observations o join inspections ins on ins.id = o.inspection_id
        where o.item_id = ${itemId} and o.superseded_at is null and ins.week_ending = (
          select max(i2.week_ending) from observations o2 join inspections i2 on i2.id = o2.inspection_id
          where o2.item_id = ${itemId} and o2.superseded_at is null and i2.week_ending < ${week.week_ending})
        order by o.created_at, o.id`),
    );
    if (previous.length === 0 || previous.reduce((sum, g) => sum + g.quantity, 0) !== item.quantity) {
      throw conflict("NOTHING_TO_CONFIRM", "There is no complete earlier result for this item to confirm. Record what you see instead.", [
        { path: "itemIds", message: "No complete earlier result to confirm." },
      ]);
    }
    // The earlier result must be the very one that was on the screen. If someone corrected that week in
    // the meantime, or a different earlier week now applies, the person has not seen what would be copied.
    if (JSON.stringify(previous.map((g) => g.id).sort()) !== JSON.stringify(sourceObservationIds)) {
      throw conflict("SOURCE_CHANGED", "The earlier result changed after you opened this page. Nothing was confirmed. Look at it again before confirming.", [
        { path: "itemIds", message: "The earlier result changed." },
      ]);
    }
    const facts = rows<{ tag: string; newer: boolean }>(
      await tx.execute(sql`
        select i.tag, exists (select 1 from assessments a where a.item_id = i.id and a.superseded_at is null
          and a.assessed_at > (select max(o.checked_at) from observations o where o.id in (${sql.join(previous.map((g) => sql`${g.id}::uuid`), sql`, `)}))) as newer
        from items i where i.id = ${itemId}`),
    )[0]!;
    if (facts.newer) {
      overtaken.push(facts.tag);
      continue;
    }
    if (previous.filter((g) => g.presence === "loaned").reduce((sum, g) => sum + g.quantity, 0) !== (await checkedOutUnits(tx, itemId))) {
      loanChanged.push(facts.tag);
      continue;
    }
    await replaceObservations(tx, actor, inspection, itemId, item.poolRevision, previous.map((g) => ({ ...g, carriedFrom: g.id })));
    confirmed.push(itemId);
  }
  // Nothing is confirmed unless everything asked for can be: the whole request is refused, naming the items.
  if (overtaken.length) {
    throw conflict("NEWER_ASSESSMENT", `${overtaken.join(", ")}: An assessment is newer than last week's result. Record what you find now.`, [
      { path: "itemIds", message: "An assessment is newer than last week's result." },
    ]);
  }
  if (loanChanged.length) {
    throw conflict("LOAN_CHANGED", `${loanChanged.join(", ")}: The number checked out has changed since this result. Record what you find now.`, [
      { path: "itemIds", message: "The number checked out has changed." },
    ]);
  }
  await touchInspection(tx, inspection.id);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'inspection.confirmUnchanged', 'inspection', ${inspection.id}, ${inspection.lab_id}, ${JSON.stringify({ items: confirmed.length })}::jsonb)`);
  return { inspectionId: inspection.id, confirmed };
}