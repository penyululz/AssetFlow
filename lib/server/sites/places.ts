/**
 * Places inside a lab: rooms, store rooms, cabinets. An item can be recorded as kept in one.
 * A place can be inside another place of the same lab. A store room (or anything inside one) counts as
 * storage, which is one of the facts availability is worked out from.
 */
import { placeChoice, storedPlace, WHOLE_SITE } from "@/lib/domain/whole-site";
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { activeLabs, inScope, type LabScope } from "./labs";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, pgCode, validation, type Issue } from "../errors";
import { placesGuard } from "../guards";
import { isUuid } from "../query-helpers";

export const STORE_ROOM = "location_type.store_room";

export type Place = {
  id: string;
  labId: string;
  name: string;
  /** The names from the outermost place down to this one, for showing where it is. */
  path: string;
  typeId: string | null;
  type: string | null;
  parentId: string | null;
  /** True for a store room and for anything inside one. */
  storage: boolean;
  /** Items recorded as kept here. */
  itemCount: number;
  archived: boolean;
  version: number;
};

const blank = (value: unknown) => value == null || value === "";

/** Every place of the labs a person may see, with its full path, ordered so a place comes before what is inside it. */
export async function listPlaces(tx: Tx, actor: Actor, query: { labId?: string; archived?: boolean } = {}, allowed: LabScope = "all"): Promise<Place[]> {
  const labs = query.labId ? (inScope(allowed, query.labId) ? [query.labId] : []) : (await activeLabs(tx, allowed)).map((lab) => lab.id);
  if (labs.length === 0) return [];
  return rows<Place>(
    await tx.execute(sql`
      with recursive tree as (
        select p.id, p.lab_id, p.name, p.name::text as path, p.type_id, p.parent_id, p.archived_at, p.version, (t.seed_key = ${STORE_ROOM}) as storage
        from places p left join ref_options t on t.id = p.type_id where p.parent_id is null
        union all
        select p.id, p.lab_id, p.name, tree.path || ' › ' || p.name, p.type_id, p.parent_id, p.archived_at, p.version, (tree.storage or coalesce(t.seed_key = ${STORE_ROOM}, false))
        from places p join tree on tree.id = p.parent_id left join ref_options t on t.id = p.type_id)
      select tree.id, tree.lab_id as "labId", tree.name, tree.path, tree.type_id as "typeId", o.label as type, tree.parent_id as "parentId",
        coalesce(tree.storage, false) as storage, (tree.archived_at is not null) as archived, tree.version,
        (select count(*)::int from items i where i.place_id = tree.id and i.archived_at is null) as "itemCount"
      from tree left join ref_options o on o.id = tree.type_id
      where tree.lab_id in (${sql.join(labs.map((id) => sql`${id}::uuid`), sql`, `)}) ${query.archived ? sql`` : sql`and tree.archived_at is null`}
      order by tree.lab_id, lower(tree.path)`),
  );
}

type Fields = { name: string; typeId: string | null; parentId: string | null };
function parseFields(source: Record<string, unknown>, issues: Issue[]): Fields {
  const name = typeof source.name === "string" ? tidyName(source.name).slice(0, 80) : "";
  if (!name) issues.push({ path: "name", message: "Name the place." });
  if (!blank(source.typeId) && !isUuid(source.typeId)) issues.push({ path: "typeId", message: "Choose a kind of place from the list." });
  if (!blank(source.parentId) && !isUuid(source.parentId)) issues.push({ path: "parentId", message: "Choose the place it is inside." });
  return { name, typeId: isUuid(source.typeId) ? source.typeId : null, parentId: isUuid(source.parentId) ? source.parentId : null };
}

