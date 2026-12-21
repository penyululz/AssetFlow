/**
 * The directory of people in charge of equipment. A person is not a user of the app: they are a name, a
 * position and some contact details that an item can point at. People are made inactive, not removed;
 * only someone who was never in charge of any item can be deleted (see lib/server/delete.ts).
 */
import { sql } from "drizzle-orm";
import { normalizeName, tidyName } from "@/lib/domain/names";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { getItemRow } from "../assets/inventory";
import { isUuid } from "../query-helpers";

export type Person = {
  id: string;
  name: string;
  position: string | null;
  department: string | null;
  phone: string | null;
  email: string | null;
  note: string | null;
  active: boolean;
  version: number;
  /** Items with lifecycle active, not archived, that this person is in charge of. */
  itemCount: number;
};

/** What person names are compared on: case and spacing do not make a different person. */
export const normalizePersonName = normalizeName;

const columns = sql`p.id, p.name, p.position, p.department, p.phone, p.email, p.note, p.active, p.version,
  (select count(*)::int from items i where i.person_id = p.id and i.archived_at is null and i.lifecycle = 'active') as "itemCount"`;

/** People sorted by name; inactive ones only when asked for. `q` matches name, position and department. */
export async function listPeople(tx: Tx, actor: Actor, query: { inactive?: boolean; q?: string } = {}): Promise<Person[]> {
  const needle = query.q ? tidyName(query.q).toLowerCase().replace(/[\\%_]/g, "\\$&") : "";
  return rows<Person>(
    await tx.execute(sql`
      select ${columns} from people p
      where ${query.inactive ? sql`true` : sql`p.active`}
        ${needle ? sql`and (lower(p.name) like ${`%${needle}%`} or lower(coalesce(p.position, '')) like ${`%${needle}%`} or lower(coalesce(p.department, '')) like ${`%${needle}%`})` : sql``}
      order by lower(p.name), p.id`),
  );
}

async function one(tx: Tx, id: string): Promise<Person> {
  return rows<Person>(await tx.execute(sql`select ${columns} from people p where p.id = ${id}`))[0]!;
}

type Fields = { name: string; position: string | null; department: string | null; phone: string | null; email: string | null; note: string | null };

function text(source: Record<string, unknown>, key: "position" | "department" | "phone" | "email" | "note", max: number, label: string, issues: Issue[]): string | null {
  const value = source[key];
  if (value == null || value === "") return null;
  if (typeof value !== "string") {
    issues.push({ path: key, message: `Enter the ${label} as text.` });
    return null;
  }
  const tidy = tidyName(value);
  if (tidy.length > max) issues.push({ path: key, message: `The ${label} can be up to ${max} characters.` });
  return tidy || null;
}

function parseFields(source: Record<string, unknown>, issues: Issue[]): Fields {
  const name = typeof source.name === "string" ? tidyName(source.name) : "";
  if (!name) issues.push({ path: "name", message: "Enter the person's name." });
  else if (name.length > 120) issues.push({ path: "name", message: "The name can be up to 120 characters." });
  return {
    name,
    position: text(source, "position", 120, "position", issues),
    department: text(source, "department", 120, "department", issues),
    phone: text(source, "phone", 120, "phone number", issues),
    email: text(source, "email", 120, "email address", issues),
    note: text(source, "note", 500, "note", issues),
  };
}

function parseRef(source: Record<string, unknown>, issues: Issue[]) {
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That person no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
}

