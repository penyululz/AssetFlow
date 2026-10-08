import { sql, type SQL } from "drizzle-orm";
import { todayIn } from "@/lib/domain/weeks";
import { requireLabWrite, visibleLabs } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { notFound } from "./errors";
import { requireLabRead } from "./inventory";

/** The ten licence facets. All take one choice except programme tags. A licence must have a lifecycle status. */
export const LICENCE_FACETS = [
  "lifecycle_status", "entitlement_type", "allocation_basis", "commercial_model", "term_type",
  "billing_frequency", "plan_scope", "acquisition_channel", "license_family", "program_tags",
] as const;
export type LicenceFacet = (typeof LICENCE_FACETS)[number];
export const MULTI_FACETS: readonly string[] = ["program_tags"];
export const ACTIVE_STATUS = "lifecycle_status.active";
/** The reference-data field that holds a facet's choices. */
export const facetField = (facet: string) => `license.${facet}`;

export type Licence = {
  id: string;
  ref: string;
  labId: string;
  lab: string;
  name: string;
  publisher: string | null;
  /** Whether a key is stored. The key itself is never part of a list or of this record. */
  hasKey: boolean;
  seats: number;
  seatsUsed: number;
  seatsFree: number;
  startDate: string | null;
  expiryDate: string | null;
  /** Days until the expiry date, judged today; negative once it has passed; null when there is no expiry date. */
  expiresInDays: number | null;
  purchaseReference: string | null;
  /** Cost in the smallest unit of `currency`. */
  costMinor: number | null;
  currency: string | null;
  notes: string | null;
  /** Lifecycle status label and permanent key. */
  status: string | null;
  statusKey: string | null;
  /** Chosen options by facet. */
  facets: Record<string, { id: string; label: string; key: string | null }[]>;
  archived: boolean;
  version: number;
  /** Position in the list; pass the last one back as `after` for the next page. */
  cursor: string;
};

export type Seat = {
  id: string;
  licenceId: string;
  holderKind: "user" | "person" | "item";
  userId: string | null;
  itemId: string | null;
  /** The holder's name (or the item's name) as it was when the seat was given. */
  holder: string;
  tag: string | null;
  note: string | null;
  assignedAt: string;
  assignedBy: string;
  releasedAt: string | null;
  releasedBy: string | null;
  releaseNote: string | null;
};

const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);
const uuids = (ids: string[]) => sql`(${sql.join(ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).map((id) => sql`${id}::uuid`), sql`, `)})`;

export type LicenceQuery = {
  labId?: string;
  q?: string;
  /** Lifecycle status option ids: any of them. */
  statusIds?: string[];
  /** Only licences whose expiry date is within this many days from today (including ones already past). */
  expiringWithinDays?: number;
  /** Only licences with a seat in use on this item. */
  itemId?: string;
  archived?: boolean;
  ids?: string[];
  after?: string;
  limit?: number;
};

