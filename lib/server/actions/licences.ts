import { lockChain, partsGuard } from "../guards";
/** Licences and their seats. */
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { isDate, todayIn } from "@/lib/domain/weeks";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue as FieldIssue } from "../errors";
import { ACTIVE_STATUS, facetField, getLicence, LICENCE_FACETS, MULTI_FACETS } from "../purchasing/licences";
import { isUuid } from "../query-helpers";

const blank = (value: unknown) => value == null || value === "";
const text = (value: unknown, max = 500) => (typeof value === "string" ? tidyName(value).slice(0, max) || null : null);
const stale = () => conflict("VERSION_CONFLICT", "Someone else changed this licence. Review the latest version before saving again.");
const OUT_OF_DATE = "The page is out of date. Reload and try again.";
const audit = (tx: Tx, actor: Actor, action: string, id: string, labId: string, detail: Record<string, unknown>) =>
  tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, 'licence', ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);

type Fields = {
  name: string;
  publisher: string | null;
  /** undefined: leave the stored key as it is. null: remove it. */
  licenceKey: string | null | undefined;
  seats: number;
  startDate: string | null;
  expiryDate: string | null;
  purchaseReference: string | null;
  costMinor: number | null;
  currency: string | null;
  notes: string | null;
  /** Option ids by facet. */
  facets: Record<string, string[]>;
};

function parseFields(source: Record<string, unknown>, issues: FieldIssue[]): Fields {
  const name = text(source.name, 160);
  if (!name) issues.push({ path: "name", message: "Name the licence." });
  if (!Number.isInteger(source.seats) || (source.seats as number) < 1 || (source.seats as number) > 1_000_000) issues.push({ path: "seats", message: "Enter how many seats were bought, 1 or more." });
  for (const field of ["startDate", "expiryDate"] as const) {
    if (!blank(source[field]) && !isDate(source[field])) issues.push({ path: field, message: "Enter a date." });
  }
  if (isDate(source.startDate) && isDate(source.expiryDate) && source.expiryDate < source.startDate) issues.push({ path: "expiryDate", message: "The expiry date cannot be before the start date." });

  // Money is typed as a plain amount ("1200" or "1200.50") with a three-letter currency, and kept in the smallest unit.
  let costMinor: number | null = null;
  let currency: string | null = null;
  if (!blank(source.cost)) {
    const amount = typeof source.cost === "string" || typeof source.cost === "number" ? String(source.cost).trim() : "";
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount)) issues.push({ path: "cost", message: "Enter the cost as a number, for example 1200 or 1200.50." });
    else {
      const [whole, cents = ""] = amount.split(".");
      costMinor = Number(whole) * 100 + Number(cents.padEnd(2, "0"));
    }
    currency = typeof source.currency === "string" ? source.currency.trim().toUpperCase() : "";
    if (!/^[A-Z]{3}$/.test(currency)) issues.push({ path: "currency", message: "Give the currency as three letters, for example MYR." });
  }

  const facets: Record<string, string[]> = {};
  const given = (source.facets ?? {}) as Record<string, unknown>;
  for (const field of LICENCE_FACETS) {
    const value = given[field];
    const ids = Array.isArray(value) ? value : blank(value) ? [] : [value];
    if (!ids.every(isUuid)) issues.push({ path: field, message: "Choose from the list." });
    else if (!MULTI_FACETS.includes(field) && ids.length > 1) issues.push({ path: field, message: "Choose one." });
    else facets[field] = [...new Set(ids as string[])];
  }
  if (facets.lifecycle_status && facets.lifecycle_status.length === 0) issues.push({ path: "lifecycle_status", message: "Choose the licence's status." });

  const key = source.licenceKey;
  return {
    name: name ?? "",
    publisher: text(source.publisher, 160),
    licenceKey: key === undefined ? undefined : typeof key === "string" && key.trim() ? key.trim().slice(0, 2000) : null,
    seats: source.seats as number,
    startDate: isDate(source.startDate) ? source.startDate : null,
    expiryDate: isDate(source.expiryDate) ? source.expiryDate : null,
    purchaseReference: text(source.purchaseReference, 160),
    costMinor,
    currency: costMinor === null ? null : currency,
    notes: text(source.notes, 2000),
    facets,
  };
}

