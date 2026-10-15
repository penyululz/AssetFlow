import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { TAG_PREFIX } from "@/lib/domain/tag-prefixes";
import { requireAdministrator } from "../access";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { getOption, PARENT_FIELD, type RefOption } from "../reference";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const clean = (value: unknown, max: number) => (typeof value === "string" ? tidyName(value).slice(0, max) : "");

/** A parent must be an active choice in the field one level up; fields without a hierarchy take no parent. */
async function checkParent(tx: Tx, field: string, parentId: string | null) {
  const expected = PARENT_FIELD[field];
  if (!expected) {
    if (parentId) throw validation([{ path: "parentId", message: "This kind of choice does not sit under another." }]);
    return;
  }
  const noun = expected === "product_group" ? "product group" : "category";
  if (!parentId) throw validation([{ path: "parentId", message: `Choose the ${noun} it belongs to.` }]);
  const parent = rows<{ field: string }>(await tx.execute(sql`select field from ref_options where id = ${parentId}`))[0];
  if (!parent || parent.field !== expected) throw validation([{ path: "parentId", message: `Choose a ${noun} from the list.` }]);
}

async function checkDuplicate(tx: Tx, field: string, parentId: string | null, label: string, exceptId: string | null) {
  const taken = rows(
    await tx.execute(sql`
      select 1 from ref_options where field = ${field} and parent_id is not distinct from ${parentId} and lower(label) = lower(${label})
        and id is distinct from ${exceptId}`),
  ).length;
  if (taken) throw conflict("DUPLICATE_OPTION", `${label} already exists here.`, [{ path: "label", message: `${label} already exists here.` }]);
}

/** A tag prefix as typed: blank clears it, letters are taken in capitals. Undefined when it was not sent. */
function parsePrefix(value: unknown, issues: Issue[]): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const prefix = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (prefix === "") return null;
  if (!TAG_PREFIX.test(prefix)) issues.push({ path: "tagPrefix", message: "Use 2 to 5 letters or digits, starting with a letter, such as PC or LP." });
  return prefix;
}

function checkPrefixField(field: string, prefix: string | null | undefined) {
  if (prefix && field !== "product_type") throw validation([{ path: "tagPrefix", message: "Only product types have a tag prefix." }]);
}

const record = (tx: Tx, actor: Actor, action: string, option: RefOption, detail: Record<string, unknown> = {}) =>
  tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, detail)
    values (${actor.id}, ${action}, 'reference', ${option.id}, ${JSON.stringify({ field: option.field, label: option.label, ...detail })}::jsonb)`);

// ---- ref.create -------------------------------------------------------------

export type RefCreateInput = { field: string; label: string; description: string | null; parentId: string | null; tagPrefix: string | null };

export function parseRefCreate(payload: unknown): RefCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const label = clean(source.label, 120);
  if (typeof source.field !== "string" || !/^[a-z_.]{1,60}$/.test(source.field)) issues.push({ path: "field", message: "Choose which list this belongs to." });
  if (!label) issues.push({ path: "label", message: "Enter the label." });
  if (source.parentId != null && source.parentId !== "" && !isUuid(source.parentId)) issues.push({ path: "parentId", message: "Choose a parent from the list." });
  const tagPrefix = parsePrefix(source.tagPrefix, issues) ?? null;
  if (issues.length) throw validation(issues);
  return { field: source.field as string, label, description: clean(source.description, 500) || null, parentId: isUuid(source.parentId) ? source.parentId : null, tagPrefix };
}

export async function runRefCreate(tx: Tx, actor: Actor, input: RefCreateInput): Promise<{ option: RefOption }> {
  requireAdministrator(actor, "change reference data");
  const field = rows(await tx.execute(sql`select 1 from ref_fields where key = ${input.field}`)).length;
  if (!field) throw validation([{ path: "field", message: "Choose which list this belongs to." }]);
  checkPrefixField(input.field, input.tagPrefix);
  await checkParent(tx, input.field, input.parentId);
  await checkDuplicate(tx, input.field, input.parentId, input.label, null);
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into ref_options (field, label, description, parent_id, sort_order, tag_prefix)
      values (${input.field}, ${input.label}, ${input.description}, ${input.parentId},
        (select coalesce(max(sort_order), -1) + 1 from ref_options where field = ${input.field} and parent_id is not distinct from ${input.parentId}), ${input.tagPrefix})
      returning id`),
  )[0]!;
  const option = (await getOption(tx, created.id))!;
  await record(tx, actor, "ref.create", option);
  return { option };
}

// ---- ref.update -------------------------------------------------------------

export type RefUpdateInput = { id: string; expectedVersion: number; label: string; description?: string | null; parentId?: string | null; sortOrder?: number; tagPrefix?: string | null };