const audit = (tx: Tx, actor: Actor, action: string, id: string, detail: Record<string, unknown>) =>
  tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, detail) values (${actor.id}, ${action}, 'person', ${id}, ${JSON.stringify(detail)}::jsonb)`);

/** A note for the form when another active person already has this name. Saving goes ahead regardless. */
async function sameNameWarning(tx: Tx, name: string, self?: string): Promise<string | undefined> {
  const found = rows<{ name: string }>(
    await tx.execute(sql`
      select name from people
      where active and lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = ${normalizePersonName(name)} ${self ? sql`and id <> ${self}` : sql``}
      order by created_at limit 1`),
  )[0];
  return found ? `There is already an active person named ${found.name}. Both are kept. Add a position or department to tell them apart.` : undefined;
}

export type PersonCreateInput = Fields;
export function parsePersonCreate(payload: unknown): PersonCreateInput {
  const issues: Issue[] = [];
  const fields = parseFields((payload ?? {}) as Record<string, unknown>, issues);
  if (issues.length) throw validation(issues);
  return fields;
}
export async function runPersonCreate(tx: Tx, actor: Actor, input: PersonCreateInput): Promise<{ person: Person; warning?: string }> {
  const warning = await sameNameWarning(tx, input.name);
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into people (name, position, department, phone, email, note)
      values (${input.name}, ${input.position}, ${input.department}, ${input.phone}, ${input.email}, ${input.note}) returning id`),
  )[0]!;
  await audit(tx, actor, "person.create", created.id, { name: input.name });
  return { person: await one(tx, created.id), ...(warning ? { warning } : {}) };
}

async function lockPerson(tx: Tx, id: string, expectedVersion: number) {
  const found = rows<{ id: string; version: number; name: string; active: boolean }>(await tx.execute(sql`select id, version, name, active from people where id = ${id} for update`))[0];
  if (!found) throw notFound("That person no longer exists.");
  if (found.version !== expectedVersion) throw conflict("VERSION_CONFLICT", "Someone else changed this person. Review the latest version before saving again.");
  return found;
}

export type PersonUpdateInput = Fields & { id: string; expectedVersion: number };
export function parsePersonUpdate(payload: unknown): PersonUpdateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  parseRef(source, issues);
  const fields = parseFields(source, issues);
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, ...fields };
}
export async function runPersonUpdate(tx: Tx, actor: Actor, input: PersonUpdateInput): Promise<{ person: Person; warning?: string }> {
  const person = await lockPerson(tx, input.id, input.expectedVersion);
  const warning = person.active ? await sameNameWarning(tx, input.name, person.id) : undefined;
  await tx.execute(sql`
    update people set name = ${input.name}, position = ${input.position}, department = ${input.department},
      phone = ${input.phone}, email = ${input.email}, note = ${input.note} where id = ${person.id}`);
  await audit(tx, actor, "person.update", person.id, { name: input.name, was: person.name });
  return { person: await one(tx, person.id), ...(warning ? { warning } : {}) };
}

export type PersonActivateInput = { id: string; expectedVersion: number; active: boolean };
export function parsePersonActivate(payload: unknown): PersonActivateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  parseRef(source, issues);
  if (typeof source.active !== "boolean") issues.push({ path: "active", message: "Choose whether the person is active." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, active: source.active as boolean };
}
/** Makes a person inactive (no longer offered for new items; items already in their charge keep them) or active again. */
export async function runPersonActivate(tx: Tx, actor: Actor, input: PersonActivateInput): Promise<{ person: Person; warning?: string }> {
  const person = await lockPerson(tx, input.id, input.expectedVersion);
  const warning = input.active && !person.active ? await sameNameWarning(tx, person.name, person.id) : undefined;
  await tx.execute(sql`update people set active = ${input.active} where id = ${person.id}`);
  await audit(tx, actor, "person.activate", person.id, { name: person.name, active: input.active });
  return { person: await one(tx, person.id), ...(warning ? { warning } : {}) };
}

// ---- the person in charge of an item ------------------------------------------

const MAX_BULK = 200;

/** Picks the person an item is put in the charge of. Only an active person can be chosen; an item may keep an inactive one it already has. */
export async function choosePerson(tx: Tx, personId: string, keeping?: string | null): Promise<{ id: string; name: string }> {
  const found = rows<{ id: string; name: string; active: boolean }>(await tx.execute(sql`select id, name, active from people where id = ${personId} for share`))[0];
  if (!found) throw validation([{ path: "personId", message: "Choose a person from the list." }]);
  if (!found.active && found.id !== keeping) throw validation([{ path: "personId", message: `${found.name} is inactive. Choose someone who is active, or make them active first.` }]);
  return { id: found.id, name: found.name };
}

