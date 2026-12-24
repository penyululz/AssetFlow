/**
 * import.asset: one row of somebody's own list becomes one record, or is left out with the reason.
 * import.undoAsset: takes one such record away again, if nothing has happened to it since.
 *
 * Whether the row is already here is looked up in the same transaction that makes the record, behind a guard on the
 * site, so two imports of one list running at the same moment cannot both add it.
 */
import { sql } from "drizzle-orm";
import { normalizeName } from "@/lib/domain/names";
import { WHOLE_SITE } from "@/lib/domain/whole-site";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { runDelete } from "../delete";
import { AppError, validation } from "../errors";
import { partsGuard, placesGuard } from "../guards";
import { isUuid } from "../query-helpers";
import { personForImport } from "../sites/people";
import { runPlaceCreate } from "../sites/places";
import { nameTaken, numberTaken, placeIn, serialTaken, squash, tagTaken, type KnownPlace } from "../workbooks/list-plan";
import { parseAcquisition, runAcquisition } from "./acquisition";
import { assetNumberHolder, parseItemCreate, runItemCreate, tagOwner, type ItemCreateInput } from "./item-create";
import { runItemArchive } from "./item-edit";

export type ImportAssetInput = {
  create: ItemCreateInput;
  place: string | null;
  placeHeading: string | null;
  personName: string | null;
  purchase: { supplier: string | null; unitCost: string | null; currency: string | null } | null;
  warrantyEnd: string | null;
  /** Records made before this moment were there before the import, so one with the same name is not this row's twin from the same list. */
  before: string;
  sameName: boolean;
  origin: { file: string; tab: string; row: number };
};
export type ImportAssetResult =
  | { itemId: string; version: number; units: number; placesCreated: string[]; personCreated: string | null }
  | { itemId: null; skipped: string };

const words = (value: unknown, most: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, most) : null);

export function parseImportAsset(payload: unknown): ImportAssetInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const origin = (source.origin ?? {}) as Record<string, unknown>;
  if (typeof source.before !== "string" || Number.isNaN(Date.parse(source.before)) || !Number.isInteger(origin.row)) throw validation([{ path: "origin", message: "The import step is incomplete." }]);
  const create = parseItemCreate({ ...(source.create as Record<string, unknown>), labId: source.labId });
  const bought = (source.purchase ?? null) as Record<string, unknown> | null;
  return {
    create,
    place: words(source.place, 400), placeHeading: words(source.placeHeading, 60), personName: words(source.personName, 120),
    purchase: bought && { supplier: words(bought.supplier, 160), unitCost: words(bought.unitCost, 20), currency: words(bought.currency, 3) },
    warrantyEnd: words(source.warrantyEnd, 10),
    before: source.before, sameName: source.sameName === true,
    origin: { file: words(origin.file, 120) ?? "a file", tab: words(origin.tab, 60) ?? "", row: origin.row as number },
  };
}

/** Why the row is not a new record, or null when it is one. */
async function alreadyHere(tx: Tx, input: ImportAssetInput): Promise<string | null> {
  const { labId, tag, assetNumber, serial, name } = input.create;
  if (tag) {
    const holder = await tagOwner(tx, tag);
    if (holder) return tagTaken(tag, holder);
  }
  if (assetNumber) {
    const holder = await assetNumberHolder(tx, assetNumber);
    if (holder) return numberTaken(assetNumber, holder);
  }
  if (tag || assetNumber) return null;
  if (serial) {
    const holder = rows<{ tag: string; name: string }>(await tx.execute(sql`
      select i.tag, n.name from items i join item_names n on n.id = i.name_id
      where i.archived_at is null and i.serial is not null and lower(regexp_replace(i.serial, '\\s', '', 'g')) = ${squash(serial)} order by i.created_at limit 1`))[0];
    return holder ? serialTaken(serial, holder) : null;
  }
  if (input.sameName) return null;
  const twin = rows<{ lab: string }>(await tx.execute(sql`
    select l.name as lab from items i join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id
    where i.lab_id = ${labId} and n.normalized = ${normalizeName(name)} and i.archived_at is null and i.created_at < ${input.before}::timestamptz limit 1`))[0];
  return twin ? nameTaken(twin.lab, name) : null;
}

/** The room the row names: found, or made with the rooms it is inside. */
async function roomFor(tx: Tx, actor: Actor, labId: string, said: string): Promise<{ placeId: string | null; made: string[] }> {
  const known = rows<KnownPlace>(await tx.execute(sql`select id, parent_id as "parentId", name from places where lab_id = ${labId} and archived_at is null`));
  const found = placeIn(known, said);
  if (!found) return { placeId: null, made: [] };
  if ("wholeSite" in found) return { placeId: WHOLE_SITE, made: [] };
  if ("id" in found) return { placeId: found.id, made: [] };
  const made: string[] = [];
  let under = found.under;
  for (const name of found.make) {
    const { place } = await runPlaceCreate(tx, actor, { labId, name, typeId: null, parentId: under });
    made.push(place.path);
    under = place.id;
  }
  return { placeId: under, made };
}