export function parseRefUpdate(payload: unknown): RefUpdateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const label = clean(source.label, 120);
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That choice no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  if (!label) issues.push({ path: "label", message: "Enter the label." });
  if (source.parentId != null && !isUuid(source.parentId)) issues.push({ path: "parentId", message: "Choose a parent from the list." });
  if (source.sortOrder !== undefined && (!Number.isInteger(source.sortOrder) || (source.sortOrder as number) < 0)) issues.push({ path: "sortOrder", message: "Enter a position of 0 or more." });
  const tagPrefix = parsePrefix(source.tagPrefix, issues);
  if (issues.length) throw validation(issues);
  return {
    id: source.id as string,
    expectedVersion: source.expectedVersion as number,
    label,
    // A field that was not sent keeps its value; null clears the description.
    description: source.description === undefined ? undefined : clean(source.description, 500) || null,
    parentId: source.parentId === undefined ? undefined : (source.parentId as string | null),
    sortOrder: source.sortOrder as number | undefined,
    tagPrefix,
  };
}

/** Renames, describes, reorders or moves a choice. Its ID and permanent key stay, so every record that uses it follows. */
export async function runRefUpdate(tx: Tx, actor: Actor, input: RefUpdateInput): Promise<{ option: RefOption }> {
  requireAdministrator(actor, "change reference data");
  const current = rows<{ field: string; parent_id: string | null; version: number; label: string; tag_prefix: string | null }>(
    await tx.execute(sql`select field, parent_id, version, label, tag_prefix from ref_options where id = ${input.id} for update`),
  )[0];
  if (!current) throw notFound("That choice no longer exists.");
  if (current.version !== input.expectedVersion) throw conflict("VERSION_CONFLICT", "Someone else changed this choice. Review the latest version before saving again.");
  checkPrefixField(current.field, input.tagPrefix);
  const parentId = input.parentId === undefined ? current.parent_id : input.parentId;
  if (parentId !== current.parent_id) await checkParent(tx, current.field, parentId);
  await checkDuplicate(tx, current.field, parentId, input.label, input.id);
  // A new prefix applies to tags given from now on. Tags already on items never change: a label stuck on a device keeps meaning it.
  await tx.execute(sql`
    update ref_options set label = ${input.label}, parent_id = ${parentId},
      description = ${input.description === undefined ? sql`description` : sql`${input.description}`},
      sort_order = ${input.sortOrder === undefined ? sql`sort_order` : sql`${input.sortOrder}`},
      tag_prefix = ${input.tagPrefix === undefined ? sql`tag_prefix` : sql`${input.tagPrefix}`}
    where id = ${input.id}`);
  const option = (await getOption(tx, input.id))!;
  const prefixChanged = input.tagPrefix !== undefined && input.tagPrefix !== current.tag_prefix;
  await record(tx, actor, "ref.update", option, { from: current.label, movedFrom: parentId !== current.parent_id ? current.parent_id : undefined, tagPrefix: prefixChanged ? { from: current.tag_prefix, to: input.tagPrefix } : undefined });
  return { option };
}

// ---- ref.archive / ref.restore ----------------------------------------------

export function parseRefId(payload: unknown): { id: string } {
  const id = (payload as { id?: unknown } | null)?.id;
  if (!isUuid(id)) throw validation([{ path: "id", message: "That choice no longer exists." }]);
  return { id };
}

/** Archived choices stay on the records that use them and in old reports; they are just not offered for new ones. Nothing is deleted. */
async function setArchived(tx: Tx, actor: Actor, id: string, archived: boolean): Promise<{ option: RefOption }> {
  requireAdministrator(actor, "change reference data");
  const current = rows<{ archived: boolean }>(await tx.execute(sql`select archived_at is not null as archived from ref_options where id = ${id} for update`))[0];
  if (!current) throw notFound("That choice no longer exists.");
  if (current.archived !== archived) await tx.execute(sql`update ref_options set archived_at = ${archived ? sql`now()` : sql`null`} where id = ${id}`);
  const option = (await getOption(tx, id))!;
  if (current.archived !== archived) await record(tx, actor, archived ? "ref.archive" : "ref.restore", option);
  return { option };
}
export const runRefArchive = (tx: Tx, actor: Actor, input: { id: string }) => setArchived(tx, actor, input.id, true);
export const runRefRestore = (tx: Tx, actor: Actor, input: { id: string }) => setArchived(tx, actor, input.id, false);

/**
 * Checks a product type chosen for an item. An archived type is refused for a new choice,
 * but accepted when the item already had it, so unrelated edits are never blocked.
 */
export async function resolveProductType(tx: Tx, productTypeId: string | null | undefined, currentId: string | null): Promise<string | null> {
  if (!productTypeId) return null;
  const option = rows<{ field: string; label: string; archived: boolean }>(
    await tx.execute(sql`select field, label, archived_at is not null as archived from ref_options where id = ${productTypeId}`),
  )[0];
  if (!option || option.field !== "product_type") throw validation([{ path: "productTypeId", message: "Choose a product type from the list." }]);
  if (option.archived && productTypeId !== currentId) {
    throw validation([{ path: "productTypeId", message: `${option.label} is archived and cannot be chosen for new records.` }]);
  }
  return productTypeId;
}