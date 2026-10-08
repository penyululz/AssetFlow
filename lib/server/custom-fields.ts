/**
 * Custom fields: extra things recorded for every item of a product type, category or group
 * (a projector's lamp hours, a PC's operating system). An administrator defines them; a field defined
 * on a group or a category applies to everything classified beneath it.
 *
 * An item's answers are kept on the item, keyed by field ID. An answer to a field that no longer applies
 * (the item was reclassified, the field was archived) is kept and simply not shown: nothing is thrown away.
 */
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { requireAdministrator } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { conflict, notFound, pgCode, validation, type Issue } from "./errors";

export const FIELD_KINDS = ["text", "number", "date", "yes_no", "choice"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];
const LEVELS = ["product_group", "product_category", "product_type"];

export type CustomField = {
  id: string;
  scopeId: string;
  /** The classification it is defined on, from the group down. */
  scope: string;
  scopeLevel: "product_group" | "product_category" | "product_type";
  label: string;
  kind: FieldKind;
  choices: string[];
  required: boolean;
  sortOrder: number;
  archived: boolean;
  version: number;
};
export type CustomValue = { id: string; label: string; kind: FieldKind; value: string };

const columns = sql`
  f.id, f.scope_id as "scopeId", o.field as "scopeLevel",
  concat_ws(' › ', gp.label, p.label, o.label) as scope,
  f.label, f.kind, coalesce(f.choices, '[]'::jsonb) as choices, f.required, f.sort_order as "sortOrder",
  f.archived_at is not null as archived, f.version`;
const joins = sql`
  from custom_fields f join ref_options o on o.id = f.scope_id
  left join ref_options p on p.id = o.parent_id left join ref_options gp on gp.id = p.parent_id`;
const order = sql`order by array_position(array['product_group','product_category','product_type'], o.field), f.sort_order, lower(f.label)`;

/** Every custom field, for the screen where they are managed. */
export async function listCustomFields(tx: Tx, options: { includeArchived?: boolean } = {}): Promise<CustomField[]> {
  return rows<CustomField>(await tx.execute(sql`select ${columns} ${joins} ${options.includeArchived ? sql`` : sql`where f.archived_at is null`} ${order}`));
}

/** The fields that apply to an item of this product type: those of the type, of its category and of its group. */
/**
 * With `lockForWrite`, the very rows that are returned are held (in id order) until the transaction ends, in the
 * same statement that reads them: what an item is validated against cannot be changed, and no definition is
 * ever used for validation without being held.
 */
export async function fieldsFor(tx: Tx, productTypeId: string | null, lockForWrite = false): Promise<CustomField[]> {
  if (!productTypeId) return [];
  const found = rows<CustomField>(
    await tx.execute(sql`
      select ${columns} ${joins}
      where f.archived_at is null and f.scope_id in (
        select t.id from ref_options t where t.id = ${productTypeId}
        union select t.parent_id from ref_options t where t.id = ${productTypeId}
        union select c.parent_id from ref_options t join ref_options c on c.id = t.parent_id where t.id = ${productTypeId})
      ${lockForWrite ? sql`order by f.id for share of f` : order}`),
  );
  return lockForWrite ? found.sort((a, b) => LEVELS.indexOf(a.scopeLevel) - LEVELS.indexOf(b.scopeLevel) || a.sortOrder - b.sortOrder || a.label.toLowerCase().localeCompare(b.label.toLowerCase())) : found;
}

/** One answer, tidied and checked. Returns null for "not answered". */
function clean(field: CustomField, raw: unknown): { value: string | null; problem?: string } {
  const text = typeof raw === "string" ? raw.trim() : typeof raw === "number" || typeof raw === "boolean" ? String(raw) : "";
  if (!text) return { value: null };
  switch (field.kind) {
    case "number":
      return /^-?\d+(\.\d+)?$/.test(text) ? { value: text } : { value: null, problem: "Enter a number." };
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) ? { value: text } : { value: null, problem: "Enter the date as year-month-day." };
    case "yes_no":
      return text === "yes" || text === "no" ? { value: text } : { value: null, problem: "Choose yes or no." };
    case "choice":
      return field.choices.includes(text) ? { value: text } : { value: null, problem: "Choose one of the listed answers." };
    default:
      return text.length <= 500 ? { value: text } : { value: null, problem: "Use 500 characters or fewer." };
  }
}

/**
 * Works out what to store for an item's custom answers.
 * `sent` undefined means the caller did not send any: what is stored stays, and nothing is demanded.
 * Otherwise every field that applies is taken from `sent` (blank clears it) and required fields must be answered.
 */