async function check(tx: Tx, labId: string, fields: Fields, self?: string) {
  if (fields.typeId) {
    const type = rows<{ field: string; archived: boolean }>(await tx.execute(sql`select field, archived_at is not null as archived from ref_options where id = ${fields.typeId}`))[0];
    if (!type || type.field !== "location_type") throw validation([{ path: "typeId", message: "Choose a kind of place from the list." }]);
  }
  if (fields.parentId) {
    if (fields.parentId === self) throw validation([{ path: "parentId", message: "A place cannot be inside itself." }]);
    // Held to the end of the transaction, so it cannot be archived between this check and the write.
    const parent = rows<{ lab_id: string; archived: boolean }>(await tx.execute(sql`select lab_id, archived_at is not null as archived from places where id = ${fields.parentId} for share`))[0];
    if (!parent || parent.lab_id !== labId || parent.archived) throw validation([{ path: "parentId", message: "Choose a place of the same site that is in use." }]);
    if (self) {
      const loop = rows<{ id: string }>(
        await tx.execute(sql`
          with recursive up as (select id, parent_id from places where id = ${fields.parentId} union select p.id, p.parent_id from places p join up on p.id = up.parent_id)
          select id from up where id = ${self}`),
      )[0];
      if (loop) throw validation([{ path: "parentId", message: "That place is inside this one, so this would go round in a circle." }]);
    }
  }
}
const duplicate = (error: unknown) => (pgCode(error).constraint === "places_name_uq" ? validation([{ path: "name", message: "There is already a place with that name here." }]) : error);
const audit = (tx: Tx, actor: Actor, action: string, id: string, labId: string, detail: Record<string, unknown>) =>
  tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, 'place', ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);
const one = async (tx: Tx, actor: Actor, labId: string, id: string) => ({ place: (await listPlaces(tx, actor, { labId, archived: true })).find((place) => place.id === id)! });

export type PlaceCreateInput = Fields & { labId: string };
export function parsePlaceCreate(payload: unknown): PlaceCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.labId)) issues.push({ path: "labId", message: "Choose the site." });
  const fields = parseFields(source, issues);
  if (issues.length) throw validation(issues);
  return { labId: source.labId as string, ...fields };
}
export async function runPlaceCreate(tx: Tx, actor: Actor, input: PlaceCreateInput) {
  await placesGuard(tx);
  await check(tx, input.labId, input);
  try {
    // A savepoint, so a duplicate name is reported without losing the rest of the request.
    const created = await tx.transaction(async (inner) =>
      rows<{ id: string }>(await inner.execute(sql`insert into places (lab_id, name, type_id, parent_id) values (${input.labId}, ${input.name}, ${input.typeId}, ${input.parentId}) returning id`))[0]!,
    );
    await audit(tx, actor, "place.create", created.id, input.labId, { name: input.name });
    return one(tx, actor, input.labId, created.id);
  } catch (error) {
    throw duplicate(error);
  }
}

type Locked = { id: string; lab_id: string; version: number; archived: boolean };
async function lockPlace(tx: Tx, actor: Actor, id: string, expectedVersion: number): Promise<Locked> {
  const found = rows<Locked>(await tx.execute(sql`select id, lab_id, version, archived_at is not null as archived from places where id = ${id} for update`))[0];
  if (!found) throw notFound("That place no longer exists.");
  if (found.version !== expectedVersion) throw conflict("VERSION_CONFLICT", "Someone else changed this place. Review the latest version before saving again.");
  return found;
}
function parseRef(source: Record<string, unknown>, issues: Issue[]) {
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That place no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
}

export type PlaceUpdateInput = Fields & { id: string; expectedVersion: number };
export function parsePlaceUpdate(payload: unknown): PlaceUpdateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  parseRef(source, issues);
  const fields = parseFields(source, issues);
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, ...fields };
}
export async function runPlaceUpdate(tx: Tx, actor: Actor, input: PlaceUpdateInput) {
  await placesGuard(tx);
  const place = await lockPlace(tx, actor, input.id, input.expectedVersion);
  await check(tx, place.lab_id, input, place.id);
  try {
    await tx.transaction((inner) => inner.execute(sql`update places set name = ${input.name}, type_id = ${input.typeId}, parent_id = ${input.parentId} where id = ${place.id}`));
  } catch (error) {
    throw duplicate(error);
  }
  await audit(tx, actor, "place.update", place.id, place.lab_id, { name: input.name });
  return one(tx, actor, place.lab_id, place.id);
}