/** Checks every chosen option belongs to its facet and can be chosen, then replaces the licence's facets. */
async function saveFacets(tx: Tx, licenceId: string, facets: Record<string, string[]>, alreadyOn: string[]) {
  const ids = Object.values(facets).flat();
  const found = ids.length
    ? rows<{ id: string; field: string; label: string; archived: boolean }>(
        await tx.execute(sql`select id, field, label, archived_at is not null as archived from ref_options where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`),
      )
    : [];
  for (const [field, chosen] of Object.entries(facets)) {
    for (const id of chosen) {
      const option = found.find((entry) => entry.id === id);
      if (!option || option.field !== facetField(field)) throw validation([{ path: field, message: "Choose from the list." }]);
      // An archived choice cannot be newly chosen; one already on the licence does not block an unrelated change.
      if (option.archived && !alreadyOn.includes(id)) throw validation([{ path: field, message: `${option.label} is archived and cannot be chosen.` }]);
    }
  }
  await tx.execute(sql`delete from licence_facets where licence_id = ${licenceId}`);
  for (const id of ids) await tx.execute(sql`insert into licence_facets (licence_id, option_id) values (${licenceId}, ${id})`);
}

// ---- licence.create / licence.update ----------------------------------------

export type LicenceCreateInput = Fields & { labId: string };
export function parseLicenceCreate(payload: unknown): LicenceCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.labId)) issues.push({ path: "labId", message: "Choose the site that holds the licence." });
  const fields = parseFields(source, issues);
  if (issues.length) throw validation(issues);
  return { labId: source.labId as string, ...fields };
}

export async function runLicenceCreate(tx: Tx, actor: Actor, input: LicenceCreateInput) {
  const lab = rows<{ archived: boolean }>(await tx.execute(sql`select archived_at is not null as archived from labs where id = ${input.labId}`))[0];
  if (!lab || lab.archived) throw validation([{ path: "labId", message: "Choose a site that is in use." }]);
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into licences (lab_id, name, publisher, licence_key, seats, start_date, expiry_date, purchase_reference, cost_minor, currency, notes, created_by)
      values (${input.labId}, ${input.name}, ${input.publisher}, ${input.licenceKey ?? null}, ${input.seats}, ${input.startDate}, ${input.expiryDate},
        ${input.purchaseReference}, ${input.costMinor}, ${input.currency}, ${input.notes}, ${actor.id}) returning id`),
  )[0]!;
  await saveFacets(tx, created.id, input.facets, []);
  // The key itself is never written to the audit trail, only whether one was given.
  await audit(tx, actor, "licence.create", created.id, input.labId, { name: input.name, seats: input.seats, hasKey: Boolean(input.licenceKey) });
  return getLicence(tx, actor, created.id);
}

type Locked = { id: string; lab_id: string; seats: number; version: number; archived: boolean; used: number; expiry: string | null };
/** Locks the licence. Seats are counted with the lock held, so two people cannot both take the last one. */
async function lockLicence(tx: Tx, actor: Actor, id: string, expectedVersion?: number): Promise<Locked> {
  const found = rows<Omit<Locked, "used">>(
    await tx.execute(sql`select id, lab_id, seats, version, archived_at is not null as archived, to_char(expiry_date, 'YYYY-MM-DD') as expiry from licences where id = ${id} for update`),
  )[0];
  if (!found) throw notFound("That licence no longer exists.");
  if (expectedVersion !== undefined && found.version !== expectedVersion) throw stale();
  const used = rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from licence_seats where licence_id = ${id} and released_at is null`))[0]!.n;
  return { ...found, used };
}

export type LicenceUpdateInput = Fields & { id: string; expectedVersion: number };
export function parseLicenceUpdate(payload: unknown): LicenceUpdateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That licence no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
  const fields = parseFields(source, issues);
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, ...fields };
}

export async function runLicenceUpdate(tx: Tx, actor: Actor, input: LicenceUpdateInput) {
  const licence = await lockLicence(tx, actor, input.id, input.expectedVersion);
  if (input.seats < licence.used) {
    throw conflict("SEATS_IN_USE", `${licence.used} seats are in use. Release seats before reducing the licence to ${input.seats}.`, [{ path: "seats", message: `${licence.used} in use.` }]);
  }
  const alreadyOn = rows<{ id: string }>(await tx.execute(sql`select option_id as id from licence_facets where licence_id = ${licence.id}`)).map((entry) => entry.id);
  await tx.execute(sql`
    update licences set name = ${input.name}, publisher = ${input.publisher}, seats = ${input.seats}, start_date = ${input.startDate}, expiry_date = ${input.expiryDate},
      purchase_reference = ${input.purchaseReference}, cost_minor = ${input.costMinor}, currency = ${input.currency}, notes = ${input.notes},
      licence_key = ${input.licenceKey === undefined ? sql`licence_key` : input.licenceKey}
    where id = ${licence.id}`);
  await saveFacets(tx, licence.id, input.facets, alreadyOn);
  await audit(tx, actor, "licence.update", licence.id, licence.lab_id, { name: input.name, seats: input.seats, keyChanged: input.licenceKey !== undefined });
  return getLicence(tx, actor, licence.id);
}