export async function runImportAsset(tx: Tx, actor: Actor, input: ImportAssetInput): Promise<ImportAssetResult> {
  const { labId } = input.create;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('import.asset ' || ${labId}::text, 0))`);
  const skipped = await alreadyHere(tx, input);
  if (skipped) return { itemId: null, skipped };

  const create = { ...input.create };
  let placesCreated: string[] = [];
  if (input.place) {
    await placesGuard(tx);
    const room = await roomFor(tx, actor, labId, input.place);
    if (room.placeId) create.placeId = room.placeId;
    else create.notes = [create.notes, `${input.placeHeading ?? "Room"}: ${input.place}`].filter(Boolean).join("\n").slice(0, 2000);
    placesCreated = room.made;
  }
  const person = input.personName ? await personForImport(tx, actor, input.personName) : null;
  if (person) create.personId = person.id;
  const { item } = await runItemCreate(tx, actor, create);
  if (input.purchase || input.warrantyEnd) {
    await runAcquisition(tx, actor, parseAcquisition({
      id: item.id, expectedVersion: item.version, ...(input.purchase ? { purchase: input.purchase } : {}), ...(input.warrantyEnd ? { warranty: { end: input.warrantyEnd } } : {}),
    }));
  }
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'item.import', 'item', ${item.id}, ${labId}, ${JSON.stringify(input.origin)}::jsonb)`);
  const version = rows<{ version: number }>(await tx.execute(sql`select version from items where id = ${item.id}`))[0]!.version;
  return { itemId: item.id, version, units: item.quantity, placesCreated, personCreated: person?.created ? input.personName : null };
}

// ---- import.undoAsset ---------------------------------------------------------

export type UndoAssetInput = { itemId: string; version: number };
export type UndoAssetResult = { removed: true } | { gone: true } | { kept: string; item: string };
export function parseUndoAsset(payload: unknown): UndoAssetInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (!isUuid(source.itemId) || !Number.isInteger(source.version)) throw validation([{ path: "itemId", message: "The undo step is incomplete." }]);
  return { itemId: source.itemId, version: source.version as number };
}

/** What has been recorded about an item since it was added, in words, the first there is. The opening stock is part of adding it. */
async function usedFor(tx: Tx, itemId: string): Promise<string | null> {
  const found = rows<{ what: string }>(await tx.execute(sql`
    select what from (
      select 1 as n, 'loans' as what where exists (select 1 from checkouts where item_id = ${itemId})
      union all select 2, 'loan requests' where exists (select 1 from checkout_requests where item_id = ${itemId})
      union all select 3, 'weekly results' where exists (select 1 from observations where item_id = ${itemId})
      union all select 4, 'assessments' where exists (select 1 from assessments where item_id = ${itemId})
      union all select 5, 'issues' where exists (select 1 from issues where item_id = ${itemId})
      union all select 6, 'work orders' where exists (select 1 from work_orders where item_id = ${itemId})
      union all select 7, 'maintenance schedules' where exists (select 1 from maintenance_schedules where item_id = ${itemId})
      union all select 8, 'transfers' where exists (select 1 from transfers where item_id = ${itemId}) or exists (select 1 from transfer_lines where item_id = ${itemId} or received_item_id = ${itemId})
      union all select 9, 'stock movements' where (select count(*) from stock_movements where item_id = ${itemId}) > 1
      union all select 10, 'photos or documents' where exists (select 1 from item_attachments where item_id = ${itemId})
      union all select 11, 'audit results' where exists (select 1 from audit_lines where item_id = ${itemId})
      union all select 12, 'licence seats' where exists (select 1 from licence_seats where item_id = ${itemId})
      union all select 13, 'purchase requests' where exists (select 1 from purchase_requests where item_id = ${itemId})
      union all select 14, 'parts fitted' where exists (select 1 from items where parent_id = ${itemId} or split_from_item_id = ${itemId})
    ) used order by n limit 1`))[0];
  return found?.what ?? null;
}

export async function runUndoAsset(tx: Tx, actor: Actor, input: UndoAssetInput): Promise<UndoAssetResult> {
  await partsGuard(tx);
  const item = rows<{ label: string; version: number; archived: boolean }>(await tx.execute(sql`
    select i.tag || ' ' || n.name as label, i.version, i.archived_at is not null as archived from items i join item_names n on n.id = i.name_id where i.id = ${input.itemId} for update of i`))[0];
  if (!item) return { gone: true };
  const kept = (reason: string): UndoAssetResult => ({ kept: reason, item: item.label });
  if (item.archived) return kept("It has been archived since it was imported.");
  const used = await usedFor(tx, input.itemId);
  if (used) return kept(`It has ${used} recorded.`);
  if (item.version !== input.version) return kept("It has been changed since it was imported.");
  try {
    // The same two steps, with the same refusals, as archiving and then deleting it by hand. Both or neither.
    await tx.transaction(async (inner) => {
      await runItemArchive(inner, actor, { id: input.itemId });
      await runDelete("item")(inner, actor, { id: input.itemId });
    });
    return { removed: true };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return kept(error.issues[0]?.message ?? error.message);
  }
}