export type PlaceRefInput = { id: string; expectedVersion: number };
export function parsePlaceRef(payload: unknown): PlaceRefInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  parseRef(source, issues);
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number };
}
/** Takes a place out of use. Refused while items are recorded there or other places are inside it. */
export async function runPlaceArchive(tx: Tx, actor: Actor, input: PlaceRefInput) {
  await placesGuard(tx);
  const place = await lockPlace(tx, actor, input.id, input.expectedVersion);
  const inUse = rows<{ items: number; inside: number }>(
    await tx.execute(sql`
      select (select count(*)::int from items where place_id = ${place.id} and archived_at is null) as items,
             (select count(*)::int from places where parent_id = ${place.id} and archived_at is null) as inside`),
  )[0]!;
  if (inUse.items > 0) throw conflict("PLACE_IN_USE", `${inUse.items} ${inUse.items === 1 ? "item is" : "items are"} recorded as kept here. Move ${inUse.items === 1 ? "it" : "them"} first.`);
  if (inUse.inside > 0) throw conflict("PLACE_IN_USE", `${inUse.inside} ${inUse.inside === 1 ? "place is" : "places are"} inside this one. Archive or move ${inUse.inside === 1 ? "it" : "them"} first.`);
  await tx.execute(sql`update places set archived_at = now() where id = ${place.id}`);
  await audit(tx, actor, "place.archive", place.id, place.lab_id, {});
  return one(tx, actor, place.lab_id, place.id);
}

// ---- item.place: where an item is kept ----

export type ItemPlaceInput = { id: string; expectedVersion: number; placeId: string | null };
export function parseItemPlace(payload: unknown): ItemPlaceInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That item no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  const wholeSite = source.placeId === WHOLE_SITE;
  if (!blank(source.placeId) && !wholeSite && !isUuid(source.placeId)) issues.push({ path: "placeId", message: "Choose a place from the list." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, placeId: wholeSite ? WHOLE_SITE : isUuid(source.placeId) ? source.placeId : null };
}
/** Refuses a place that is not in use in the item's site. Call under the places guard. */
export async function checkPlace(tx: Tx, placeId: string, labId: string) {
  const place = rows<{ lab_id: string; archived: boolean }>(await tx.execute(sql`select lab_id, archived_at is not null as archived from places where id = ${placeId} for share`))[0];
  if (!place || place.lab_id !== labId || place.archived) throw validation([{ path: "placeId", message: "Choose a place of this item's site that is in use." }]);
}

/** Notes in the audit trail that an item's place changed, the same way whichever form changed it. */
export async function auditPlace(tx: Tx, actor: Actor, item: { id: string; labId: string }, from: string | null, to: string | null) {
  if (from === to) return;
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, 'item.place', 'item', ${item.id}, ${item.labId}, ${JSON.stringify({ from, to })}::jsonb)`);
}

/** Records where in its lab an item is kept, that it is anywhere in the site, or that this is not recorded. */
export async function runItemPlace(tx: Tx, actor: Actor, input: ItemPlaceInput) {
  await placesGuard(tx);
  const item = rows<{ id: string; lab_id: string; version: number; place_id: string | null; whole_site: boolean }>(
    await tx.execute(sql`select id, lab_id, version, place_id, whole_site from items where id = ${input.id} for update`),
  )[0];
  if (!item) throw notFound("That item no longer exists.");
  if (item.version !== input.expectedVersion) throw conflict("VERSION_CONFLICT", "Someone else changed this item. Review the latest version before saving again.");
  const { placeId, wholeSite } = storedPlace(input.placeId);
  if (placeId) await checkPlace(tx, placeId, item.lab_id);
  await tx.execute(sql`update items set place_id = ${placeId}, whole_site = ${wholeSite} where id = ${item.id}`);
  await auditPlace(tx, actor, { id: item.id, labId: item.lab_id }, placeChoice(item.place_id, item.whole_site), input.placeId);
  return { itemId: item.id, placeId: input.placeId };
}

/** Reopen only into the same active site and parent. Keep the previous identity and audit. */
export async function runPlaceRestore(tx:Tx,actor:Actor,input:PlaceRefInput) {
  await placesGuard(tx);
  const place = await lockPlace(tx, actor, input.id, input.expectedVersion);
  if (!place.archived) throw conflict("VERSION_CONFLICT","That place is already active.");
  const fields=rows<Fields>(await tx.execute(sql`select name,type_id as "typeId",parent_id as "parentId" from places where id=${input.id}`))[0]!;
  await check(tx,place.lab_id,fields,place.id);
  try {
    await tx.execute(sql`update places set archived_at=null where id=${input.id}`);
  } catch(error) { throw duplicate(error); }
  await audit(tx,actor,"place.restore",place.id,place.lab_id,{});
  return one(tx,actor,place.lab_id,place.id);
}