/** Licences of the labs a person may see, by name. Without `limit` every match is returned. */
export async function listLicences(tx: Tx, actor: Actor, query: LicenceQuery): Promise<Licence[]> {
  const filters: SQL[] = [];
  if (actor.role === "technician") {
    const labs = (await visibleLabs(tx, actor)).map((lab) => lab.id);
    if (labs.length === 0) return [];
    filters.push(sql`c.lab_id in ${uuids(labs)}`);
  }
  const today = todayIn();
  if (query.labId) filters.push(sql`c.lab_id = ${query.labId}`);
  if (!query.archived && !query.ids) filters.push(sql`c.archived_at is null`);
  if (query.ids) filters.push(query.ids.length ? sql`c.id in ${uuids(query.ids)}` : sql`false`);
  const q = query.q?.trim();
  if (q) {
    const pattern = `%${q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    filters.push(sql`(c.name ilike ${pattern} or c.publisher ilike ${pattern} or c.purchase_reference ilike ${pattern})`);
  }
  if (query.statusIds?.length) filters.push(sql`exists (select 1 from licence_facets f where f.licence_id = c.id and f.option_id in ${uuids(query.statusIds)})`);
  if (Number.isInteger(query.expiringWithinDays)) filters.push(sql`c.expiry_date is not null and c.expiry_date <= ${today}::date + ${query.expiringWithinDays!}::int`);
  if (query.itemId) filters.push(sql`exists (select 1 from licence_seats s where s.licence_id = c.id and s.item_id = ${query.itemId} and s.released_at is null)`);
  const after = /^(\d{1,9})$/.exec(query.after ?? "");
  // Ordered by name for reading; the number makes the order total, and the cursor carries both.
  const cursor = /^(.*)\|(\d{1,9})$/s.exec(query.after ?? "");
  if (cursor) filters.push(sql`(lower(c.name), c.number) > (${cursor[1]}, ${Number(cursor[2])})`);
  else if (after) filters.push(sql`c.number > ${Number(after[1])}`);
  const limit = query.limit ? sql`limit ${Math.min(Math.max(query.limit, 1), 501)}` : sql``;
  const found = rows<Omit<Licence, "facets" | "seatsFree" | "status" | "statusKey">>(
    await tx.execute(sql`
      select c.id, 'LIC-' || lpad(c.number::text, greatest(5, length(c.number::text)), '0') as ref, c.lab_id as "labId", l.code || ' – ' || l.name as lab,
        c.name, c.publisher, (c.licence_key is not null) as "hasKey", c.seats,
        (select count(*)::int from licence_seats s where s.licence_id = c.id and s.released_at is null) as "seatsUsed",
        to_char(c.start_date, 'YYYY-MM-DD') as "startDate", to_char(c.expiry_date, 'YYYY-MM-DD') as "expiryDate",
        (c.expiry_date - ${today}::date) as "expiresInDays", c.purchase_reference as "purchaseReference",
        c.cost_minor::float8 as "costMinor", c.currency, c.notes, (c.archived_at is not null) as archived, c.version,
        lower(c.name) || '|' || c.number as cursor
      from licences c join labs l on l.id = c.lab_id
      where ${filters.length ? sql.join(filters, sql` and `) : sql`true`} order by lower(c.name), c.number ${limit}`),
  );
  if (found.length === 0) return [];
  const facets = rows<{ licenceId: string; field: string; id: string; label: string; key: string | null }>(
    await tx.execute(sql`
      select f.licence_id as "licenceId", o.field, o.id, o.label, o.seed_key as key
      from licence_facets f join ref_options o on o.id = f.option_id where f.licence_id in ${uuids(found.map((entry) => entry.id))} order by o.sort_order`),
  );
  return found.map((entry) => {
    const mine = facets.filter((facet) => facet.licenceId === entry.id);
    const byField: Licence["facets"] = {};
    for (const facet of mine) (byField[facet.field.replace(/^license\./, "")] ??= []).push({ id: facet.id, label: facet.label, key: facet.key });
    const status = byField.lifecycle_status?.[0];
    return { ...entry, seatsFree: entry.seats - entry.seatsUsed, status: status?.label ?? null, statusKey: status?.key ?? null, facets: byField };
  });
}

const seatColumns = sql`
  s.id, s.licence_id as "licenceId", s.holder_kind as "holderKind", s.user_id as "userId", s.item_id as "itemId", s.holder_name as holder, i.tag,
  s.note, ${iso("s.assigned_at")} as "assignedAt", ab.name as "assignedBy", ${iso("s.released_at")} as "releasedAt", rb.name as "releasedBy", s.release_note as "releaseNote"
  from licence_seats s join users ab on ab.id = s.assigned_by left join users rb on rb.id = s.released_by left join items i on i.id = s.item_id`;

/** One licence with every seat it has ever had: those in use first, then released ones, newest first. */
export async function getLicence(tx: Tx, actor: Actor, id: string): Promise<{ licence: Licence; seats: Seat[] }> {
  const licence = (await listLicences(tx, actor, { ids: [id] }))[0];
  if (!licence) throw notFound("That licence no longer exists.");
  await requireLabRead(tx, actor, licence.labId);
  const seats = rows<Seat>(await tx.execute(sql`select ${seatColumns} where s.licence_id = ${id} order by (s.released_at is not null), s.assigned_at desc, s.id`));
  return { licence, seats };
}

/** Licence seats in use on an item, for the item's page. */
export async function seatsOnItem(tx: Tx, actor: Actor, itemId: string): Promise<(Seat & { licence: string; licenceRef: string })[]> {
  const item = rows<{ lab_id: string }>(await tx.execute(sql`select lab_id from items where id = ${itemId}`))[0];
  if (!item) throw notFound("That item no longer exists.");
  await requireLabRead(tx, actor, item.lab_id);
  // Seeing the item is not enough: a seat is shown only if the person may also see the lab the licence belongs to.
  const labs = actor.role === "technician" ? await visibleLabs(tx, actor) : null;
  const scope = labs === null ? sql`true` : labs.length ? sql`c.lab_id in (${sql.join(labs.map((lab) => sql`${lab.id}::uuid`), sql`, `)})` : sql`false`;
  return rows<Seat & { licence: string; licenceRef: string }>(
    await tx.execute(sql`
      select c.name as licence, 'LIC-' || lpad(c.number::text, greatest(5, length(c.number::text)), '0') as "licenceRef", ${seatColumns}
      join licences c on c.id = s.licence_id where s.item_id = ${itemId} and s.released_at is null and ${scope} order by c.name`),
  );
}

/**
 * The stored key of a licence. Only people who may change the lab's records can read it, and every read
 * is written to the audit trail. Call inside a transaction.
 */
export async function revealLicenceKey(tx: Tx, actor: Actor, id: string): Promise<{ key: string | null }> {
  const found = rows<{ lab_id: string; licence_key: string | null }>(await tx.execute(sql`select lab_id, licence_key from licences where id = ${id}`))[0];
  if (!found) throw notFound("That licence no longer exists.");
  await requireLabWrite(tx, actor, found.lab_id);
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, 'licence.revealKey', 'licence', ${id}, ${found.lab_id}, '{}'::jsonb)`);
  return { key: found.licence_key };
}