export async function resolveCustom(tx: Tx, productTypeId: string | null, sent: Record<string, unknown> | undefined, stored: Record<string, string> | null): Promise<Record<string, string> | null> {
  if (sent === undefined) return stored;
  // The definitions are held (in a fixed order) until this item is written, and read again once held: an
  // administrator cannot take an answer off a list between this check and the item being saved with it.
  const fields = await fieldsFor(tx, productTypeId, true);
  const next: Record<string, string> = { ...(stored ?? {}) };
  const issues: Issue[] = [];
  for (const field of fields) {
    const { value, problem } = clean(field, sent[field.id]);
    if (problem) issues.push({ path: `custom.${field.id}`, message: `${field.label}: ${problem}` });
    else if (value === null) {
      if (field.required) issues.push({ path: `custom.${field.id}`, message: `Enter ${field.label}.` });
      delete next[field.id];
    } else next[field.id] = value;
  }
  if (issues.length) throw validation(issues);
  return Object.keys(next).length ? next : null;
}

/** An item's answers to the fields that apply to it now, in order, for showing. */
export async function customValues(tx: Tx, productTypeId: string | null, stored: Record<string, string> | null): Promise<CustomValue[]> {
  if (!stored) return [];
  return (await fieldsFor(tx, productTypeId)).filter((field) => stored[field.id] !== undefined).map((field) => ({ id: field.id, label: field.label, kind: field.kind, value: stored[field.id]! }));
}

// ---- managing the fields ----------------------------------------------------

const isUuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

type Body = { label: string; kind: FieldKind; choices: string[]; required: boolean; sortOrder: number };
function parseBody(source: Record<string, unknown>, issues: Issue[], kindFixed?: FieldKind): Body {
  const label = typeof source.label === "string" ? tidyName(source.label) : "";
  if (!label) issues.push({ path: "label", message: "Enter what the field is called." });
  else if (label.length > 80) issues.push({ path: "label", message: "Use 80 characters or fewer." });
  const kind = kindFixed ?? (FIELD_KINDS.includes(source.kind as FieldKind) ? (source.kind as FieldKind) : null);
  if (!kind) issues.push({ path: "kind", message: "Choose what kind of answer it takes." });
  const listed = Array.isArray(source.choices) ? source.choices : typeof source.choices === "string" ? source.choices.split(/\r?\n/) : [];
  const choices = [...new Set(listed.map((entry) => (typeof entry === "string" ? entry.trim() : "")).filter(Boolean))];
  if (kind === "choice" && choices.length < 2) issues.push({ path: "choices", message: "List at least two answers, one on each line." });
  if (choices.some((choice) => choice.length > 80)) issues.push({ path: "choices", message: "Keep each answer to 80 characters or fewer." });
  if (choices.length > 40) issues.push({ path: "choices", message: "List 40 answers or fewer." });
  const sortOrder = Number.isInteger(source.sortOrder) ? (source.sortOrder as number) : 0;
  return { label, kind: kind ?? "text", choices: kind === "choice" ? choices : [], required: source.required === true, sortOrder };
}