// ---- licence.archive / licence.restore --------------------------------------

export type LicenceRefInput = { id: string; expectedVersion: number };
export function parseLicenceRef(payload: unknown): LicenceRefInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That licence no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number };
}

/** Renewal deliberately leaves keys, financial details and classifications unchanged. */
export function parseLicenceRenew(payload:unknown){
  const ref=parseLicenceRef(payload);
  const {seats,expiryDate}=payload as Record<string,unknown>;
  if(!isDate(expiryDate))throw validation([{path:"expiryDate",message:"Choose a new expiry date."}]);
  if(typeof seats!=="number"||!Number.isInteger(seats)||seats<1||seats>1_000_000){
    throw validation([{path:"seats",message:"Enter a whole number of seats from 1 to 1,000,000."}]);
  }
  return {...ref,seats,expiryDate};
}

export async function runLicenceRenew(tx:Tx,actor:Actor,input:ReturnType<typeof parseLicenceRenew>){
  const existing=await lockLicence(tx,actor,input.id,input.expectedVersion);
  if(existing.archived)throw conflict("ARCHIVED","Restore this licence before renewing it.");
  if(input.seats<existing.used)throw conflict("SEATS_IN_USE",existing.used+" seats are in use. Release seats before reducing the count.");
  const start=rows<{date:string|null}>(await tx.execute(sql`
    select to_char(start_date,'YYYY-MM-DD') as date from licences where id=${input.id}`))[0]!.date;
  if((existing.expiry&&input.expiryDate<=existing.expiry)||(start&&input.expiryDate<start)){
    throw validation([{path:"expiryDate",message:"Renewals must extend the current expiry and cannot end before the start date."}]);
  }
  await tx.execute(sql`update licences set seats=${input.seats},expiry_date=${input.expiryDate} where id=${input.id}`);
  await audit(tx,actor,"licence.renew",input.id,existing.lab_id,{
    previousExpiry:existing.expiry,expiryDate:input.expiryDate,previousSeats:existing.seats,seats:input.seats,
  });
  return getLicence(tx,actor,input.id);
}

const setArchived = (archived: boolean) => async (tx: Tx, actor: Actor, input: LicenceRefInput) => {
  const licence = await lockLicence(tx, actor, input.id, input.expectedVersion);
  if (archived && licence.used > 0) throw conflict("SEATS_IN_USE", `${licence.used} seats are in use. Release them before archiving the licence.`);
  if (licence.archived !== archived) {
    await tx.execute(sql`update licences set archived_at = ${archived ? sql`now()` : sql`null`} where id = ${licence.id}`);
    await audit(tx, actor, archived ? "licence.archive" : "licence.restore", licence.id, licence.lab_id, {});
  }
  return getLicence(tx, actor, licence.id);
};
export const runLicenceArchive = setArchived(true);
export const runLicenceRestore = setArchived(false);

// ---- seat.assign / seat.release ---------------------------------------------

export type SeatAssignInput = { licenceId: string; holderKind: "person" | "item"; itemId: string | null; holderName: string | null; note: string | null };
export function parseSeatAssign(payload: unknown): SeatAssignInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const kind = source.holderKind;
  const name = text(source.holderName, 120);
  if (!isUuid(source.licenceId)) issues.push({ path: "licenceId", message: "That licence no longer exists." });
  // A person named in words, or equipment. (Older seats may name a former staff account; new ones never do.)
  if (kind !== "person" && kind !== "item") issues.push({ path: "holderKind", message: "Choose who or what the seat is for." });
  if (kind === "item" && !isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose the equipment." });
  if (kind === "person" && !name) issues.push({ path: "holderName", message: "Enter the person's name." });
  if (issues.length) throw validation(issues);
  return {
    licenceId: source.licenceId as string, holderKind: kind as SeatAssignInput["holderKind"],
    itemId: kind === "item" ? (source.itemId as string) : null,
    holderName: kind === "person" ? name : null, note: text(source.note),
  };
}