/** What an import says about a person whose name matches only an inactive person. */
export const inactivePersonOnImport = (name: string) => `${name} is inactive. Make them active, or change the name.`;

/** Everyone whose name matches, ignoring case and spacing: active people first, then by name. */
export async function peopleNamed(tx: Tx, name: string): Promise<{ id: string; name: string; active: boolean }[]> {
  return rows<{ id: string; name: string; active: boolean }>(
    await tx.execute(sql`
      select id, name, active from people
      where lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = ${normalizePersonName(name)}
      order by active desc, created_at, id`),
  );
}

/**
 * The person an imported row names, for a record being made. A match is used; a name matching only an inactive
 * person is refused with the import's own message; a name nobody has is made a new person.
 */
export async function personForImport(tx: Tx, actor: Actor, name: string): Promise<{ id: string; created: boolean }> {
  const found = await peopleNamed(tx, name);
  const active = found.find((person) => person.active);
  if (active) return { id: active.id, created: false };
  if (found[0]) throw validation([{ path: "personId", message: inactivePersonOnImport(found[0].name) }]);
  return { id: (await runPersonCreate(tx, actor, parsePersonCreate({ name }))).person.id, created: true };
}

/** The name a person had, for the history: it must read the same even if they are renamed later. */
export async function personName(tx: Tx, id: string | null): Promise<string | null> {
  if (!id) return null;
  return rows<{ name: string }>(await tx.execute(sql`select name from people where id = ${id}`))[0]?.name ?? null;
}