const duplicate = (label: string) => validation([{ path: "label", message: `There is already a field called ${label} on that classification.` }]);
async function one(tx: Tx, id: string): Promise<CustomField> {
  return rows<CustomField>(await tx.execute(sql`select ${columns} ${joins} where f.id = ${id}`))[0]!;
}
async function audit(tx: Tx, actor: Actor, action: string, id: string, detail: Record<string, unknown>) {
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, detail) values (${actor.id}, ${action}, 'custom_field', ${id}, ${JSON.stringify(detail)}::jsonb)`);
}

export type FieldCreateInput = Body & { scopeId: string };
export function parseCustomFieldCreate(payload: unknown): FieldCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.scopeId)) issues.push({ path: "scopeId", message: "Choose the product group, category or type it is for." });
  const body = parseBody(source, issues);
  if (issues.length) throw validation(issues);
  return { scopeId: source.scopeId as string, ...body };
}
export async function runCustomFieldCreate(tx: Tx, actor: Actor, input: FieldCreateInput) {
  requireAdministrator(actor, "define custom fields");
  const scope = rows<{ field: string; archived: boolean }>(await tx.execute(sql`select field, archived_at is not null as archived from ref_options where id = ${input.scopeId}`))[0];
  if (!scope || !LEVELS.includes(scope.field) || scope.archived) throw validation([{ path: "scopeId", message: "Choose the product group, category or type it is for." }]);
  try {
    const created = rows<{ id: string }>(
      await tx.execute(sql`
        insert into custom_fields (scope_id, label, kind, choices, required, sort_order)
        values (${input.scopeId}, ${input.label}, ${input.kind}, ${input.choices.length ? JSON.stringify(input.choices) : null}::jsonb, ${input.required}, ${input.sortOrder}) returning id`),
    )[0]!;
    await audit(tx, actor, "customField.create", created.id, { label: input.label, kind: input.kind, scopeId: input.scopeId });
    return { field: await one(tx, created.id) };
  } catch (error) {
    if (pgCode(error).code === "23505") throw duplicate(input.label);
    throw error;
  }
}

export type FieldUpdateInput = Omit<Body, "kind"> & { id: string; expectedVersion: number };
export function parseCustomFieldUpdate(payload: unknown): FieldUpdateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That field no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  // What kind of answer a field takes never changes: answers already recorded would stop making sense.
  const { kind: _kind, ...body } = parseBody({ ...source, kind: "text" }, issues, "text");
  if (issues.length) throw validation(issues);
  const listed = Array.isArray(source.choices) ? source.choices : typeof source.choices === "string" ? source.choices.split(/\r?\n/) : [];
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, ...body, choices: [...new Set(listed.map((entry) => (typeof entry === "string" ? entry.trim() : "")).filter(Boolean))] };
}
async function lock(tx: Tx, id: string, expectedVersion: number) {
  const found = rows<{ id: string; kind: FieldKind; version: number; archived: boolean; choices: string[] | null }>(await tx.execute(sql`select id, kind, version, archived_at is not null as archived, choices from custom_fields where id = ${id} for update`))[0];
  if (!found) throw notFound("That field no longer exists.");
  if (found.version !== expectedVersion) throw conflict("VERSION_CONFLICT", "Someone else changed this field. Review the latest version before saving again.");
  return found;
}
export async function runCustomFieldUpdate(tx: Tx, actor: Actor, input: FieldUpdateInput) {
  requireAdministrator(actor, "change custom fields");
  const current = await lock(tx, input.id, input.expectedVersion);
  let choices: string[] | null = null;
  if (current.kind === "choice") {
    if (input.choices.length < 2) throw validation([{ path: "choices", message: "List at least two answers, one on each line." }]);
    // An answer that items already have cannot be taken off the list: those items would hold an answer that is not allowed.
    const dropped = (current.choices ?? []).filter((choice) => !input.choices.includes(choice));
    if (dropped.length) {
      const used = rows<{ value: string }>(await tx.execute(sql`select distinct custom ->> ${input.id} as value from items where custom ->> ${input.id} = any(${sql.param(dropped)}::text[])`));
      if (used.length) throw validation([{ path: "choices", message: `${used.map((entry) => entry.value).join(", ")} ${used.length === 1 ? "is" : "are"} recorded on items, so ${used.length === 1 ? "it stays" : "they stay"} on the list.` }]);
    }
    choices = input.choices;
  }
  try {
    await tx.execute(sql`update custom_fields set label = ${input.label}, choices = ${choices ? JSON.stringify(choices) : null}::jsonb, required = ${input.required}, sort_order = ${input.sortOrder} where id = ${input.id}`);
  } catch (error) {
    if (pgCode(error).code === "23505") throw duplicate(input.label);
    throw error;
  }
  await audit(tx, actor, "customField.update", input.id, { label: input.label, required: input.required });
  return { field: await one(tx, input.id) };
}

export type FieldRef = { id: string; expectedVersion: number };
export function parseCustomFieldRef(payload: unknown): FieldRef {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (!isUuid(source.id) || !Number.isInteger(source.expectedVersion)) throw validation([{ path: "id", message: "That field no longer exists." }]);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number };
}
/** Stops a field being asked for. The answers already recorded stay on their items and come back if it is restored. */
export async function runCustomFieldArchive(tx: Tx, actor: Actor, input: FieldRef) {
  requireAdministrator(actor, "archive custom fields");
  const current = await lock(tx, input.id, input.expectedVersion);
  await tx.execute(sql`update custom_fields set archived_at = ${current.archived ? sql`null` : sql`now()`} where id = ${input.id}`).catch((error: unknown) => {
    if (pgCode(error).code === "23505") throw validation([{ path: "id", message: "Another field with the same name is in use there now. Rename one of them first." }]);
    throw error;
  });
  await audit(tx, actor, current.archived ? "customField.restore" : "customField.archive", input.id, {});
  return { field: await one(tx, input.id) };
}