/** Gives one seat to a person or a piece of equipment. Refused when the licence is not active, has expired, or has no seat free. */
export async function runSeatAssign(tx: Tx, actor: Actor, input: SeatAssignInput) {
  // The same guard as moving, sending and fitting: with it held, the equipment and everything it is fitted in
  // cannot start a journey between the check below and the seat being written. Then item rows, then the licence.
  await partsGuard(tx);
  if (input.itemId) {
    // A part travels with what it is fitted in, so the whole chain is looked at, not only the item named.
    const chain = await lockChain(tx, input.itemId);
    if (chain.some((member) => member.in_transit)) throw conflict("IN_TRANSIT", "This equipment, or something it is fitted in, is on a transfer that has not been received yet. Give it a seat when it has arrived.");
  }
  const licence = await lockLicence(tx, actor, input.licenceId);
  if (licence.archived) throw conflict("ARCHIVED", "This licence is archived. Restore it before giving out seats.");
  const status = rows<{ key: string | null; label: string }>(
    await tx.execute(sql`select o.seed_key as key, o.label from licence_facets f join ref_options o on o.id = f.option_id where f.licence_id = ${licence.id} and o.field = 'license.lifecycle_status'`),
  )[0];
  if (status?.key !== ACTIVE_STATUS) throw conflict("NOT_ACTIVE", `This licence is ${status?.label ?? "not marked as active"}. Only an active licence can have seats given out.`);
  if (licence.expiry && licence.expiry < todayIn()) throw conflict("EXPIRED", `This licence expired on ${licence.expiry}. Renew it, or correct its expiry date, before giving out seats.`);
  if (licence.used >= licence.seats) {
    throw conflict("NO_SEATS", licence.seats === 1 ? "The one seat of this licence is already in use." : `All ${licence.seats} seats of this licence are in use.`, [{ path: "holderKind", message: "No seat free." }]);
  }

  let holderName = input.holderName;
  if (input.itemId) {
    const item = rows<{ name: string; lab_id: string; kind: string; usable: boolean }>(
      await tx.execute(sql`
        select n.name, i.lab_id, i.kind, (i.archived_at is null and i.lifecycle = 'active' and i.transit_order_id is null) as usable
        from items i join item_names n on n.id = i.name_id where i.id = ${input.itemId}`),
    )[0];
    // A lab's licence goes on that lab's equipment.
    if (!item || item.lab_id !== licence.lab_id || item.kind === "supply" || !item.usable) throw validation([{ path: "itemId", message: "Choose equipment that is in use in the licence's site." }]);
    holderName = item.name;
  }
  const taken = rows<{ id: string }>(
    await tx.execute(sql`
      select id from licence_seats where licence_id = ${licence.id} and released_at is null
        and ${input.itemId}::uuid is not null and item_id = ${input.itemId}`),
  )[0];
  if (taken) throw conflict("ALREADY_HAS_SEAT", `${holderName} already has a seat of this licence.`, [{ path: "itemId", message: "Already has a seat." }]);
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into licence_seats (licence_id, holder_kind, item_id, holder_name, note, assigned_by)
      values (${licence.id}, ${input.holderKind}, ${input.itemId}, ${holderName}, ${input.note}, ${actor.id}) returning id`),
  )[0]!;
  await audit(tx, actor, "seat.assign", licence.id, licence.lab_id, { seatId: created.id, holder: holderName, kind: input.holderKind });
  return getLicence(tx, actor, licence.id);
}

export type SeatReleaseInput = { id: string; note: string | null };
export function parseSeatRelease(payload: unknown): SeatReleaseInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (!isUuid(source.id)) throw validation([{ path: "id", message: "That seat no longer exists." }]);
  return { id: source.id, note: text(source.note) };
}

/** Frees a seat. The record of who had it stays. Possible whatever the licence's status, so an expired licence can be cleared out. */
export async function runSeatRelease(tx: Tx, actor: Actor, input: SeatReleaseInput) {
  const pointer = rows<{ licence_id: string }>(await tx.execute(sql`select licence_id from licence_seats where id = ${input.id}`))[0];
  if (!pointer) throw notFound("That seat no longer exists.");
  const licence = await lockLicence(tx, actor, pointer.licence_id);
  const released = rows<{ id: string }>(
    await tx.execute(sql`update licence_seats set released_at = now(), released_by = ${actor.id}, release_note = ${input.note} where id = ${input.id} and released_at is null returning id`),
  );
  if (released.length === 0) throw conflict("ALREADY_RELEASED", "That seat has already been released.");
  await audit(tx, actor, "seat.release", licence.id, licence.lab_id, { seatId: input.id });
  return getLicence(tx, actor, licence.id);
}