/** One history row for a change of person in charge. The delete rule for people reads `from` and `to`, so their shape must not change. */
export async function auditItemPerson(tx: Tx, actor: Actor, item: { id: string; labId: string }, from: { id: string | null; name: string | null }, to: { id: string | null; name: string | null }, note: string | null) {
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'item.person', 'item', ${item.id}, ${item.labId},
      ${JSON.stringify({ from: from.id, to: to.id, fromName: from.name, toName: to.name, note })}::jsonb)`);
}

export type ItemPersonInput = { id: string; expectedVersion: number; personId: string | null; note: string | null };
export type ItemPersonBulkInput = { items: { id: string; expectedVersion: number }[]; personId: string | null; note: string | null };

function parseChoice(source: Record<string, unknown>, issues: Issue[]): { personId: string | null; note: string | null } {
  let personId: string | null = null;
  if (source.personId !== null && source.personId !== undefined && source.personId !== "") {
    if (isUuid(source.personId)) personId = source.personId;
    else issues.push({ path: "personId", message: "Choose a person from the list." });
  }
  let note: string | null = null;
  if (source.note !== null && source.note !== undefined && source.note !== "") {
    if (typeof source.note !== "string") issues.push({ path: "note", message: "Enter the note as text." });
    else {
      note = tidyName(source.note) || null;
      if (note && note.length > 500) issues.push({ path: "note", message: "The note can be up to 500 characters." });
    }
  }
  return { personId, note };
}

export function parseItemPerson(payload: unknown): ItemPersonInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That item no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  const choice = parseChoice(source, issues);
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, ...choice };
}

export function parseItemPersonBulk(payload: unknown): ItemPersonBulkInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const list = Array.isArray(source.items) ? (source.items as Record<string, unknown>[]) : [];
  const valid = list.every((entry) => entry && isUuid(entry.id) && Number.isInteger(entry.expectedVersion));
  const items = valid ? list.map((entry) => ({ id: entry.id as string, expectedVersion: entry.expectedVersion as number })) : [];
  if (items.length === 0) issues.push({ path: "items", message: valid ? "Choose the items." : "The page is out of date. Reload and choose the items again." });
  if (new Set(items.map((entry) => entry.id)).size !== items.length) issues.push({ path: "items", message: "An item is listed twice." });
  if (items.length > MAX_BULK) issues.push({ path: "items", message: `Change ${MAX_BULK} items or fewer at a time.` });
  const choice = parseChoice(source, issues);
  if (issues.length) throw validation(issues);
  return { items, ...choice };
}

type Held = { id: string; tag: string; lab_id: string; version: number; person_id: string | null; person_name: string | null; archived: boolean; in_transit: boolean; tracking: string };

/** Sets one item's person, or does nothing when it is already theirs. Returns whether anything changed. */
async function setOne(tx: Tx, actor: Actor, item: Held, to: { id: string; name: string } | null, note: string | null): Promise<boolean> {
  if ((item.person_id ?? null) === (to?.id ?? null)) return false;
  await tx.execute(sql`update items set person_id = ${to?.id ?? null} where id = ${item.id}`);
  await auditItemPerson(tx, actor, { id: item.id, labId: item.lab_id }, { id: item.person_id, name: item.person_name }, { id: to?.id ?? null, name: to?.name ?? null }, note);
  return true;
}

/**
 * Why an item cannot have its person changed, or null. Shared by item.person and item.update so they refuse the same things.
 * A retired item may still change its person: someone leaves, and the record should follow.
 */
export function personRefusal(item: { tag: string; archived: boolean; in_transit: boolean; tracking: string }): string | null {
  if (item.archived) return `${item.tag} is archived.`;
  if (item.in_transit) return `${item.tag} is on a transfer that has not been received yet.`;
  if (item.tracking === "stock") return `${item.tag} is a supply, which has no person in charge.`;
  return null;
}

/** Locks the items in id order (so two overlapping selections cannot deadlock) and checks each against the version that was reviewed. */
async function lockHeld(tx: Tx, entries: { id: string; expectedVersion: number }[], bulk: boolean): Promise<Held[]> {
  const held: Held[] = [];
  const problems: Issue[] = [];
  for (const entry of [...entries].sort((a, b) => a.id.localeCompare(b.id))) {
    const item = rows<Held>(
      await tx.execute(sql`
        select i.id, i.tag, i.lab_id, i.version, i.person_id, p.name as person_name, i.archived_at is not null as archived, i.transit_order_id is not null as in_transit, i.tracking
        from items i left join people p on p.id = i.person_id where i.id = ${entry.id} for update of i`),
    )[0];
    if (!item) throw notFound("That item no longer exists.");
    if (item.version !== entry.expectedVersion) {
      const message = bulk ? `${item.tag} has changed since you chose it. Review the selection again. Nothing was changed.` : "Someone else changed this item. Review the latest version before saving again.";
      throw conflict("VERSION_CONFLICT", message, [{ path: bulk ? "items" : "expectedVersion", message }]);
    }
    const refusal = personRefusal(item);
    if (refusal) problems.push({ path: "items", message: refusal });
    held.push(item);
  }
  if (problems.length) {
    const message = `${problems.map((problem) => problem.message).join(" ")}${bulk ? " Nothing was changed." : ""}`;
    throw validation(bulk ? [{ path: "items", message }] : problems);
  }
  return held;
}

export async function runItemPerson(tx: Tx, actor: Actor, input: ItemPersonInput) {
  const [item] = await lockHeld(tx, [input], false);
  const to = input.personId ? await choosePerson(tx, input.personId, item!.person_id) : null;
  await setOne(tx, actor, item!, to, input.note);
  return { item: (await getItemRow(tx, input.id))! };
}

/** The same person in charge for many items. All of them change, or none: one stale version, or one item that cannot have a person, refuses the lot. */
export async function runItemPersonBulk(tx: Tx, actor: Actor, input: ItemPersonBulkInput): Promise<{ changed: number }> {
  const held = await lockHeld(tx, input.items, true);
  let changed = 0;
  for (const item of held) {
    const to = input.personId ? await choosePerson(tx, input.personId, item.person_id) : null;
    if (await setOne(tx, actor, item, to, input.note)) changed++;
  }
  return { changed };
}
